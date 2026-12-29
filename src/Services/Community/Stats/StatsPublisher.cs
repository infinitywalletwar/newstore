using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;

using NewStore.Contracts.Community;
using NewStore.Messaging;

using Npgsql;

namespace NewStore.Community.Stats;

/// <summary>What one stats pass enqueued: how many videos' and channels' stats.</summary>
public readonly record struct StatsPassResult(int Videos, int Channels);

/// <summary>
/// Publishes the counters Catalog shows (ADR 0040). Every <see cref="StatsOptions.PublishInterval"/> a pass on every copy of the
/// service enqueues, through the outbox, a <see cref="VideoStats"/> for each video and a <see cref="ChannelStats"/> for each
/// channel whose <c>changed_at</c> a write has set, and clears the flag, in one transaction; its advisory lock lets one copy's pass
/// run at a time. However many likes land inside an interval, a video gets one event for them. The timer runs on the
/// <see cref="TimeProvider"/>, so tests move it with the clock.
/// </summary>
public sealed partial class StatsPublisher(
    IServiceScopeFactory scopes,
    StatsPublisherHeartbeat heartbeat,
    TimeProvider time,
    IOptions<StatsOptions> options,
    ILogger<StatsPublisher> logger) : BackgroundService
{
    /// <summary>
    /// How many times one tick runs a pass that PostgreSQL rolled back to break a deadlock (40P01). After the last, the error is
    /// logged and the next tick tries again.
    /// </summary>
    public const int MaxAttempts = 3;

    private PeriodicTimer? _timer;

    /// <summary>
    /// One pass, in one transaction; null when another copy's pass holds the lock. The order of its locks keeps ADR 0041's rule:
    /// <list type="number">
    /// <item>The pass's advisory lock, tried, not waited for.</item>
    /// <item>The day of the last pass (<see cref="StatsWindow"/>), moved to today; on a new UTC day the videos with views on the
    /// days that have left the seven-day window since are published too, so their number falls without a new view. The pass
    /// publishes the window of the stored day, which a copy whose clock is ahead may have moved first.</item>
    /// <item>The <c>video_stats</c> rows to publish, with <c>SELECT … ORDER BY video_id FOR UPDATE</c>: "<c>ORDER BY</c> is applied
    /// first. The command sorts the result, but might then block trying to obtain a lock on one or more of the rows"
    /// (https://www.postgresql.org/docs/18/sql-select.html#SQL-FOR-UPDATE-SHARE), so they are locked in ascending order. Only rows
    /// that are there and committed; no <c>video_daily_stats</c> row is locked, only read.</item>
    /// <item>The <c>channel_stats</c> rows to publish, the same way, ascending <c>channel_id</c>.</item>
    /// <item>The events into the outbox, and every locked row's <c>changed_at</c> cleared and <c>published_version</c> raised by
    /// one, all locks held: a write that changes a row meanwhile waits for this commit and sets the flag again after it.</item>
    /// </list>
    /// </summary>
    public static async Task<StatsPassResult?> PublishAsync(CommunityDbContext db, IOutbox outbox, DateTimeOffset now, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(db);
        ArgumentNullException.ThrowIfNull(outbox);

        await using var transaction = await db.Database.BeginTransactionAsync(ct);

        // Another copy's pass is publishing: this one skips the tick. The lock goes at the end of the transaction, on commit or
        // rollback, so a crashed pass cannot leave it held.
        var locked = await db.Database
            .SqlQuery<bool>($"SELECT pg_try_advisory_xact_lock({AdvisoryLocks.StatsPublisher}, 0) AS \"Value\"")
            .SingleAsync(ct);
        if (!locked)
        {
            return null;
        }

        var leaving = await VideosLeavingTheWindowAsync(db, DateOnly.FromDateTime(now.UtcDateTime), ct);

        // The day whose window this pass publishes: the stored one, which after the statement above is the later of the day it
        // held and this copy's day. Copies' clocks differ a little, and one whose clock is behind must not publish a window that
        // a copy ahead has already moved past: no later pass would publish that video again for the day that left.
        var today = await db.StatsWindows.Select(w => w.Day).SingleAsync(ct);
        var videoIds = await db.Database.SqlQuery<Guid>(
            $"""
            SELECT video_id AS "Value" FROM video_stats
            WHERE changed_at IS NOT NULL OR video_id = ANY({leaving})
            ORDER BY video_id FOR UPDATE
            """).ToArrayAsync(ct);
        var channelIds = await db.Database.SqlQuery<Guid>(
            $"""
            SELECT channel_id AS "Value" FROM channel_stats WHERE changed_at IS NOT NULL
            ORDER BY channel_id FOR UPDATE
            """).ToArrayAsync(ct);

        if (videoIds.Length > 0)
        {
            await EnqueueVideosAsync(db, outbox, videoIds, today, now, ct);
        }

        if (channelIds.Length > 0)
        {
            await EnqueueChannelsAsync(db, outbox, channelIds, now, ct);
        }

        await db.SaveChangesAsync(ct);
        await transaction.CommitAsync(ct);
        return new StatsPassResult(videoIds.Length, channelIds.Length);
    }

    /// <summary>
    /// Moves the day of the last pass to <paramref name="today"/> and returns the videos with views on the days that have left
    /// the window since: from six days before that day to seven days before today. None on the same day, and none on the first
    /// pass ever: every video published from then on is published with its window of that day.
    /// </summary>
    private static async Task<Guid[]> VideosLeavingTheWindowAsync(CommunityDbContext db, DateOnly today, CancellationToken ct)
    {
        // One row back with the day it held when the day moved, one row with null when this pass made the row, none when the
        // row already held today (or a later day, from a copy whose clock is ahead).
        var before = await db.Database.SqlQuery<DateOnly?>(
            $"""
            INSERT INTO stats_windows (id, day) VALUES (1, {today})
            ON CONFLICT (id) DO UPDATE SET day = excluded.day WHERE stats_windows.day < excluded.day
            RETURNING old.day AS "Value"
            """).ToListAsync(ct);
        if (before is not [{ } lastDay])
        {
            return [];
        }

        var (from, to) = (lastDay.AddDays(-6), today.AddDays(-7));
        return await db.VideoDailyStats
            .Where(d => d.Day >= from && d.Day <= to && d.Views > 0)
            .Select(d => d.VideoId)
            .Distinct()
            .ToArrayAsync(ct);
    }

    /// <summary>
    /// Reads the locked videos' counters and their views of the last seven days, enqueues one <see cref="VideoStats"/> each, and
    /// clears their flags. The read is a statement of its own after the lock: under Read Committed it sees every write committed
    /// before it starts, so the counters and the days come from one state, the one the writers that held these rows left. The
    /// window has no upper bound. A day row after <paramref name="today"/> comes from a flush that has passed midnight before any
    /// pass moved the day: on a copy whose clock is ahead, or on this copy, whose pass read its time just before midnight and may
    /// then wait for that flush's lock on a total. Its views belong to the window that day will have
    /// (<c>A_day_row_after_the_stored_day_is_counted</c>).
    /// </summary>
    private static async Task EnqueueVideosAsync(
        CommunityDbContext db, IOutbox outbox, Guid[] videoIds, DateOnly today, DateTimeOffset now, CancellationToken ct)
    {
        var weekStart = today.AddDays(-6);
        var rows = await db.VideoStats
            .Where(s => videoIds.Contains(s.VideoId))
            .Select(s => new
            {
                s.VideoId,
                s.Views,
                s.Likes,
                s.Comments,
                s.RatingCount,
                s.RatingSum,
                s.PublishedVersion,
                ViewsLast7Days = db.VideoDailyStats
                    .Where(d => d.VideoId == s.VideoId && d.Day >= weekStart)
                    .Sum(d => d.Views),
            })
            .ToListAsync(ct);
        foreach (var row in rows)
        {
            outbox.Enqueue(
                new VideoStats
                {
                    EventId = Guid.CreateVersion7(now),
                    OccurredAt = now,
                    VideoId = row.VideoId,
                    Views = row.Views,
                    Likes = row.Likes,
                    Comments = row.Comments,
                    RatingCount = checked((int)row.RatingCount),
                    RatingSum = row.RatingSum,
                    ViewsLast7Days = row.ViewsLast7Days,
                    Version = row.PublishedVersion + 1,
                },
                CommunityEvents.Topic,
                row.VideoId.ToString());
        }

        await db.Database.ExecuteSqlAsync(
            $"""
            UPDATE video_stats SET changed_at = NULL, published_version = published_version + 1
            WHERE video_id = ANY({videoIds})
            """,
            ct);
    }

    /// <summary>The same for the locked channels: one <see cref="ChannelStats"/> each, and their flags cleared.</summary>
    private static async Task EnqueueChannelsAsync(
        CommunityDbContext db, IOutbox outbox, Guid[] channelIds, DateTimeOffset now, CancellationToken ct)
    {
        var rows = await db.ChannelStats
            .Where(s => channelIds.Contains(s.ChannelId))
            .Select(s => new { s.ChannelId, s.Subscribers, s.PublishedVersion })
            .ToListAsync(ct);
        foreach (var row in rows)
        {
            outbox.Enqueue(
                new ChannelStats
                {
                    EventId = Guid.CreateVersion7(now),
                    OccurredAt = now,
                    ChannelId = row.ChannelId,
                    Subscribers = row.Subscribers,
                    Version = row.PublishedVersion + 1,
                },
                CommunityEvents.Topic,
                row.ChannelId.ToString());
        }

        await db.Database.ExecuteSqlAsync(
            $"""
            UPDATE channel_stats SET changed_at = NULL, published_version = published_version + 1
            WHERE channel_id = ANY({channelIds})
            """,
            ct);
    }

    /// <summary>
    /// Makes the timer before the host has started, so the first pass is due one interval after the start, as <c>ViewFlusher</c>
    /// does: since .NET 10 all of <see cref="ExecuteAsync"/> runs on a background thread
    /// (https://learn.microsoft.com/dotnet/core/compatibility/extensions/10.0/backgroundservice-executeasync-task).
    /// </summary>
    public override Task StartAsync(CancellationToken cancellationToken)
    {
        _timer = new PeriodicTimer(options.Value.PublishInterval, time);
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

    /// <summary>
    /// One pass, run again when PostgreSQL rolled it back to break a deadlock, up to <see cref="MaxAttempts"/> passes. The pass keeps
    /// ADR 0041's lock order, so only a writer that breaks it can close a cycle with it; PostgreSQL then aborts one of the two, and
    /// "deadlocks can be handled on-the-fly by retrying transactions that abort due to deadlocks"
    /// (https://www.postgresql.org/docs/18/explicit-locking.html#LOCKING-DEADLOCKS). Each attempt has a scope of its own, so
    /// nothing the rolled-back one enqueued is left in a context.
    /// </summary>
    private async Task TickAsync(CancellationToken ct)
    {
        heartbeat.PassStarted();
        try
        {
            for (var attempt = 1; ; attempt++)
            {
                try
                {
                    await using var scope = scopes.CreateAsyncScope();
                    var result = await PublishAsync(
                        scope.ServiceProvider.GetRequiredService<CommunityDbContext>(),
                        scope.ServiceProvider.GetRequiredService<IOutbox>(),
                        time.GetUtcNow(),
                        ct);
                    if (result is { } published && (published.Videos > 0 || published.Channels > 0))
                    {
                        Published(logger, published.Videos, published.Channels);
                    }

                    return;
                }
                catch (Exception ex) when (attempt < MaxAttempts && IsDeadlock(ex))
                {
                    DeadlockLost(logger, attempt, MaxAttempts, ex);
                }
            }
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            // PostgreSQL down: nothing was cleared, so the next tick publishes the same rows. It must not end the loop.
            PassFailed(logger, ex);
        }
        finally
        {
            // After every tick, failed or not, and also when an exception ends the loop: from then on no pass runs, so a loop that
            // has stopped fails the live check once the limit has passed.
            heartbeat.Beat();
        }
    }

    /// <summary>40P01, from a statement or wrapped by <c>SaveChangesAsync</c>.</summary>
    private static bool IsDeadlock(Exception ex) =>
        (ex as PostgresException ?? ex.InnerException as PostgresException)?.SqlState == PostgresErrorCodes.DeadlockDetected;

    // Debug: while anyone likes, a pass publishes every second, and the events themselves are on the topic.
    [LoggerMessage(Level = LogLevel.Debug, Message = "Enqueued the stats of {Videos} video(s) and {Channels} channel(s).")]
    private static partial void Published(ILogger logger, int videos, int channels);

    [LoggerMessage(Level = LogLevel.Warning, Message = "The stats pass lost a deadlock (attempt {Attempt} of {MaxAttempts}); it runs again now.")]
    private static partial void DeadlockLost(ILogger logger, int attempt, int maxAttempts, Exception exception);

    [LoggerMessage(Level = LogLevel.Error, Message = "The stats pass failed; it runs again on the next tick.")]
    private static partial void PassFailed(ILogger logger, Exception exception);
}
