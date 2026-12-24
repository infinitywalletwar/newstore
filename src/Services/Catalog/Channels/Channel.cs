namespace NewStore.Catalog.Channels;

/// <summary>A creator's channel. Its <see cref="Slug"/> is the public address: lower-case letters, digits and hyphens.</summary>
public sealed class Channel
{
    public const int NameMaxLength = 80;

    public const int DescriptionMaxLength = 1000;

    public Guid Id { get; init; }

    public Guid CreatorId { get; init; }

    public required string Name { get; init; }

    public required string Slug { get; init; }

    public required string Description { get; init; }

    public DateTimeOffset CreatedAt { get; init; }

    /// <summary>1 for a new row; every write that changes the row adds 1 in the same statement (ADR 0042).</summary>
    public long Version { get; init; } = 1;

    /// <summary>The <see cref="Version"/> whose snapshot is in the outbox. Below <see cref="Version"/>, the snapshot pass sends the row.</summary>
    public long SnapshotVersion { get; init; }
}
