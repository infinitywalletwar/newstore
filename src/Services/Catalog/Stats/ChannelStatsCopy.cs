namespace NewStore.Catalog.Stats;

/// <summary>
/// Catalog's copy of a channel's counters, the newest <c>ChannelStats</c> Community published (ADR 0040). Written only by
/// <see cref="ChannelStatsHandler"/>. There is no foreign key to <c>channels</c>, for the same reason as <see cref="VideoStatsCopy"/>.
/// </summary>
public sealed class ChannelStatsCopy
{
    public Guid ChannelId { get; init; }

    public long Subscribers { get; init; }

    /// <summary>The version of the snapshot this row came from. A snapshot with a version at or below it is ignored.</summary>
    public long Version { get; init; }

    public DateTimeOffset UpdatedAt { get; init; }
}
