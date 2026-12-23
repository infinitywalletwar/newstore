namespace NewStore.Catalog.Channels;

public sealed record CreateChannelRequest(string Name, string Slug, string? Description);

public sealed record ChannelResponse(Guid Id, string Name, string Slug, string? Description);

/// <summary>The caller's own channel, as <c>GET /me/channel</c> and <c>PATCH /me/channel</c> answer it.</summary>
public sealed record MyChannel(Guid Id, string Name, string Slug, string Description, DateTimeOffset CreatedAt);

/// <summary>A change to the caller's channel. A null field stays as it is. There is no slug: a channel's address never changes.</summary>
public sealed record UpdateChannelRequest(string? Name, string? Description);
