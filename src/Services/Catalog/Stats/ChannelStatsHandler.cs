using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Caching.Hybrid;

using NewStore.Contracts.Community;
using NewStore.Messaging;

namespace NewStore.Catalog.Stats;

/// <summary>
/// Keeps the newest stats of each channel (ADR 0040): one upsert guarded by the version, as <see cref="VideoStatsHandler"/>.
/// The channel need not exist here.
/// </summary>
public sealed partial class ChannelStatsHandler(
    CatalogDbContext db, HybridCache cache, TimeProvider time, ILogger<ChannelStatsHandler> logger)
    : IIntegrationEventHandler<ChannelStats>
{
    public async Task HandleAsync(ChannelStats integrationEvent, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(integrationEvent);

        // Runs in the transaction the dispatcher opened on this context, so it commits with the inbox row.
        var changed = await db.Database.ExecuteSqlAsync(
            $"""
            INSERT INTO channel_stats (channel_id, subscribers, version, updated_at)
            VALUES ({integrationEvent.ChannelId}, {integrationEvent.Subscribers}, {integrationEvent.Version}, {time.GetUtcNow()})
            ON CONFLICT (channel_id) DO UPDATE SET
                subscribers = excluded.subscribers,
                version = excluded.version,
                updated_at = excluded.updated_at
            WHERE channel_stats.version < excluded.version
            """,
            cancellationToken);

        if (changed == 0)
        {
            StaleStatsIgnored(logger, integrationEvent.ChannelId, integrationEvent.Version);
            return;
        }

        // The channel's pages show the count, and so does each of its video pages: drop them all, as a rename does
        // (ChannelEndpoints). A channel Catalog does not hold has no page to drop. Before the commit, as VideoStatsHandler's drop.
        var channelId = integrationEvent.ChannelId;
        var slug = await db.Channels.Where(c => c.Id == channelId).Select(c => c.Slug).FirstOrDefaultAsync(cancellationToken);
        if (slug is null)
        {
            return;
        }

        var videoIds = await db.Videos.Where(v => v.ChannelId == channelId).Select(v => v.Id).ToListAsync(cancellationToken);
        await cache.RemoveByTagAsync([$"channel:{slug}", .. videoIds.Select(id => $"video:{id}")], cancellationToken);
    }

    [LoggerMessage(Level = LogLevel.Debug, Message = "Ignored stale stats of channel {ChannelId}: version {Version} is not newer than the stored one.")]
    private static partial void StaleStatsIgnored(ILogger logger, Guid channelId, long version);
}
