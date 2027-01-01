using System.Diagnostics.Metrics;

namespace NewStore.Inventory;

/// <summary>
/// The meter is named <c>NewStore.Inventory</c>, so <c>AddServiceDefaults</c> exports it without registration.
/// </summary>
public sealed class InventoryMetrics : IDisposable
{
    private readonly Meter _meter = new("NewStore.Inventory");
    private readonly Counter<long> _reservations;
    private readonly Histogram<int> _attempts;
    private readonly Counter<long> _confirms;
    private readonly Histogram<double> _confirmLateness;

    public InventoryMetrics()
    {
        _reservations = _meter.CreateCounter<long>("inventory.reservations", description: "Reserve calls by outcome.");
        _attempts = _meter.CreateHistogram<int>(
            "inventory.reserve.attempts", description: "Database round trips of one reserve; 1 means no retry.");
        _confirms = _meter.CreateCounter<long>(
            "inventory.confirms", description: "Confirm calls by outcome. retaken: the hold had ended and the copy came back from the shelf.");
        _confirmLateness = _meter.CreateHistogram(
            "inventory.confirm.lateness", unit: "s",
            description: "How long after the hold's end the confirm of a held reservation arrived, by outcome.",
            advice: new InstrumentAdvice<double> { HistogramBucketBoundaries = [1, 5, 15, 60, 300, 900, 1800, 3600] });
    }

    public void RecordReserve(ReserveOutcome outcome, int attempts)
    {
        _reservations.Add(1, new KeyValuePair<string, object?>("outcome", outcome.GetType().Name));
        _attempts.Record(attempts);
    }

    /// <summary>
    /// One confirm that reached its outcome. <paramref name="lateness"/>: how long after the hold's end the confirm of a held
    /// reservation arrived, recorded with the same outcome tag; null when it was in time or never held.
    /// </summary>
    public void RecordConfirm(ConfirmOutcome outcome, TimeSpan? lateness)
    {
        var tag = new KeyValuePair<string, object?>("outcome", outcome switch
        {
            ConfirmOutcome.Confirmed { Retaken: true } => "retaken",
            ConfirmOutcome.Confirmed => "confirmed",
            ConfirmOutcome.Expired => "expired",
            ConfirmOutcome.Released => "released",
            _ => "not-found",
        });
        _confirms.Add(1, tag);
        if (lateness is { } late)
        {
            _confirmLateness.Record(late.TotalSeconds, tag);
        }
    }

    public void Dispose() => _meter.Dispose();
}
