using System.Diagnostics;
using System.Diagnostics.Metrics;

namespace NewStore.Messaging.Telemetry;

/// <summary>
/// The library's <see cref="ActivitySource"/>, its <see cref="Meter"/> and the spans it starts. The name starts with
/// <c>NewStore.</c>, so <c>AddServiceDefaults</c> collects it. Each Start method returns null when nothing listens.
/// </summary>
internal static class MessagingTelemetry
{
    public const string SourceName = "NewStore.Messaging";

    public static readonly ActivitySource Source = new(SourceName);

    private static readonly Meter s_meter = new(SourceName);

    /// <summary>Handler failures that will be tried again without a limit, per topic. A rising count means a dependency is down.</summary>
    public static readonly Counter<long> TransientRetries = s_meter.CreateCounter<long>(
        "messaging.handler.transient_retries", description: "Handler attempts that failed transiently and will be retried.");

    /// <summary>
    /// The bucket boundaries of every duration histogram, in seconds: 5 ms up to a minute. Without advice a histogram gets the SDK's
    /// default buckets, which are meant for milliseconds, so a value in seconds would fall into one or two of them.
    /// </summary>
    private static readonly double[] s_secondBuckets = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60];

    /// <summary>How long a row waited in the outbox before Kafka acknowledged it: the relay's lag, per topic.</summary>
    public static readonly Histogram<double> PublishDelay = s_meter.CreateHistogram(
        "messaging.outbox.publish_delay", unit: "s", description: "Time from the outbox row's creation to Kafka's acknowledgement.",
        advice: new InstrumentAdvice<double> { HistogramBucketBoundaries = s_secondBuckets });

    /// <summary>
    /// How long one attempt at a message took, by topic and how the attempt ended (<see cref="Outcomes"/>). The count of each outcome
    /// is the rate of that outcome, so no separate counter is needed.
    /// </summary>
    public static readonly Histogram<double> ProcessDuration = s_meter.CreateHistogram(
        "messaging.process.duration", unit: "s", description: "Duration of one attempt to process a message, by outcome.",
        advice: new InstrumentAdvice<double> { HistogramBucketBoundaries = s_secondBuckets });

    /// <summary>The values of the <c>outcome</c> tag of <see cref="ProcessDuration"/>: a small fixed set, never a message id.</summary>
    public static class Outcomes
    {
        public const string Handled = "handled";
        public const string Duplicate = "duplicate";
        public const string Ignored = "ignored";
        public const string Retried = "retried";
        public const string DeadLettered = "dead_lettered";
    }

    public static void RecordPublishDelay(string topic, TimeSpan delay) =>
        PublishDelay.Record(Math.Max(0, delay.TotalSeconds), new KeyValuePair<string, object?>("messaging.destination.name", topic));

    public static void RecordProcess(string topic, string outcome, TimeSpan duration) =>
        ProcessDuration.Record(
            duration.TotalSeconds,
            new KeyValuePair<string, object?>("messaging.destination.name", topic),
            new KeyValuePair<string, object?>("outcome", outcome));

    /// <summary>
    /// <c>publish &lt;topic&gt;</c>, a child of the request that enqueued the event. The relay runs long after
    /// that request ended, so the parent comes from the <c>traceparent</c> stored in the outbox row.
    /// </summary>
    public static Activity? StartPublish(string topic, Guid messageId, string? traceParent) =>
        Start($"publish {topic}", ActivityKind.Producer, topic, messageId, traceParent);

    /// <summary><c>process &lt;topic&gt;</c>, a child of the publish span whose id travelled in the message's <c>traceparent</c> header.</summary>
    public static Activity? StartProcess(string topic, Guid messageId, string? traceParent) =>
        Start($"process {topic}", ActivityKind.Consumer, topic, messageId, traceParent);

    /// <summary>
    /// <c>process &lt;topic&gt;</c> for one stream batch, with <c>messaging.batch.message_count</c>. A batch mixes messages
    /// from many producers' traces, so it takes none of them as its parent.
    /// </summary>
    public static Activity? StartProcessBatch(string topic, int messageCount)
    {
        var activity = Source.StartActivity($"process {topic}", ActivityKind.Consumer, parentContext: default);
        activity?.SetTag("messaging.system", "kafka");
        activity?.SetTag("messaging.destination.name", topic);
        activity?.SetTag("messaging.batch.message_count", messageCount);
        return activity;
    }

    private static Activity? Start(string name, ActivityKind kind, string topic, Guid messageId, string? traceParent)
    {
        // No parseable parent: start a new trace instead of hanging the span under whatever is current.
        var parent = ActivityContext.TryParse(traceParent, null, out var context) ? context : default;
        var activity = Source.StartActivity(name, kind, parent);
        activity?.SetTag("messaging.system", "kafka");
        activity?.SetTag("messaging.destination.name", topic);
        activity?.SetTag("messaging.message.id", messageId.ToString());
        return activity;
    }
}
