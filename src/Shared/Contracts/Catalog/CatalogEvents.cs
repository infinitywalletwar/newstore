namespace NewStore.Contracts.Catalog;

/// <summary>
/// Where Catalog publishes (ADR 0042). <see cref="VideoSnapshot"/> and <see cref="ChannelSnapshot"/> share this topic; the
/// key is the row's id (<c>VideoId</c>, <c>ChannelId</c>), so one row's snapshots share a partition while a video and its
/// channel may arrive in either order. Producer and consumers declare the topic with these constants, so either may create it.
/// </summary>
public static class CatalogEvents
{
    public const string Topic = "catalog.snapshots";

    public const int Partitions = 3;
}
