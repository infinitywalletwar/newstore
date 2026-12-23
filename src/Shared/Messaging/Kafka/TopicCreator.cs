using Confluent.Kafka;
using Confluent.Kafka.Admin;

using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;

namespace NewStore.Messaging.Kafka;

/// <summary>
/// Creates the topics a service declared with <c>AddTopic</c>, and the dead-letter topic of every topic it handles, in the
/// background: the host starts without waiting for Kafka. It tries again with a growing pause until it succeeds or the host
/// stops, and each attempt is bounded by <see cref="MessagingOptions.TopicCreationTimeout"/> and cancelled by the stop.
/// <see cref="TopicsState"/> tells the readiness check and the consumers when it has succeeded.
/// </summary>
internal sealed class TopicCreator(
    MessagingRegistry registry, IOptions<MessagingOptions> options, TopicsState state, ILogger<TopicCreator> logger) : BackgroundService
{
    private static readonly TimeSpan s_firstPause = TimeSpan.FromSeconds(1);
    private static readonly TimeSpan s_maxPause = TimeSpan.FromSeconds(10);

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        // One dead-letter topic with one partition per handled topic: a failed message is an exception, not a stream.
        var deadLetters = registry.HandledTopics
            .Select(t => new TopicRegistration(t + options.Value.DeadLetterSuffix, 1));
        var specifications = registry.Topics.Concat(deadLetters)
            .DistinctBy(t => t.Name)
            .Select(t => new TopicSpecification { Name = t.Name, NumPartitions = t.Partitions, ReplicationFactor = -1 })
            .ToList();

        if (specifications.Count == 0)
        {
            state.MarkReady();
            return;
        }

        var timeout = options.Value.TopicCreationTimeout;
        using var admin = new AdminClientBuilder(new AdminClientConfig
        {
            BootstrapServers = options.Value.BootstrapServers,
            ClientId = options.Value.ClientId,
        }).Build();

        var pause = s_firstPause;
        for (var attempt = 1; !stoppingToken.IsCancellationRequested; attempt++)
        {
            try
            {
                await CreateAsync(admin, specifications, timeout, stoppingToken);
                state.MarkReady();
                return;
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
            {
                return;
            }
            catch (Exception ex) when (ex is KafkaException or CreateTopicsException)
            {
                // The broker may be down or still starting. Readiness reports it; here the work goes on.
                state.MarkFailed(ex.Message);
                MessagingLog.TopicCreationFailed(logger, attempt, pause, ex.Message);
            }

            try
            {
                await Task.Delay(pause, stoppingToken);
            }
            catch (OperationCanceledException)
            {
                return;
            }

            pause = TimeSpan.FromTicks(Math.Min(pause.Ticks * 2, s_maxPause.Ticks));
        }
    }

    private async Task CreateAsync(
        IAdminClient admin, List<TopicSpecification> specifications, TimeSpan timeout, CancellationToken cancellationToken)
    {
        // The two timeouts bound the request on the broker's side. The admin client takes no token, so WaitAsync lets the
        // host's stop end the wait; the request itself then ends at its timeout, or when the client is disposed.
        var request = admin.CreateTopicsAsync(
            specifications, new CreateTopicsOptions { RequestTimeout = timeout, OperationTimeout = timeout });
        try
        {
            await request.WaitAsync(cancellationToken);
        }
        catch (CreateTopicsException ex)
        {
            // A topic that exists already is the normal case on every start but the first.
            var failures = ex.Results.Where(r => r.Error.Code is not ErrorCode.TopicAlreadyExists and not ErrorCode.NoError).ToList();
            foreach (var created in ex.Results.Where(r => r.Error.Code == ErrorCode.NoError))
            {
                MessagingLog.TopicCreated(logger, created.Topic);
            }

            if (failures.Count > 0)
            {
                throw;
            }
        }
    }
}
