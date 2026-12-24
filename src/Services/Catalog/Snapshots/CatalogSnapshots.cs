using Microsoft.EntityFrameworkCore;

using NewStore.Contracts.Catalog;
using NewStore.Messaging;

namespace NewStore.Catalog.Snapshots;

/// <summary>
/// Enqueues the snapshot of one video or one channel (ADR 0042). Every write that changes a row calls one of these after its
/// change, inside its transaction, and so does the snapshot pass. Each reads the row as the transaction sees it, enqueues the
/// snapshot with the row's <c>version</c> and marks that version sent in <c>snapshot_version</c>. The mark is written at once;
/// the outbox row waits for the caller's <c>SaveChangesAsync</c>, and the commit makes the change, the mark and the snapshot
/// visible together.
/// </summary>
public static class CatalogSnapshots
{
    public static async Task EnqueueVideoAsync(
        CatalogDbContext db, IOutbox outbox, Guid videoId, DateTimeOffset now, CancellationToken ct)
    {
        RequireTransaction(db);
        ArgumentNullException.ThrowIfNull(outbox);

        var eventId = Guid.CreateVersion7(now);
        var snapshot = await db.Videos
            .Where(v => v.Id == videoId)
            .Join(db.Channels, v => v.ChannelId, c => c.Id, (v, c) => new VideoSnapshot
            {
                EventId = eventId,
                OccurredAt = now,
                VideoId = v.Id,
                ChannelId = v.ChannelId,
                CreatorId = c.CreatorId,
                Title = v.Title,
                ThumbnailPath = v.ThumbnailPath,
                DurationSeconds = v.DurationSeconds,
                Status = v.Status.ToString(),
                Visibility = v.Visibility.ToString(),
                CommentsEnabled = v.CommentsEnabled,
                PublishedAt = v.PublishedAt,
                Version = v.Version,
            })
            .SingleAsync(ct);

        outbox.Enqueue(snapshot, CatalogEvents.Topic, videoId.ToString());

        // Never backwards: when the pass read an older version while an edit committed a newer one, the edit's mark stays.
        await db.Videos
            .Where(v => v.Id == videoId && v.SnapshotVersion < snapshot.Version)
            .ExecuteUpdateAsync(set => set.SetProperty(v => v.SnapshotVersion, snapshot.Version), ct);
    }

    public static async Task EnqueueChannelAsync(
        CatalogDbContext db, IOutbox outbox, Guid channelId, DateTimeOffset now, CancellationToken ct)
    {
        RequireTransaction(db);
        ArgumentNullException.ThrowIfNull(outbox);

        var eventId = Guid.CreateVersion7(now);
        // AvatarPath stays null: a channel has no avatar yet.
        var snapshot = await db.Channels
            .Where(c => c.Id == channelId)
            .Select(c => new ChannelSnapshot
            {
                EventId = eventId,
                OccurredAt = now,
                ChannelId = c.Id,
                OwnerId = c.CreatorId,
                Slug = c.Slug,
                Name = c.Name,
                Version = c.Version,
            })
            .SingleAsync(ct);

        outbox.Enqueue(snapshot, CatalogEvents.Topic, channelId.ToString());

        await db.Channels
            .Where(c => c.Id == channelId && c.SnapshotVersion < snapshot.Version)
            .ExecuteUpdateAsync(set => set.SetProperty(c => c.SnapshotVersion, snapshot.Version), ct);
    }

    /// <summary>
    /// Without the caller's transaction the mark would commit on its own and the snapshot could be lost with the context: the
    /// row would then look sent and never be sent.
    /// </summary>
    private static void RequireTransaction(CatalogDbContext db)
    {
        ArgumentNullException.ThrowIfNull(db);
        if (db.Database.CurrentTransaction is null)
        {
            throw new InvalidOperationException("A snapshot is enqueued inside the transaction of the write it describes.");
        }
    }
}
