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

    /// <summary>When a counter last changed; null means nothing to publish. Every write that changes a counter sets it.</summary>
    public DateTimeOffset? ChangedAt { get; init; }

    /// <summary>The version of the last stats published for this video; 0 before the first.</summary>
    public long PublishedVersion { get; init; }
}
