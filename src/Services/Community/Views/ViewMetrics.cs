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

    public ViewMetrics() =>
        _views = _meter.CreateCounter<long>(
            "community.views", unit: "{view}",
            description: "View calls by outcome: counted, repeated within the viewer's 30 minutes, or dropped.");

    public void Record(ViewOutcome outcome) =>
        _views.Add(1, new KeyValuePair<string, object?>("outcome", outcome switch
        {
            ViewOutcome.Counted => "counted",
            ViewOutcome.Repeated => "repeated",
            _ => "dropped",
        }));

    public void Dispose() => _meter.Dispose();
}
