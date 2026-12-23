using System.Diagnostics;
using System.Text.Json;

using Confluent.Kafka;

using NewStore.Messaging.Kafka;

namespace NewStore.Messaging.Streams;

/// <summary>
/// <see cref="IStreamProducer"/> over the service's one <see cref="KafkaProducer"/>: idempotent, <c>acks=all</c>, and
/// <c>MessageTimeoutMs</c> = <see cref="MessagingOptions.ProduceTimeout"/>. A stream message has no <c>message-id</c>: no
/// inbox reads it, and the handler dedupes by the message's own natural key. It waits for <see cref="TopicsState.Ready"/>
/// before it produces, so a service that starts before its topics exist cannot make one with the wrong partition count.
/// </summary>
internal sealed class StreamProducer(KafkaProducer producer, TopicsState topics) : IStreamProducer
{
    public async Task ProduceAsync<TMessage>(string topic, string key, TMessage message, CancellationToken cancellationToken)
        where TMessage : class
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(topic);
        ArgumentException.ThrowIfNullOrWhiteSpace(key);
        ArgumentNullException.ThrowIfNull(message);

        // Produce nothing before the topics exist: a producer asks the broker to auto-create a missing topic by default
        // (librdkafka's allow.auto.create.topics is true for a producer), and a broker that allows it makes the topic with its
        // default partition count (ADR 0008). The caller's token ends the wait, and the courier's tick simply tries again.
        await topics.Ready.WaitAsync(cancellationToken);

        var kafkaMessage = new Message<string, string>
        {
            Key = key,
            // The static type TMessage, as the outbox does: the consumer deserialises into the same type.
            Value = JsonSerializer.Serialize(message),
            Headers = [],
        };
        kafkaMessage.Headers.Add(MessageHeaders.Type, typeof(TMessage).FullName!);
        if (Activity.Current is { IdFormat: ActivityIdFormat.W3C, Id: { } traceParent })
        {
            kafkaMessage.Headers.Add(MessageHeaders.TraceParent, traceParent);
        }

        await producer.ProduceAsync(topic, kafkaMessage, cancellationToken);
    }
}
