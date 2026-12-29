namespace NewStore.Community.Stats;

/// <summary>
/// The UTC day of the stats pass's last run: one row, <see cref="Id"/> 1. A pass on a later day first publishes again every video
/// with views on the days that have left the seven-day window since, then moves the day, in its transaction. Kept in the database,
/// not in a copy's memory, so the move happens once across copies and restarts, and a pass after days with every copy down still
/// knows every day that left.
/// </summary>
public sealed class StatsWindow
{
    /// <summary>Always 1.</summary>
    public int Id { get; init; }

    /// <summary>The UTC day of the last pass; its window was this day and the six before it.</summary>
    public DateOnly Day { get; init; }
}
