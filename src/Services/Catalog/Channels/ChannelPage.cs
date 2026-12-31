using NewStore.Catalog.Videos;

namespace NewStore.Catalog.Channels;

/// <summary>A channel's page. <paramref name="Subscribers"/> is Community's count, 0 without stats (ADR 0040).</summary>
public sealed record ChannelPage(
    Guid Id, string Name, string Slug, string Description, long Subscribers, PagedResult<VideoSummary> Videos);
