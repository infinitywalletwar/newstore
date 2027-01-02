namespace NewStore.Catalog.Videos;

public sealed record ChannelRef(Guid Id, string Name, string Slug);

/// <summary>The channel on a video's page: a card's <see cref="ChannelRef"/> and its subscribers, 0 without stats (ADR 0040).</summary>
public sealed record VideoPageChannel(Guid Id, string Name, string Slug, long Subscribers);

/// <summary>An edition on sale as a card shows it, from Catalog's copy of Inventory's editions (ADR 0011).</summary>
public sealed record EditionOnSale(string Format, decimal Price, int CopiesLeft);

/// <summary>
/// A video's card. Of the video's editions on sale (not ended, copies left), <paramref name="CheapestEdition"/> has the lowest
/// price and <paramref name="ScarcestEdition"/> the fewest copies left, the cheaper first among equals. Both are null when
/// nothing is on sale. The counts are Community's as Catalog last received them (ADR 0040), zeros for a video without stats;
/// <paramref name="Rating"/> is the average of the reviews, null while <paramref name="RatingCount"/> is 0.
/// </summary>
public sealed record VideoSummary(
    Guid Id, string Title, int DurationSeconds, DateTimeOffset PublishedAt, ChannelRef Channel, string? ThumbnailUrl,
    string Category, EditionOnSale? CheapestEdition, EditionOnSale? ScarcestEdition,
    long Views, long Likes, double? Rating, int RatingCount);

/// <summary>A video's page. Its counts are a card's; its channel also carries the subscribers.</summary>
public sealed record VideoDetails(
    Guid Id, string Title, string Description, int DurationSeconds, DateTimeOffset PublishedAt, VideoPageChannel Channel,
    string? ThumbnailUrl, string? PlaybackUrl, string Category, IReadOnlyList<string> Tags,
    long Views, long Likes, double? Rating, int RatingCount);

/// <summary>A new draft. Without a category it is <see cref="VideoCategories.Other"/>; without tags it has none.</summary>
public sealed record CreateVideoRequest(string Title, string? Description, string? Category = null, IReadOnlyList<string>? Tags = null);

/// <summary>A video as its creator sees it in <c>/me/videos</c>: every status.</summary>
public sealed record MyVideo(
    Guid Id, string Title, string Status, DateTimeOffset CreatedAt, DateTimeOffset? PublishedAt, string? ThumbnailUrl);

/// <summary>
/// One of the caller's videos in any status, with what the studio shows and edits (<c>GET /me/videos/{id}</c>).
/// <paramref name="CommentsEnabled"/> is Catalog's switch; Community enforces the copy its snapshot carries.
/// </summary>
public sealed record MyVideoDetails(
    Guid Id, string Title, string Description, string Status, DateTimeOffset CreatedAt, DateTimeOffset? PublishedAt,
    int DurationSeconds, string? ThumbnailUrl, string? PlaybackUrl, bool CommentsEnabled);

/// <summary>
/// A change to a video (<c>PATCH /videos/{id}</c>). A null field stays as it is; an empty tag list removes the tags.
/// <paramref name="CommentsEnabled"/> turns the video's comments on or off.
/// </summary>
public sealed record UpdateVideoRequest(
    string? Title, string? Description, string? Category = null, IReadOnlyList<string>? Tags = null, bool? CommentsEnabled = null);

/// <summary>
/// Who owns a video: the creator of its channel, and the video's status. Inventory asks before it lets a creator sell
/// the video (only a published one, ADR 0019); Media asks before it lets a creator upload.
/// </summary>
public sealed record VideoOwner(Guid VideoId, Guid CreatorId, string Status);
