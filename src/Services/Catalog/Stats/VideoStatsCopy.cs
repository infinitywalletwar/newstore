namespace NewStore.Catalog.Stats;

/// <summary>
/// Catalog's copy of a video's counters, the newest <c>VideoStats</c> Community published (ADR 0040). Written only by
/// <see cref="VideoStatsHandler"/>. There is no foreign key to <c>videos</c>: stats can arrive for a video Catalog does not hold,
/// and a video that appears later shows them.
/// </summary>
public sealed class VideoStatsCopy
{
    public Guid VideoId { get; init; }

    public long Views { get; init; }

    public long Likes { get; init; }

    public long Comments { get; init; }

    public int RatingCount { get; init; }

    public long RatingSum { get; init; }

    /// <summary>The views of the last seven UTC days, as of the snapshot. <c>sort=popular</c> orders by it.</summary>
    public long ViewsLast7Days { get; init; }

    /// <summary>The version of the snapshot this row came from. A snapshot with a version at or below it is ignored.</summary>
    public long Version { get; init; }

    public DateTimeOffset UpdatedAt { get; init; }
}
