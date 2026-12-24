using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;

using NewStore.Messaging;

namespace NewStore.Catalog.Snapshots;

/// <summary>
/// Every <see cref="CatalogOptions.SnapshotPassInterval"/>, publishes each video and channel whose <c>snapshot_version</c> is
/// below its <c>version</c>, through <see cref="CatalogSnapshots"/> (ADR 0042). The writes publish their own snapshots; this
/// sends the rows no write has touched since the snapshots began, the seed's rows (the migrate job starts no host), and a row
/// whose <c>snapshot_version</c> was reset for a replay. While a pass fills its batch, more rows are probably waiting, so the
/// next one starts without the wait. The timer runs on the <see cref="TimeProvider"/>, so tests move it with the clock.
/// </summary>
public sealed partial class SnapshotPass(
    IServiceScopeFactory scopes, TimeProvider time, IOptions<CatalogOptions> options, ILogger<SnapshotPass> logger)
    : BackgroundService
{
    /// <summary>The most rows one pass sends, channels and videos together.</summary>
    public const int BatchSize = 100;

    // One key per purpose in Catalog's database: the ADR's number and the purpose's, as Inventory's 11_001 (ADR 0011).
    private const long AdvisoryLockKey = 42_001;

    private PeriodicTimer? _timer;

    /// <summary>
    /// One pass, in one transaction: enqueues a snapshot of up to <see cref="BatchSize"/> rows whose snapshot is behind,
    /// channels first. Returns how many it enqueued, or null when another copy's pass holds the lock.
    /// </summary>
    public static async Task<int?> PublishBatchAsync(CatalogDbContext db, IOutbox outbox, DateTimeOffset now, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(db);

        await using var transaction = await db.Database.BeginTransactionAsync(ct);

        // Another copy's pass may be running: this one skips the tick instead of waiting. The lock goes at the end of the
        // transaction, on commit or rollback, so a crashed pass cannot leave it held.
        var locked = await db.Database
            .SqlQuery<bool>($"SELECT pg_try_advisory_xact_lock({AdvisoryLockKey}) AS \"Value\"")
            .SingleAsync(ct);
        if (!locked)
        {
            return null;
        }

        // The ids are read without locks; each mark locks its row until this batch commits, so an edit of a row in the batch
        // waits at most one batch. An edit that commits between this read and the mark has sent its own snapshot.
        var channelIds = await db.Channels
            .Where(c => c.SnapshotVersion < c.Version)
            .OrderBy(c => c.Id)
            .Select(c => c.Id)
            .Take(BatchSize)
            .ToListAsync(ct);
        foreach (var channelId in channelIds)
        {
            await CatalogSnapshots.EnqueueChannelAsync(db, outbox, channelId, now, ct);
        }

        var videoIds = await db.Videos
            .Where(v => v.SnapshotVersion < v.Version)
            .OrderBy(v => v.Id)
            .Select(v => v.Id)
            .Take(BatchSize - channelIds.Count)
            .ToListAsync(ct);
        foreach (var videoId in videoIds)
        {
            await CatalogSnapshots.EnqueueVideoAsync(db, outbox, videoId, now, ct);
        }

        await db.SaveChangesAsync(ct);
        await transaction.CommitAsync(ct);
        return channelIds.Count + videoIds.Count;
    }

    /// <summary>
    /// Makes the timer before the host has started, so the first pass is due one interval after the start. Since .NET 10 all of
    /// <see cref="ExecuteAsync"/> runs on a background thread
    /// (https://learn.microsoft.com/dotnet/core/compatibility/extensions/10.0/backgroundservice-executeasync-task), so a timer made
    /// there would start at some later moment, and a test that moves the clock right after the start could move it too early.
    /// </summary>
    public override Task StartAsync(CancellationToken cancellationToken)
    {
        _timer = new PeriodicTimer(options.Value.SnapshotPassInterval, time);
        return base.StartAsync(cancellationToken);
    }

    public override void Dispose()
    {
        _timer?.Dispose();
        base.Dispose();
    }

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        var timer = _timer ?? throw new InvalidOperationException("StartAsync makes the timer before ExecuteAsync runs.");
        try
        {
            while (await timer.WaitForNextTickAsync(stoppingToken))
            {
                await TickAsync(stoppingToken);
            }
        }
        catch (OperationCanceledException)
        {
            // Shutting down.
        }
    }

    private async Task TickAsync(CancellationToken ct)
    {
        try
        {
            int? sent;
            do
            {
                await using var scope = scopes.CreateAsyncScope();
                sent = await PublishBatchAsync(
                    scope.ServiceProvider.GetRequiredService<CatalogDbContext>(),
                    scope.ServiceProvider.GetRequiredService<IOutbox>(),
                    time.GetUtcNowToMicrosecond(),
                    ct);
                if (sent > 0)
                {
                    Published(logger, sent.Value);
                }
            }
            while (sent == BatchSize);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            // A failed pass (the database is down) is tried again on the next tick; it must not end the loop.
            PassFailed(logger, ex);
        }
    }

    [LoggerMessage(Level = LogLevel.Information, Message = "Enqueued {Count} catalog snapshot(s).")]
    private static partial void Published(ILogger logger, int count);

    [LoggerMessage(Level = LogLevel.Error, Message = "The catalog snapshot pass failed; it runs again on the next tick.")]
    private static partial void PassFailed(ILogger logger, Exception exception);
}
