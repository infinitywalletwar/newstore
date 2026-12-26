namespace NewStore.Community.Stats;

/// <summary>
/// A video's counters. Each one moves in the transaction that writes the row it counts, by the difference that write made, never
/// by a <c>count(*)</c>. Named <c>Row</c> to keep it apart from the event about it. The dislike count stays in Community.
/// </summary>
public sealed class VideoStatsRow
{
    public Guid VideoId { get; init; }

    public long Views { get; init; }

    public long Likes { get; init; }

    public long Dislikes { get; init; }

    public long Comments { get; init; }

    public long RatingCount { get; init; }

    public long RatingSum { get; init; }

    /// <summary>
    /// Set by every write that changes a counter; null means nothing to publish. The value is the time the request that wrote it
    /// started, read before it waited for a connection and for this row's lock, so a later commit can write an earlier time. A flag,
    /// not a clock: a reader must not take it for the last change's time, nor clear it by comparing times. Clear it under the row's
    /// lock, in the transaction that read the counters.
    /// </summary>
    public DateTimeOffset? ChangedAt { get; init; }

    /// <summary>The version of the last stats published for this video; 0 before the first.</summary>
    public long PublishedVersion { get; init; }
}
