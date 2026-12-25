using Microsoft.EntityFrameworkCore;

using NewStore.Contracts.Catalog;
using NewStore.Messaging;

namespace NewStore.Community.Videos;

/// <summary>
/// Keeps the newest snapshot of each video (ADR 0042). One upsert, guarded by the version: a snapshot that is not newer than the row
/// changes nothing, so a late, reordered or resent message cannot move the copy back in time. The status and the visibility are
/// stored as they came, so a value this build does not know is kept, and <see cref="Video.IsPublic"/> answers false for it.
/// </summary>
public sealed partial class VideoSnapshotHandler(CommunityDbContext db, ILogger<VideoSnapshotHandler> logger)
    : IIntegrationEventHandler<VideoSnapshot>
{
    public async Task HandleAsync(VideoSnapshot integrationEvent, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(integrationEvent);

        // The instant, not the offset: Npgsql writes only offset 0 to timestamptz and throws for any other, which would dead-letter
        // a snapshot whose time is valid. Catalog sends UTC today; the contract does not promise it.
        var publishedAt = integrationEvent.PublishedAt?.ToUniversalTime();

        // Runs in the transaction the dispatcher opened on this context, so it commits with the inbox row.
        // The interpolated values become parameters, not text in the SQL.
        var changed = await db.Database.ExecuteSqlAsync(
            $"""
            INSERT INTO videos (video_id, channel_id, creator_id, title, thumbnail_path, duration_seconds, status, visibility,
                                comments_enabled, published_at, version)
            VALUES ({integrationEvent.VideoId}, {integrationEvent.ChannelId}, {integrationEvent.CreatorId}, {integrationEvent.Title},
                    {integrationEvent.ThumbnailPath}, {integrationEvent.DurationSeconds}, {integrationEvent.Status},
                    {integrationEvent.Visibility}, {integrationEvent.CommentsEnabled}, {publishedAt},
                    {integrationEvent.Version})
            ON CONFLICT (video_id) DO UPDATE SET
                channel_id = excluded.channel_id,
                creator_id = excluded.creator_id,
                title = excluded.title,
                thumbnail_path = excluded.thumbnail_path,
                duration_seconds = excluded.duration_seconds,
                status = excluded.status,
                visibility = excluded.visibility,
                comments_enabled = excluded.comments_enabled,
                published_at = excluded.published_at,
                version = excluded.version
            WHERE videos.version < excluded.version
            """,
            cancellationToken);

        if (changed == 0)
        {
            StaleSnapshotIgnored(logger, integrationEvent.VideoId, integrationEvent.Version);
        }
    }

    [LoggerMessage(Level = LogLevel.Debug, Message = "Ignored a stale snapshot of video {VideoId}: version {Version} is not newer than the stored one.")]
    private static partial void StaleSnapshotIgnored(ILogger logger, Guid videoId, long version);
}
