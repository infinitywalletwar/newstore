namespace NewStore.Community.Stats;

/// <summary>
/// What changed on a video's counters during one UTC day: each write adds to its day's row the same difference it adds to
/// <see cref="VideoStatsRow"/>. So a day's number is the day's net change, and it can be negative: a like given on Monday and taken
/// back on Tuesday is +1 on Monday and -1 on Tuesday.
/// </summary>
public sealed class VideoDailyStats
{
    public Guid VideoId { get; init; }

    /// <summary>The UTC date.</summary>
    public DateOnly Day { get; init; }

    public long Views { get; init; }

    public long Likes { get; init; }

    public long Dislikes { get; init; }

    public long Comments { get; init; }

    public long CopiesSold { get; init; }
}
