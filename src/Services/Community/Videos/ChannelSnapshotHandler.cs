using Microsoft.EntityFrameworkCore;

using NewStore.Contracts.Catalog;
using NewStore.Messaging;

namespace NewStore.Community.Videos;

/// <summary>
/// Keeps the newest snapshot of each channel (ADR 0042), with the same version guard as <see cref="VideoSnapshotHandler"/>. A channel
/// can arrive after its videos, and nothing waits for it.
/// </summary>
public sealed partial class ChannelSnapshotHandler(CommunityDbContext db, ILogger<ChannelSnapshotHandler> logger)
    : IIntegrationEventHandler<ChannelSnapshot>
{
    public async Task HandleAsync(ChannelSnapshot integrationEvent, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(integrationEvent);

        // Runs in the transaction the dispatcher opened on this context, so it commits with the inbox row.
        // The interpolated values become parameters, not text in the SQL.
        var changed = await db.Database.ExecuteSqlAsync(
            $"""
            INSERT INTO channels (channel_id, owner_id, slug, name, avatar_path, version)
            VALUES ({integrationEvent.ChannelId}, {integrationEvent.OwnerId}, {integrationEvent.Slug}, {integrationEvent.Name},
                    {integrationEvent.AvatarPath}, {integrationEvent.Version})
            ON CONFLICT (channel_id) DO UPDATE SET
                owner_id = excluded.owner_id,
                slug = excluded.slug,
                name = excluded.name,
                avatar_path = excluded.avatar_path,
                version = excluded.version
            WHERE channels.version < excluded.version
            """,
            cancellationToken);

        if (changed == 0)
        {
            StaleSnapshotIgnored(logger, integrationEvent.ChannelId, integrationEvent.Version);
        }
    }

    [LoggerMessage(Level = LogLevel.Debug, Message = "Ignored a stale snapshot of channel {ChannelId}: version {Version} is not newer than the stored one.")]
    private static partial void StaleSnapshotIgnored(ILogger logger, Guid channelId, long version);
}
