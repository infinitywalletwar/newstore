namespace NewStore.Community.Stats;

/// <summary>
/// A channel's subscriber counter. It moves in the transaction that writes or deletes the subscription it counts, by the
/// difference that write made, never by a <c>count(*)</c>. Named <c>Row</c> to keep it apart from the event about it.
/// </summary>
public sealed class ChannelStatsRow
{
    public Guid ChannelId { get; init; }

    public long Subscribers { get; init; }

    /// <summary>
    /// Set by every write that changes the counter; null means nothing to publish. As on <see cref="VideoStatsRow.ChangedAt"/>, the
    /// value is the time the request that wrote it started: a flag, not a clock. Clear it under the row's lock, in the transaction
    /// that read the counter.
    /// </summary>
    public DateTimeOffset? ChangedAt { get; init; }

    /// <summary>The version of the last stats published for this channel; 0 before the first.</summary>
    public long PublishedVersion { get; init; }
}
