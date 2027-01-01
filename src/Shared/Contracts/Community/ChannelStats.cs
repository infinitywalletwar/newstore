using NewStore.Messaging;

namespace NewStore.Contracts.Community;

/// <summary>
/// A channel's public counters as Community holds them (ADR 0040), on <see cref="CommunityEvents.Topic"/> with the key
/// <see cref="ChannelId"/>. Published at most once a second per channel, only when the count changed. A consumer keeps the
/// snapshot with the highest <see cref="Version"/>.
/// </summary>
public sealed record ChannelStats : IIntegrationEvent
{
    public required Guid EventId { get; init; }

    public required DateTimeOffset OccurredAt { get; init; }

    public required Guid ChannelId { get; init; }

    public required long Subscribers { get; init; }

    /// <summary>1 for the channel's first stats, then one more for each. A consumer may not see every one.</summary>
    public required long Version { get; init; }
}
