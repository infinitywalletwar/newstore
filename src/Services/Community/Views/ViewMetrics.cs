using System.Diagnostics.Metrics;

namespace NewStore.Community.Views;

/// <summary>
/// The meter is named <c>NewStore.Community</c>, as <c>ReactionMetrics</c>' is, so <c>AddServiceDefaults</c> exports it without
/// registration. The tag is a small fixed set; the video and the viewer never go on a metric.
/// </summary>
public sealed class ViewMetrics : IDisposable
{
    private readonly Meter _meter = new("NewStore.Community");
    private readonly Counter<long> _views;
    private readonly Histogram<double> _flushDuration;

    public ViewMetrics()
    {
        _views = _meter.CreateCounter<long>(
            "community.views", unit: "{view}",
            description: "View calls by outcome: counted, repeated within the viewer's 30 minutes, or dropped.");
        // From 5 ms to twice the default 5-second interval.
        _flushDuration = _meter.CreateHistogram(
            "community.views.flush.duration", unit: "s",
            description: "Duration of a view flush pass that found a batch, from taking it out of Redis to clearing it.",
            advice: new InstrumentAdvice<double> { HistogramBucketBoundaries = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10] });
    }

    public void Record(ViewOutcome outcome) =>
        _views.Add(1, new KeyValuePair<string, object?>("outcome", outcome switch
        {
            ViewOutcome.Counted => "counted",
            ViewOutcome.Repeated => "repeated",
            _ => "dropped",
        }));

    /// <summary>One pass that found a batch; passes with nothing pending, or another copy's lock, are not timed.</summary>
    public void RecordFlush(TimeSpan duration) => _flushDuration.Record(duration.TotalSeconds);

    public void Dispose() => _meter.Dispose();
}
