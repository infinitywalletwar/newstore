using NewStore.Messaging;

namespace NewStore.Contracts.Catalog;

/// <summary>
/// A channel as Catalog holds it after a change (ADR 0042), on <see cref="CatalogEvents.Topic"/> with the key
/// <see cref="ChannelId"/>. A consumer keeps the snapshot with the highest <see cref="Version"/> and never waits for or rejects a
/// gap, as for <see cref="VideoSnapshot"/>.
/// </summary>
public sealed record ChannelSnapshot : IIntegrationEvent
{
    public required Guid EventId { get; init; }

    public required DateTimeOffset OccurredAt { get; init; }

    public required Guid ChannelId { get; init; }

    /// <summary>The user who opened the channel (Catalog's <c>creator_id</c>).</summary>
    public required Guid OwnerId { get; init; }

    public required string Slug { get; init; }

    public required string Name { get; init; }

    /// <summary>Null: Catalog's channels have no avatar yet.</summary>
    public string? AvatarPath { get; init; }

    /// <summary>1 for the row's first state, then one more for each change. A consumer may not see every one.</summary>
    public required long Version { get; init; }
}
