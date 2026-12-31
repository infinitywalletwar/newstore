using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Caching.Hybrid;

using NewStore.Contracts.Community;
using NewStore.Messaging;

namespace NewStore.Catalog.Stats;

/// <summary>
/// Keeps the newest stats of each video (ADR 0040), as <c>EditionSnapshotHandler</c> keeps editions (ADR 0011): one upsert, guarded
/// by the version, so a late or repeated snapshot cannot move a count back. The video need not exist here.
/// </summary>
public sealed partial class VideoStatsHandler(
    CatalogDbContext db, HybridCache cache, TimeProvider time, ILogger<VideoStatsHandler> logger)
    : IIntegrationEventHandler<VideoStats>
{
    public async Task HandleAsync(VideoStats integrationEvent, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(integrationEvent);

        // Runs in the transaction the dispatcher opened on this context, so it commits with the inbox row.
        // The interpolated values become parameters, not text in the SQL.
        var changed = await db.Database.ExecuteSqlAsync(
            $"""
            INSERT INTO video_stats (video_id, views, likes, comments, rating_count, rating_sum, views_last_7_days, version, updated_at)
            VALUES ({integrationEvent.VideoId}, {integrationEvent.Views}, {integrationEvent.Likes}, {integrationEvent.Comments},
                    {integrationEvent.RatingCount}, {integrationEvent.RatingSum}, {integrationEvent.ViewsLast7Days},
                    {integrationEvent.Version}, {time.GetUtcNow()})
            ON CONFLICT (video_id) DO UPDATE SET
                views = excluded.views,
                likes = excluded.likes,
                comments = excluded.comments,
                rating_count = excluded.rating_count,
                rating_sum = excluded.rating_sum,
                views_last_7_days = excluded.views_last_7_days,
                version = excluded.version,
                updated_at = excluded.updated_at
            WHERE video_stats.version < excluded.version
            """,
            cancellationToken);

        if (changed == 0)
        {
            StaleStatsIgnored(logger, integrationEvent.VideoId, integrationEvent.Version);
            return;
        }

        // The video page shows the counts and lives 60 s in the cache, so drop it. This runs before the dispatcher commits: a read
        // in between caches the old counts again until the next stats or 60 s. The drop reaches this copy's in-process cache and
        // Redis, not another copy's in-process cache (ADR 0009).
        await cache.RemoveByTagAsync($"video:{integrationEvent.VideoId}", cancellationToken);
    }

    [LoggerMessage(Level = LogLevel.Debug, Message = "Ignored stale stats of video {VideoId}: version {Version} is not newer than the stored one.")]
    private static partial void StaleStatsIgnored(ILogger logger, Guid videoId, long version);
}
