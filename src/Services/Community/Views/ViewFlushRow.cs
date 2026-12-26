namespace NewStore.Community.Views;

/// <summary>
/// One flush whose counts PostgreSQL holds: the row commits in the transaction that adds them. A batch whose id is here has been
/// applied, so a pass that finds it still in Redis only clears it (ADR 0041). Named <c>Row</c>, as <c>VideoStatsRow</c> is, to keep
/// it apart from <see cref="ViewFlush"/>, the pass that writes it.
/// </summary>
public sealed class ViewFlushRow
{
    /// <summary>The batch's id, made by the pass that took the batch out of <c>views:pending</c> and kept with it in Redis.</summary>
    public Guid Id { get; init; }

    /// <summary>The start of the pass that applied the batch.</summary>
    public DateTimeOffset FlushedAt { get; init; }
}
