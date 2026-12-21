using System.Diagnostics;

using Confluent.Kafka;

using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;

using NewStore.Messaging.Inbox;
using NewStore.Messaging.Telemetry;

namespace NewStore.Messaging.Kafka;

/// <summary>
/// The service's one consumer of events (each stream has its own, <c>KafkaStreamConsumer</c>). It handles one message at a time through <see cref="IdempotentDispatcher{TContext}"/>,
/// stores the offset after the handler's transaction committed, and commits the stored offsets every
/// <see cref="CommitEveryMessages"/> messages or <see cref="CommitEvery"/>, and before a rebalance revokes its
/// partitions. Offsets are stored only after the work, so a crash re-reads at most the uncommitted tail, and the
/// inbox turns that re-read into a no-op.
/// A failure that <see cref="TransientFailures.IsTransient"/> accepts is retried without a limit: the consumer seeks back
/// to the message, waits and keeps polling. Any other failure is retried <see cref="MessagingOptions.MaxHandlerAttempts"/>
/// times and then dead-lettered.
/// </summary>
internal sealed class KafkaConsumerService<TContext>(
    MessagingRegistry registry,
    IdempotentDispatcher<TContext> dispatcher,
    KafkaProducer producer,
    TopicsState topics,
    TimeProvider timeProvider,
    IOptions<MessagingOptions> options,
    ILogger<KafkaConsumerService<TContext>> logger) : BackgroundService
    where TContext : DbContext
{
    private const int CommitEveryMessages = 100;
    private const int MaxErrorLength = 1000;
    private static readonly TimeSpan CommitEvery = TimeSpan.FromSeconds(1);
    private static readonly TimeSpan PollTimeout = TimeSpan.FromMilliseconds(200);
    private static readonly TimeSpan RetryPause = TimeSpan.FromSeconds(1);

    // Attempts at the message that is failing transiently. At most one entry per assigned partition, because the
    // consumer does not move past a message until it succeeds. Only the consumer thread touches it: the revoke handlers
    // run inside Consume.
    private readonly Dictionary<TopicPartitionOffset, int> _transientAttempts = [];

    private int _uncommitted;
    private long _lastCommitAt;

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        if (registry.Handlers.Count == 0)
        {
            return;
        }

        // A consumer does not auto-create a missing topic (librdkafka's allow.auto.create.topics is false for a consumer,
        // https://github.com/confluentinc/librdkafka/blob/v2.16.0/CONFIGURATION.md), so subscribing early would only report
        // an unknown topic until it exists. Wait until TopicCreator has made them. A stop ends the wait.
        try
        {
            await topics.Ready.WaitAsync(stoppingToken);
        }
        catch (OperationCanceledException)
        {
            return;
        }

        // Consume blocks its thread, so the loop gets a thread of its own instead of a thread-pool thread.
        await Task.Factory.StartNew(
            () => Run(stoppingToken), CancellationToken.None, TaskCreationOptions.LongRunning, TaskScheduler.Default);
    }

    private void Run(CancellationToken stoppingToken)
    {
        var settings = options.Value;
        using var consumer = new ConsumerBuilder<string, string>(new ConsumerConfig
        {
            BootstrapServers = settings.BootstrapServers,
            ClientId = settings.ClientId,
            GroupId = settings.ClientId,
            EnableAutoCommit = false,
            EnableAutoOffsetStore = false,
            AutoOffsetReset = AutoOffsetReset.Earliest,
        })
            .SetPartitionsRevokedHandler((c, revoked) =>
            {
                // librdkafka drops a partition's stored offset when the partition leaves the assignment, right after
                // this handler. Commit while this member still owns it, so the next owner starts after our work.
                Commit(c);
                ForgetAttempts(revoked.Select(r => r.TopicPartition));
            })
            // Lost: another member may own the partitions already, so no commit. Their stored offsets are dropped,
            // and the next commit finds nothing to send (Local_NoOffset).
            .SetPartitionsLostHandler((_, lost) => ForgetAttempts(lost.Select(l => l.TopicPartition)))
            .Build();

        consumer.Subscribe(registry.HandledTopics);
        _lastCommitAt = timeProvider.GetTimestamp();

        try
        {
            while (!stoppingToken.IsCancellationRequested)
            {
                ConsumeResult<string, string>? result;
                try
                {
                    result = consumer.Consume(PollTimeout);
                }
                catch (ConsumeException ex)
                {
                    MessagingLog.ConsumeFailed(logger, ex.Error.Reason);
                    Pause(RetryPause, stoppingToken);
                    continue;
                }

                if (result is not null)
                {
                    ProcessSafely(consumer, result, settings, stoppingToken);
                }

                CommitIfDue(consumer);
            }
        }
        finally
        {
            // Stopping: the message in flight is done (the loop only checks the token between messages).
            // Commit what was stored, then leave the group so its partitions move at once.
            Commit(consumer);
            consumer.Close();
        }
    }

    private void ProcessSafely(
        IConsumer<string, string> consumer, ConsumeResult<string, string> result, MessagingOptions settings, CancellationToken stoppingToken)
    {
        try
        {
            Process(consumer, result, settings, stoppingToken);
        }
        catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
        {
            // Stopped between attempts. The offset was not stored, so the next start reads the message again.
        }
        catch (Exception ex)
        {
            // Something other than the handler failed, for example Kafka refused the dead-letter message.
            // The consumer's position has moved past the message, so move it back and try again.
            MessagingLog.ProcessingFailed(logger, ex, result.Topic, result.Partition.Value, result.Offset.Value);
            consumer.Seek(result.TopicPartitionOffset);
            Pause(RetryPause, stoppingToken);
        }
    }

    private void Process(
        IConsumer<string, string> consumer, ConsumeResult<string, string> result, MessagingOptions settings, CancellationToken stoppingToken)
    {
        var started = timeProvider.GetTimestamp();
        var headers = result.Message.Headers;
        var typeName = headers.GetString(MessageHeaders.Type);

        if (!Guid.TryParse(headers.GetString(MessageHeaders.MessageId), out var messageId) || typeName is null)
        {
            // Without an id the inbox cannot dedupe, and retrying will not add one.
            DeadLetter(result, settings, "The message has no valid message-id or type header.");
            MessagingTelemetry.RecordProcess(result.Topic, MessagingTelemetry.Outcomes.DeadLettered, timeProvider.GetElapsedTime(started));
            Store(consumer, result);
            return;
        }

        if (registry.FindHandler(result.Topic, typeName) is not { } handler)
        {
            // The service declared it does not handle this event on a shared topic: skip it quietly.
            if (registry.IsIgnored(result.Topic, typeName))
            {
                MessagingLog.IgnoredType(logger, result.Topic, result.Partition.Value, result.Offset.Value, typeName);
                MessagingTelemetry.RecordProcess(result.Topic, MessagingTelemetry.Outcomes.Ignored, timeProvider.GetElapsedTime(started));
                Store(consumer, result);
                return;
            }

            // A newer producer may send an event this version does not know: additive changes must not break us.
            MessagingLog.UnknownType(logger, result.Topic, result.Partition.Value, result.Offset.Value, typeName);
            MessagingTelemetry.RecordProcess(result.Topic, MessagingTelemetry.Outcomes.Ignored, timeProvider.GetElapsedTime(started));
            Store(consumer, result);
            return;
        }

        // One span per delivery of the message. A transient failure ends it and the next poll starts a new one,
        // so the retries show as separate spans of the same message id. Retries of other failures stay inside one span.
        using var activity = MessagingTelemetry.StartProcess(result.Topic, messageId, headers.GetString(MessageHeaders.TraceParent));
        for (var attempt = 1; ; attempt++)
        {
            // Each attempt is measured on its own, with how that attempt ended: a message that is retried three times and then
            // handled gives three "retried" measurements and one "handled".
            started = timeProvider.GetTimestamp();
            try
            {
                // CancellationToken.None: a stop lets the handler in flight finish.
                var handled = dispatcher.DispatchAsync(handler, messageId, result.Message.Value, CancellationToken.None)
                    .GetAwaiter().GetResult();
                if (!handled)
                {
                    MessagingLog.DuplicateSkipped(logger, messageId, result.Topic);
                }

                MessagingTelemetry.RecordProcess(
                    result.Topic,
                    handled ? MessagingTelemetry.Outcomes.Handled : MessagingTelemetry.Outcomes.Duplicate,
                    timeProvider.GetElapsedTime(started));

                break;
            }
            catch (Exception ex) when (TransientFailures.IsTransient(ex))
            {
                MessagingTelemetry.RecordProcess(result.Topic, MessagingTelemetry.Outcomes.Retried, timeProvider.GetElapsedTime(started));
                WaitToRetry(consumer, result, settings, ex, activity, stoppingToken);
                return;
            }
            catch (Exception ex)
            {
                MessagingLog.HandlerFailed(logger, ex, result.Topic, result.Partition.Value, result.Offset.Value, attempt, settings.MaxHandlerAttempts);
                activity?.SetStatus(ActivityStatusCode.Error, ex.Message);

                if (attempt >= settings.MaxHandlerAttempts)
                {
                    DeadLetter(result, settings, Truncate($"{ex.GetType().Name}: {ex.Message}"));
                    MessagingTelemetry.RecordProcess(result.Topic, MessagingTelemetry.Outcomes.DeadLettered, timeProvider.GetElapsedTime(started));
                    break;
                }

                // Not the last attempt: the message will be tried again, so this attempt ended as "retried" too.
                MessagingTelemetry.RecordProcess(result.Topic, MessagingTelemetry.Outcomes.Retried, timeProvider.GetElapsedTime(started));

                Pause(RetryPause, stoppingToken);
                stoppingToken.ThrowIfCancellationRequested();
            }
        }

        _transientAttempts.Remove(result.TopicPartitionOffset);
        Store(consumer, result);
    }

    /// <summary>
    /// A transient failure: the message stays unhandled and its offset unstored. Seek back so the next poll returns it
    /// again, wait with a capped exponential pause, and return to the poll loop. The pause is at most
    /// <see cref="MessagingOptions.MaxTransientRetryPause"/>, far below <c>max.poll.interval.ms</c>, so the consumer
    /// stays in the group.
    /// </summary>
    private void WaitToRetry(
        IConsumer<string, string> consumer,
        ConsumeResult<string, string> result,
        MessagingOptions settings,
        Exception exception,
        Activity? activity,
        CancellationToken stoppingToken)
    {
        var attempt = _transientAttempts.GetValueOrDefault(result.TopicPartitionOffset) + 1;
        _transientAttempts[result.TopicPartitionOffset] = attempt;
        var pause = settings.TransientPauseFor(attempt);

        MessagingLog.HandlerFailedTransiently(logger, exception, result.Topic, result.Partition.Value, result.Offset.Value, attempt, pause);
        MessagingTelemetry.TransientRetries.Add(1, new KeyValuePair<string, object?>("messaging.destination.name", result.Topic));
        activity?.SetStatus(ActivityStatusCode.Error, exception.Message);

        consumer.Seek(result.TopicPartitionOffset);
        Pause(pause, stoppingToken);
    }

    private void ForgetAttempts(IEnumerable<TopicPartition> partitions)
    {
        var gone = partitions.ToHashSet();
        foreach (var key in _transientAttempts.Keys.Where(k => gone.Contains(k.TopicPartition)).ToList())
        {
            _transientAttempts.Remove(key);
        }
    }

    /// <summary>Sends the raw message to <c>&lt;topic&gt;.dlt</c> with the reason and where it came from. Throws when Kafka does not acknowledge it.</summary>
    private void DeadLetter(ConsumeResult<string, string> result, MessagingOptions settings, string reason)
    {
        var deadLetterTopic = result.Topic + settings.DeadLetterSuffix;
        var message = new Message<string, string>
        {
            Key = result.Message.Key,
            Value = result.Message.Value,
            Headers = [],
        };
        foreach (var header in result.Message.Headers)
        {
            message.Headers.Add(header.Key, header.GetValueBytes());
        }

        message.Headers.Add(MessageHeaders.Error, reason);
        message.Headers.Add(MessageHeaders.OriginalTopic, result.Topic);
        message.Headers.Add(MessageHeaders.OriginalPartition, result.Partition.Value.ToString(System.Globalization.CultureInfo.InvariantCulture));
        message.Headers.Add(MessageHeaders.OriginalOffset, result.Offset.Value.ToString(System.Globalization.CultureInfo.InvariantCulture));

        producer.ProduceAsync(deadLetterTopic, message, CancellationToken.None).GetAwaiter().GetResult();
        MessagingLog.DeadLettered(logger, result.Topic, result.Partition.Value, result.Offset.Value, deadLetterTopic, reason);
    }

    private void Store(IConsumer<string, string> consumer, ConsumeResult<string, string> result)
    {
        consumer.StoreOffset(result);
        _uncommitted++;
    }

    private void CommitIfDue(IConsumer<string, string> consumer)
    {
        if (_uncommitted > 0
            && (_uncommitted >= CommitEveryMessages || timeProvider.GetElapsedTime(_lastCommitAt) >= CommitEvery))
        {
            Commit(consumer);
        }
    }

    private void Commit(IConsumer<string, string> consumer)
    {
        if (_uncommitted == 0)
        {
            return;
        }

        try
        {
            consumer.Commit();
        }
        catch (KafkaException ex) when (ex.Error.Code == ErrorCode.Local_NoOffset)
        {
            // No stored offset is newer than the committed one: what we stored left with a lost partition, or with
            // a revoked one whose commit failed. Every retry would fail the same way, so there is nothing to commit.
        }
        catch (KafkaException ex)
        {
            // Not fatal: the offsets stay stored and the next commit includes them.
            MessagingLog.CommitFailed(logger, ex.Error.Reason);
            return;
        }

        _uncommitted = 0;
        _lastCommitAt = timeProvider.GetTimestamp();
    }

    private static void Pause(TimeSpan duration, CancellationToken stoppingToken) =>
        stoppingToken.WaitHandle.WaitOne(duration);

    private static string Truncate(string text) =>
        text.Length <= MaxErrorLength ? text : text[..MaxErrorLength];
}
