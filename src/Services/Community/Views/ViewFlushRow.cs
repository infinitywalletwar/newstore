namespace NewStore.Community.Views;

/// <summary>
/// One flush whose counts PostgreSQL holds: the row commits in the transaction that adds them. A batch whose id is here has been
/// applied, so a pass that finds it in Redis, left by a crash or brought back by a Redis snapshot, only clears it (ADR 0041). So a
/// row is needed as long as a Redis state saved before its pass can still be loaded; nothing deletes rows yet. Named <c>Row</c>, as
/// <c>VideoStatsRow</c> is, to keep it apart from <see cref="ViewFlush"/>, the pass that writes it.
/// </summary>
public sealed class ViewFlushRow
{
    /// <summary>The batch's id: made by the view that created <c>views:pending</c>, and kept in it when the pass renamed it.</summary>
    public Guid Id { get; init; }

    /// <summary>The start of the pass that applied the batch.</summary>
    public DateTimeOffset FlushedAt { get; init; }
}
