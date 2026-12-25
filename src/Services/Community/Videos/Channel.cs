namespace NewStore.Community.Videos;

/// <summary>
/// Community's copy of one of Catalog's channels, as its newest <c>ChannelSnapshot</c> described it (ADR 0042). Written only by
/// <see cref="ChannelSnapshotHandler"/>.
/// </summary>
public sealed class Channel
{
    /// <summary>The channel's id in Catalog, not generated here.</summary>
    public Guid ChannelId { get; init; }

    /// <summary>The user who opened the channel.</summary>
    public Guid OwnerId { get; init; }

    public required string Slug { get; init; }

    public required string Name { get; init; }

    public string? AvatarPath { get; init; }

    /// <summary>The version of the snapshot this row came from. A snapshot with a version at or below it changes nothing.</summary>
    public long Version { get; init; }
}
