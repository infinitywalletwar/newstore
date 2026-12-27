using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;

using NewStore.Community.Videos;
using NewStore.Community.Views;

namespace NewStore.Community.Tests;

/// <summary>
/// The flush (ADR 0041): a pass moves the pending counts into <c>video_stats.views</c> and today's <c>video_daily_stats.views</c>,
/// once. It runs only when a test advances the app's clock by <see cref="ViewsAppFactory.Interval"/>, and a test knows the pass is
/// over when the loop's heartbeat has the new time. Every test makes its own videos and starts on an empty buffer.
/// </summary>
[Collection(ViewsCollectionDefinition.Name)]
public sealed class ViewFlushTests(ViewsAppFactory factory) : IClassFixture<ViewsAppFactory>, IAsyncLifetime
{
    private static readonly TimeSpan s_limit = TimeSpan.FromSeconds(30);

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    /// <summary>Flushes what an earlier test left in Redis, so a test's pass sees only that test's views.</summary>
    public async ValueTask InitializeAsync()
    {
        for (var tick = 0; await BufferHoldsAnythingAsync(); tick++)
        {
            Assert.True(tick < 5, "An earlier test left views that five passes did not flush.");
            await TickAsync();
        }
    }

    public ValueTask DisposeAsync() => ValueTask.CompletedTask;

    [Fact]
    public async Task The_flush_moves_pending_counts_into_the_total_and_the_day()
    {
        var (liked, plain) = (await factory.VideoAsync(), await factory.VideoAsync());
        using var client = factory.CreateClient();
        // A like first, so the liked video's row exists: the flush adds to it and leaves its likes alone.
        (await client.PutReactionAsync(Viewer.New(), liked, "like")).Dispose();
        await PostViewsAsync(client, liked, 3);
        await PostViewsAsync(client, plain, 1);
        using var recorder = new MetricRecorder("NewStore.Community");

        var flushedAt = await TickAsync();

        var likedRow = (await factory.StatsAsync(liked))!;
        Assert.Equal((3L, 1L, flushedAt), (likedRow.Views, likedRow.Likes, likedRow.ChangedAt));
        var plainRow = (await factory.StatsAsync(plain))!;
        Assert.Equal((1L, 0L, flushedAt), (plainRow.Views, plainRow.Likes, plainRow.ChangedAt));
        Assert.Equal(3, await DailyViewsAsync(liked, flushedAt));
        Assert.Equal(1, await DailyViewsAsync(plain, flushedAt));
        Assert.False(await BufferHoldsAnythingAsync());
        Assert.Single(recorder.Measurements("community.views.flush.duration"));
    }

    [Fact]
    public async Task A_view_of_a_video_that_is_not_public_is_dropped_at_the_flush()
    {
        var draft = await factory.VideoAsync(status: "Draft");
        var unknown = Guid.NewGuid();
        var published = await factory.VideoAsync();
        using var client = factory.CreateClient();
        await PostViewsAsync(client, draft, 2);
        await PostViewsAsync(client, unknown, 2);
        await PostViewsAsync(client, published, 1);

        await TickAsync();

        Assert.Null(await factory.StatsAsync(draft));
        Assert.Null(await factory.StatsAsync(unknown));
        Assert.Empty(await factory.DailyStatsAsync(draft));
        Assert.Empty(await factory.DailyStatsAsync(unknown));
        // The same pass counted the public video and cleared the whole batch: the dropped counts are gone, not waiting.
        Assert.Equal(1, await ViewsAsync(published));
        Assert.False(await BufferHoldsAnythingAsync());
    }

    [Fact]
    public async Task A_view_that_arrives_during_the_flush_is_counted_by_the_next_one()
    {
        var video = await factory.VideoAsync();
        using var client = factory.CreateClient();
        await PostViewsAsync(client, video, 2);

        // The pass stops at its claim of the batch: it has taken the counts out of views:pending and committed nothing yet.
        using (var hold = factory.Hooks.Hold(sql => sql.Contains("INSERT INTO view_flushes", StringComparison.Ordinal)))
        {
            factory.Clock.Advance(ViewsAppFactory.Interval);
            await hold.Reached.WaitAsync(s_limit, Ct);
            await PostViewsAsync(client, video, 1);
        }

        await WaitForTickAsync(factory.Clock.GetUtcNow(), factory.Services);

        Assert.Equal(2, await ViewsAsync(video));
        Assert.Equal(1, await factory.PendingAsync(video));

        await TickAsync();

        Assert.Equal(3, await ViewsAsync(video));
        Assert.False(await BufferHoldsAnythingAsync());
    }

    [Fact]
    public async Task A_flush_that_crashes_after_the_commit_does_not_count_twice()
    {
        var video = await factory.VideoAsync();
        using var client = factory.CreateClient();
        await PostViewsAsync(client, video, 4);
        var flushesBefore = await FlushRowsAsync();
        factory.Hooks.CrashAfterNextFlushCommit();

        var crashedAt = await TickAsync();

        // Committed and not cleared: PostgreSQL holds the counts and the flush's id, and Redis still holds the batch.
        Assert.Equal(4, await ViewsAsync(video));
        Assert.Equal(flushesBefore + 1, await FlushRowsAsync());
        Assert.True(await factory.Redis().KeyExistsAsync("views:flushing"));

        await TickAsync();

        Assert.Equal(4, await ViewsAsync(video));
        Assert.Equal(4, await DailyViewsAsync(video, crashedAt));
        Assert.Equal(flushesBefore + 1, await FlushRowsAsync());
        Assert.False(await BufferHoldsAnythingAsync());
    }

    /// <summary>
    /// A Redis that restarts from a snapshot (Compose's takes them) brings back <c>views:pending</c> as it was when the snapshot
    /// was saved, though a pass has applied and deleted it since. <c>DUMP</c> serialises a key "in the same format used by RDB"
    /// and <c>RESTORE</c> makes the key again from it (https://redis.io/docs/latest/commands/dump/), so the test saves the buffer
    /// before a pass and puts it back after, as the restart would.
    /// </summary>
    [Fact]
    public async Task A_buffer_that_comes_back_from_an_older_snapshot_is_not_counted_twice()
    {
        var video = await factory.VideoAsync();
        using var client = factory.CreateClient();
        await PostViewsAsync(client, video, 3);
        var snapshot = await factory.Redis().KeyDumpAsync("views:pending");
        Assert.NotNull(snapshot);
        var flushedAt = await TickAsync();
        Assert.Equal(3, await ViewsAsync(video));

        await factory.Redis().KeyRestoreAsync("views:pending", snapshot);
        await TickAsync();

        Assert.Equal(3, await ViewsAsync(video));
        Assert.Equal(3, await DailyViewsAsync(video, flushedAt));
        Assert.False(await BufferHoldsAnythingAsync());
    }

    [Fact]
    public async Task Two_hosts_flush_one_buffer_once()
    {
        await using var second = factory.StartSecondHost();
        // A second host of its own that runs on the fixture's clock: one advance wakes both flushes.
        Assert.NotSame(factory.Services, second.Services);
        Assert.Same(factory.Clock, second.Services.GetRequiredService<TimeProvider>());
        var errorsBefore = ErrorCount();
        var video = await factory.VideoAsync();
        using var client = factory.CreateClient();
        await PostViewsAsync(client, video, 500);
        var flushesBefore = await FlushRowsAsync();

        DateTimeOffset flushedAt = default;
        for (var tick = 0; tick < 3; tick++)
        {
            flushedAt = await TickAsync(factory.Services, second.Services);
        }

        Assert.Equal(500, await ViewsAsync(video));
        Assert.Equal(500, await DailyViewsAsync(video, flushedAt));
        Assert.Equal(flushesBefore + 1, await FlushRowsAsync());
        Assert.False(await BufferHoldsAnythingAsync());
        Assert.Equal(errorsBefore, ErrorCount());
    }

    [Fact]
    public async Task An_empty_buffer_writes_nothing()
    {
        var before = (await FlushRowsAsync(), await StatsRowsAsync());

        await TickAsync();

        Assert.Equal(before, (await FlushRowsAsync(), await StatsRowsAsync()));
        Assert.False(await BufferHoldsAnythingAsync());
    }

    /// <summary>
    /// The cleanup (the owner's 24 hours, ADR 0041): a pass that applies a batch deletes the ids applied more than
    /// <see cref="ViewFlush.FlushIdRetention"/> before it, and keeps the rest. The two rows are written as if earlier passes had
    /// applied them, one on each side of the limit.
    /// </summary>
    [Fact]
    public async Task Flush_ids_applied_more_than_24_hours_ago_are_deleted_and_the_rest_kept()
    {
        var tickAt = factory.Clock.GetUtcNow() + ViewsAppFactory.Interval;
        var (old, recent) = (Guid.CreateVersion7(), Guid.CreateVersion7());
        await InsertFlushAsync(old, tickAt - ViewFlush.FlushIdRetention - TimeSpan.FromSeconds(1));
        await InsertFlushAsync(recent, tickAt - ViewFlush.FlushIdRetention + TimeSpan.FromSeconds(1));
        var video = await factory.VideoAsync();
        using var client = factory.CreateClient();
        await PostViewsAsync(client, video, 1);
        var batch = await BufferIdAsync();

        Assert.Equal(tickAt, await TickAsync());

        Assert.Equal(new[] { batch, recent }.Order(), (await FlushIdsAsync([old, recent, batch])).Order());
        Assert.Equal(1, await ViewsAsync(video));

        // The row is a second inside the limit, so the next applied batch would delete it: in another test of this class, which
        // counts the table's rows.
        await factory.QueryAsync(db => db.Database.ExecuteSqlAsync($"DELETE FROM view_flushes WHERE id = {recent}", Ct));
    }

    /// <summary>
    /// A buffer's id is made by its first view, so a batch that waited a day in Redis (PostgreSQL was down) carries an id from a
    /// day ago. Its row is as old as its flush, not as its id: the pass that applies it keeps it, and the same buffer brought back
    /// from a Redis snapshot afterwards is still found and not counted twice. A cleanup that read the age from the id (a version 7
    /// GUID holds the time it was made) would delete the row in the pass that wrote it.
    /// </summary>
    [Fact]
    public async Task A_batch_whose_id_is_older_than_24_hours_is_kept_after_its_flush()
    {
        var video = await factory.VideoAsync();
        using var client = factory.CreateClient();
        await PostViewsAsync(client, video, 2);
        var dayOld = Guid.CreateVersion7(factory.Clock.GetUtcNow() - ViewFlush.FlushIdRetention - TimeSpan.FromHours(1));
        await factory.Redis().HashSetAsync("views:pending", "id", dayOld.ToString());
        var snapshot = await factory.Redis().KeyDumpAsync("views:pending");
        Assert.NotNull(snapshot);

        await TickAsync();
        Assert.Equal([dayOld], await FlushIdsAsync([dayOld]));

        await factory.Redis().KeyRestoreAsync("views:pending", snapshot);
        await TickAsync();

        Assert.Equal(2, await ViewsAsync(video));
        Assert.False(await BufferHoldsAnythingAsync());
    }

    /// <summary>
    /// The pass claims its batch before it cleans. A batch that is still in Redis when its row passes 24 hours, because Redis was
    /// out of reach meanwhile and every pass failed at its take, comes back to the next pass that reaches it: the claim finds the
    /// row and the pass only clears the batch, cleaning nothing. The test ages the row by hand instead of moving the clock a day,
    /// which would also cross into another day for the other tests of the class. A pass that cleaned before its claim would delete
    /// the row first and count the batch again.
    /// </summary>
    [Fact]
    public async Task A_batch_that_comes_back_after_its_id_is_24_hours_old_is_found_before_the_cleanup()
    {
        var video = await factory.VideoAsync();
        using var client = factory.CreateClient();
        await PostViewsAsync(client, video, 3);
        var batch = await BufferIdAsync();
        var snapshot = await factory.Redis().KeyDumpAsync("views:pending");
        Assert.NotNull(snapshot);
        await TickAsync();
        await factory.QueryAsync(db => db.Database.ExecuteSqlAsync(
            $"UPDATE view_flushes SET flushed_at = flushed_at - {ViewFlush.FlushIdRetention + TimeSpan.FromHours(1)} WHERE id = {batch}", Ct));

        await factory.Redis().KeyRestoreAsync("views:pending", snapshot);
        await TickAsync();

        Assert.Equal(3, await ViewsAsync(video));
        Assert.False(await BufferHoldsAnythingAsync());
        Assert.Equal([batch], await FlushIdsAsync([batch]));

        // The next batch that is applied cleans it, now that Redis no longer holds the batch.
        await PostViewsAsync(client, video, 1);
        await TickAsync();

        Assert.Empty(await FlushIdsAsync([batch]));
        Assert.Equal(4, await ViewsAsync(video));
    }

    /// <summary>A row of <c>view_flushes</c>, as a pass at <paramref name="flushedAt"/> would have left it.</summary>
    private Task<int> InsertFlushAsync(Guid id, DateTimeOffset flushedAt) =>
        factory.QueryAsync(db => db.Database.ExecuteSqlAsync($"INSERT INTO view_flushes (id, flushed_at) VALUES ({id}, {flushedAt})", Ct));

    /// <summary>Which of <paramref name="ids"/> <c>view_flushes</c> holds.</summary>
    private Task<List<Guid>> FlushIdsAsync(Guid[] ids) =>
        factory.QueryAsync(db => db.ViewFlushes.Where(f => ids.Contains(f.Id)).Select(f => f.Id).ToListAsync(Ct));

    /// <summary>The flush id of <c>views:pending</c>, set by the view that made it.</summary>
    private async Task<Guid> BufferIdAsync() => Guid.Parse((string)(await factory.Redis().HashGetAsync("views:pending", "id"))!);

    /// <summary>
    /// The lock order of the counters (A5): every writer takes a video's <c>video_stats</c> row before its
    /// <c>video_daily_stats</c> row. A like of the middle video is stopped between the two, holding its <c>video_stats</c> row;
    /// the flush of all three then waits for that row. A flush that took the day rows first would hold the one the like needs
    /// next, and PostgreSQL would end one of the two with a deadlock.
    /// </summary>
    [Fact]
    public async Task A_flush_of_several_videos_beside_a_like_of_one_of_them_does_not_deadlock()
    {
        Guid[] videos = [await factory.VideoAsync(), await factory.VideoAsync(), await factory.VideoAsync()];
        using var client = factory.CreateClient();
        foreach (var video in videos)
        {
            await PostViewsAsync(client, video, 1);
        }

        var errorsBefore = ErrorCount();
        Task<HttpResponseMessage> like;
        using (var hold = factory.Hooks.Hold(sql =>
            sql.Contains("INSERT INTO video_daily_stats", StringComparison.Ordinal) && sql.Contains("likes", StringComparison.Ordinal)))
        {
            like = client.PutReactionAsync(Viewer.New(), videos[1], "like");
            await hold.Reached.WaitAsync(s_limit, Ct);
            factory.Clock.Advance(ViewsAppFactory.Interval);
            await WaitForALockWaitAsync();
        }

        using var response = await like.WaitAsync(s_limit, Ct);
        Assert.Equal(HttpStatusCode.NoContent, response.StatusCode);
        await WaitForTickAsync(factory.Clock.GetUtcNow(), factory.Services);
        foreach (var video in videos)
        {
            Assert.Equal(1, await ViewsAsync(video));
        }

        Assert.Equal(1, (await factory.StatsAsync(videos[1]))!.Likes);
        Assert.Equal(errorsBefore, ErrorCount());
    }

    /// <summary>
    /// The rule for every writer of many counter rows is ascending <c>video_id</c> (ADR 0041). A total that a like creates while a
    /// pass runs must not make the pass lock out of order. Two videos, <c>low</c> &lt; <c>high</c> in PostgreSQL's uuid order:
    /// <c>high</c> has a total, <c>low</c> has none. The pass is held just before it writes the totals, after its ordered lock. A
    /// like of <c>low</c> then tries to create that total, and a transaction that keeps the rule (the stats publisher does) locks
    /// the totals it can see in ascending order: only <c>high</c>, because <c>low</c> is still the pass's uncommitted row; it waits
    /// for <c>high</c>. Then the pass goes on. A pass that locked only the totals that existed when it took its lock would let the
    /// like create <c>low</c>; the ordered transaction would lock <c>low</c> and wait for <c>high</c>, and the pass would then need
    /// <c>low</c>: a cycle, and PostgreSQL aborts one of them.
    /// </summary>
    [Fact]
    public async Task A_total_created_during_the_flush_does_not_break_its_lock_order()
    {
        Guid[] pair = [await factory.VideoAsync(), await factory.VideoAsync()];
        // PostgreSQL compares uuids byte by byte, which is the order of their lower-case text.
        var (low, high) = string.CompareOrdinal(pair[0].ToString(), pair[1].ToString()) < 0 ? (pair[0], pair[1]) : (pair[1], pair[0]);
        using var client = factory.CreateClient();
        (await client.PutReactionAsync(Viewer.New(), high, "like")).Dispose();
        Assert.Null(await factory.StatsAsync(low));
        await PostViewsAsync(client, low, 1);
        await PostViewsAsync(client, high, 1);
        var errorsBefore = ErrorCount();

        Task<HttpResponseMessage> like;
        Task ordered;
        using (var hold = factory.Hooks.Hold(sql => sql.Contains("views = video_stats.views +", StringComparison.Ordinal)))
        {
            factory.Clock.Advance(ViewsAppFactory.Interval);
            await hold.Reached.WaitAsync(s_limit, Ct);

            like = client.PutReactionAsync(Viewer.New(), low, "like");
            // Either the like has written its new total, or it waits for a row of the pass's.
            await EventuallyAsync(async () => like.IsCompleted || await LockWaitsAsync() > 0, "the like has written or waits");
            var waits = await LockWaitsAsync();
            TestContext.Current.TestOutputHelper?.WriteLine($"Before the ordered writer: the like has ended: {like.IsCompleted}; lock waits: {waits}.");

            ordered = LockTotalsInOrderAsync([low, high]);
            await EventuallyAsync(async () => await LockWaitsAsync() > waits, "the ordered writer waits for the pass");
        }

        await ordered.WaitAsync(s_limit, Ct);
        using var response = await like.WaitAsync(s_limit, Ct);
        Assert.Equal(HttpStatusCode.NoContent, response.StatusCode);
        await WaitForTickAsync(factory.Clock.GetUtcNow(), factory.Services);
        Assert.Equal((1L, 1L), (await ViewsAsync(low), await ViewsAsync(high)));
        Assert.Equal(1, (await factory.StatsAsync(low))!.Likes);
        Assert.Equal(errorsBefore, ErrorCount());
    }

    /// <summary>
    /// The rule for a writer that creates counter rows (ADR 0041): it inserts them in ascending <c>video_id</c>,
    /// <c>ON CONFLICT DO NOTHING</c>, before its ordered lock, as the flush does. Two public videos without a total,
    /// <c>low</c> &lt; <c>high</c>, stored <c>high</c> first, so a plan that reads <c>videos</c> in the order the rows are stored
    /// hands the flush <c>high</c> before <c>low</c>. A writer that keeps the rule creates <c>low</c> and waits; the flush of both
    /// then waits for that row. The writer then creates <c>high</c> and commits. A flush that inserted in the order it read would
    /// hold its new <c>high</c> while it waits for <c>low</c>, and the writer would wait for <c>high</c>: a cycle, and PostgreSQL
    /// aborts one of the two.
    /// </summary>
    [Fact]
    public async Task A_writer_that_creates_totals_in_order_beside_the_flush_does_not_deadlock()
    {
        var (low, high) = OrderedPair();
        await PublicVideoAsync(high);
        await PublicVideoAsync(low);
        using var client = factory.CreateClient();
        await PostViewsAsync(client, low, 1);
        await PostViewsAsync(client, high, 1);
        var errorsBefore = ErrorCount();

        await using (var scope = factory.Services.CreateAsyncScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<CommunityDbContext>();
            await using var transaction = await db.Database.BeginTransactionAsync(Ct);
            await CreateTotalAsync(db, low);
            factory.Clock.Advance(ViewsAppFactory.Interval);
            await EventuallyAsync(async () => await LockWaitsAsync() > 0, "the flush waits for the writer's new row");
            await CreateTotalAsync(db, high).WaitAsync(s_limit, Ct);
            await transaction.CommitAsync(Ct);
        }

        await WaitForTickAsync(factory.Clock.GetUtcNow(), factory.Services);
        Assert.Equal((1L, 1L), (await ViewsAsync(low), await ViewsAsync(high)));
        Assert.Equal(errorsBefore, ErrorCount());
    }

    /// <summary>Two new ids, the lower first in PostgreSQL's uuid order, which compares byte by byte as their lower-case text does.</summary>
    private static (Guid Low, Guid High) OrderedPair()
    {
        var (a, b) = (Guid.NewGuid(), Guid.NewGuid());
        return string.CompareOrdinal(a.ToString(), b.ToString()) < 0 ? (a, b) : (b, a);
    }

    /// <summary>A public video in Community's copy with the given id, written as the snapshot handler writes one.</summary>
    private Task<int> PublicVideoAsync(Guid id) =>
        factory.QueryAsync(db =>
        {
            db.Videos.Add(new Video
            {
                VideoId = id,
                ChannelId = Guid.NewGuid(),
                CreatorId = Guid.NewGuid(),
                Title = "A video",
                DurationSeconds = 60,
                Status = "Published",
                Visibility = "Public",
                CommentsEnabled = true,
                PublishedAt = factory.Clock.GetUtcNow(),
                Version = 1,
            });
            return db.SaveChangesAsync(Ct);
        });

    /// <summary>What a writer that creates a total does first: the row with every counter at 0, or nothing when it exists.</summary>
    private static Task<int> CreateTotalAsync(CommunityDbContext db, Guid videoId) =>
        db.Database.ExecuteSqlAsync($"INSERT INTO video_stats (video_id) VALUES ({videoId}) ON CONFLICT (video_id) DO NOTHING", Ct);

    /// <summary>A transaction that keeps the rule: it locks the videos' totals in ascending <c>video_id</c>, then commits.</summary>
    private async Task LockTotalsInOrderAsync(Guid[] videoIds)
    {
        await using var scope = factory.Services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<CommunityDbContext>();
        await using var transaction = await db.Database.BeginTransactionAsync(Ct);
        await db.Database.SqlQuery<int>(
            $"""
            SELECT 1 AS "Value" FROM video_stats WHERE video_id = ANY({videoIds})
            ORDER BY video_id FOR UPDATE
            """).ToListAsync(Ct);
        await transaction.CommitAsync(Ct);
    }

    /// <summary>Sends <paramref name="count"/> views of the video, each from a viewer of its own, 50 at a time.</summary>
    private static async Task PostViewsAsync(HttpClient client, Guid video, int count)
    {
        foreach (var chunk in Enumerable.Range(0, count).Chunk(50))
        {
            await Task.WhenAll(chunk.Select(async _ =>
            {
                using var response = await client.PostViewAsync(video, key: ViewApi.NewKey());
                await response.AssertAcceptedAsync();
            }));
        }
    }

    /// <summary>Advances the clock by one interval and waits until each host's pass of that tick is over; returns the tick's time.</summary>
    private async Task<DateTimeOffset> TickAsync(params IServiceProvider[] hosts)
    {
        factory.Clock.Advance(ViewsAppFactory.Interval);
        var now = factory.Clock.GetUtcNow();
        await WaitForTickAsync(now, hosts.Length == 0 ? [factory.Services] : hosts);
        return now;
    }

    /// <summary>The loop stamps its heartbeat after every pass, failed or not, with the clock's time.</summary>
    private static Task WaitForTickAsync(DateTimeOffset now, params IServiceProvider[] hosts) =>
        EventuallyAsync(
            () => Task.FromResult(hosts.All(h => h.GetRequiredService<ViewFlushHeartbeat>().LastBeat >= now)),
            "every host's pass of the tick ended");

    /// <summary>Some statement of this test's database waits for a row lock.</summary>
    private Task WaitForALockWaitAsync() =>
        EventuallyAsync(async () => await LockWaitsAsync() > 0, "the flush waits for the like's row");

    /// <summary>How many statements of this test's database wait for a lock now.</summary>
    private Task<int> LockWaitsAsync() =>
        factory.QueryAsync(db => db.Database
            .SqlQuery<int>($"""
                SELECT count(*)::int AS "Value" FROM pg_stat_activity
                WHERE datname = current_database() AND wait_event_type = 'Lock'
                """)
            .SingleAsync(Ct));

    /// <summary>The video's total views; 0 while it has no <c>video_stats</c> row.</summary>
    private async Task<long> ViewsAsync(Guid video) => (await factory.StatsAsync(video))?.Views ?? 0;

    private async Task<bool> BufferHoldsAnythingAsync() =>
        await factory.Redis().KeyExistsAsync("views:pending") || await factory.Redis().KeyExistsAsync("views:flushing");

    private Task<long> DailyViewsAsync(Guid video, DateTimeOffset at)
    {
        var day = DateOnly.FromDateTime(at.UtcDateTime);
        return factory.QueryAsync(db => db.VideoDailyStats.Where(d => d.VideoId == video && d.Day == day).Select(d => d.Views).SingleAsync(Ct));
    }

    private Task<int> FlushRowsAsync() => factory.QueryAsync(db => db.ViewFlushes.CountAsync(Ct));

    private Task<int> StatsRowsAsync() => factory.QueryAsync(db => db.VideoStats.CountAsync(Ct));

    /// <summary>Errors any host of this factory has logged so far; a test compares the count before and after.</summary>
    private int ErrorCount() => factory.Logs.Snapshot().Count(l => l.Level >= LogLevel.Error);

    private static async Task EventuallyAsync(Func<Task<bool>> condition, string what)
    {
        var deadline = DateTime.UtcNow + s_limit;
        while (!await condition())
        {
            Assert.True(DateTime.UtcNow < deadline, $"Not within {s_limit.TotalSeconds} s: {what}.");
            await Task.Delay(TimeSpan.FromMilliseconds(20), Ct);
        }
    }
}
