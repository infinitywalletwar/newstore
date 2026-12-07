using System.Diagnostics.Metrics;

using NewStore.Orders.Orders;

namespace NewStore.Orders;

/// <summary>
/// The checkout's numbers. The meter is named <c>NewStore.Orders</c>, so <c>AddServiceDefaults</c> exports it without registration.
/// Tags are small fixed sets: an order's id is on its spans (ADR 0026), never on a metric.
/// </summary>
public sealed class OrdersMetrics : IDisposable
{
    private readonly Meter _meter = new("NewStore.Orders");
    private readonly Counter<long> _transitions;
    private readonly Histogram<double> _completionDelay;

    public OrdersMetrics()
    {
        _transitions = _meter.CreateCounter<long>(
            "orders.transitions", unit: "{order}", description: "Orders that moved to a status. Reserved is the creation.");
        _completionDelay = _meter.CreateHistogram(
            "orders.completion.delay", unit: "s", description: "Time from the payment's success to the order's completion.",
            advice: new InstrumentAdvice<double>
            {
                HistogramBucketBoundaries = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60],
            });
    }

    public void RecordTransition(OrderStatus status) =>
        _transitions.Add(1, new KeyValuePair<string, object?>("status", status.ToString()));

    /// <summary>The wait is measured between two machines' clocks, so a small negative value is clock skew, not time travel.</summary>
    public void RecordCompletionDelay(TimeSpan delay) => _completionDelay.Record(Math.Max(0, delay.TotalSeconds));

    public void Dispose() => _meter.Dispose();
}
