using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Caching.Hybrid;

using NewStore.Catalog.Videos;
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
    /// <summary>
    /// How many of the videos' tags are dropped at once. Measured with 1,000 tags against Redis in Testcontainers: one at a time
    /// took 219 to 256 ms, 32 at a time 14 to 20 ms, and 64 or 128 only a few ms less while putting twice or four times as many
    /// commands at once on the one Redis connection the page reads share.
    /// </summary>
    private const int DropConcurrency = 32;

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

        // The channel's pages show the count, and so does each of its video pages: drop them, as a rename does (ChannelEndpoints).
        // A channel Catalog does not hold has no page to drop. Before the commit, as VideoStatsHandler's drop.
        var channelId = integrationEvent.ChannelId;
        var slug = await db.Channels.Where(c => c.Id == channelId).Select(c => c.Slug).FirstOrDefaultAsync(cancellationToken);
        if (slug is null)
        {
            return;
        }

        // Only a published video's page is ever cached (a draft is a 404, and the endpoint removes a cached miss), so a draft's
        // tag would be a Redis write and a key that lives 1,000 days for nothing.
        var videoIds = await db.Videos
            .Where(v => v.ChannelId == channelId && v.Status == VideoStatus.Published)
            .Select(v => v.Id)
            .ToListAsync(cancellationToken);

        // RemoveByTagAsync with a list awaits one tag after another (HybridCache's default; DefaultHybridCache overrides only the
        // single tag), so a big channel waited for one Redis round trip per video. These calls overlap instead, and
        // StackExchange.Redis pipelines them over its one connection.
        await Parallel.ForEachAsync(
            videoIds,
            new ParallelOptions { MaxDegreeOfParallelism = DropConcurrency, CancellationToken = cancellationToken },
            (id, token) => cache.RemoveByTagAsync($"video:{id}", token));

        // The channel's own page last: dropped first, a read during the videos' drops would cache the old count for 60 s.
        await cache.RemoveByTagAsync($"channel:{slug}", cancellationToken);
    }

    [LoggerMessage(Level = LogLevel.Debug, Message = "Ignored stale stats of channel {ChannelId}: version {Version} is not newer than the stored one.")]
    private static partial void StaleStatsIgnored(ILogger logger, Guid channelId, long version);
}
