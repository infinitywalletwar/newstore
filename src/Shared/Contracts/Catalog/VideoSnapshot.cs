using NewStore.Messaging;

namespace NewStore.Contracts.Catalog;

/// <summary>
/// A video as Catalog holds it after a change (ADR 0042), on <see cref="CatalogEvents.Topic"/> with the key
/// <see cref="VideoId"/>. Catalog sends one with every change of the row. A consumer keeps the snapshot with the highest
/// <see cref="Version"/> and ignores an older or a repeated one, which may arrive later. Versions can skip numbers, so it
/// never waits for a missing version and never rejects one that skips.
/// </summary>
public sealed record VideoSnapshot : IIntegrationEvent
{
    public required Guid EventId { get; init; }

    public required DateTimeOffset OccurredAt { get; init; }

    public required Guid VideoId { get; init; }

    public required Guid ChannelId { get; init; }

    /// <summary>The creator of the video's channel.</summary>
    public required Guid CreatorId { get; init; }

    public required string Title { get; init; }

    /// <summary>Relative to the media base URL, as Catalog stores it. Null for a draft.</summary>
    public string? ThumbnailPath { get; init; }

    /// <summary>0 for a draft.</summary>
    public required int DurationSeconds { get; init; }

    /// <summary><c>Draft</c> or <c>Published</c>. A string, so the JSON does not depend on an enum's numbering; treat any other value as not public.</summary>
    public required string Status { get; init; }

    /// <summary><c>Public</c>, <c>Unlisted</c> or <c>Private</c>.</summary>
    public required string Visibility { get; init; }

    public required bool CommentsEnabled { get; init; }

    /// <summary>Null until Media publishes the video.</summary>
    public DateTimeOffset? PublishedAt { get; init; }

    /// <summary>1 for the row's first state, then one more for each change. A consumer may not see every one.</summary>
    public required long Version { get; init; }
}
