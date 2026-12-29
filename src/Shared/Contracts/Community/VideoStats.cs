using NewStore.Messaging;

namespace NewStore.Contracts.Community;

/// <summary>
/// A video's public counters as Community holds them (ADR 0040), on <see cref="CommunityEvents.Topic"/> with the key
/// <see cref="VideoId"/>. Community publishes one at most once a second per video, only when a counter changed or the video's
/// last seven days moved. A consumer keeps the snapshot with the highest <see cref="Version"/> and ignores an older or a repeated
/// one. The dislike count is not here: only the video's creator sees it, from Community.
/// </summary>
public sealed record VideoStats : IIntegrationEvent
{
    public required Guid EventId { get; init; }

    public required DateTimeOffset OccurredAt { get; init; }

    public required Guid VideoId { get; init; }

    public required long Views { get; init; }

    public required long Likes { get; init; }

    /// <summary>0 until comments arrive (Phase 8b).</summary>
    public required long Comments { get; init; }

    /// <summary>0 until reviews arrive (Phase 8b).</summary>
    public required int RatingCount { get; init; }

    /// <summary>The sum of the stars; the average is <c>RatingSum / RatingCount</c>. 0 until reviews arrive (Phase 8b).</summary>
    public required long RatingSum { get; init; }

    /// <summary>The views of today and the six UTC days before it, as of <see cref="OccurredAt"/>.</summary>
    public required long ViewsLast7Days { get; init; }

    /// <summary>1 for the video's first stats, then one more for each. A consumer may not see every one.</summary>
    public required long Version { get; init; }
}
