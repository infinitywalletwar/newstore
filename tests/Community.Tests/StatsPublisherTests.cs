using System.Text.Json;

using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Diagnostics.HealthChecks;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;

using NewStore.Community.Stats;
using NewStore.Contracts.Community;
using NewStore.Messaging;
using NewStore.Messaging.Outbox;

namespace NewStore.Community.Tests;

/// <summary>
/// The stats pass (ADR 0040): once an interval it enqueues a <see cref="VideoStats"/> for each video and a
/// <see cref="ChannelStats"/> for each channel whose <c>changed_at</c> is set, with the next version, and clears the flag. It runs
/// when a test advances the app's clock by <see cref="StatsAppFactory.PublishInterval"/>. The events are read from the outbox, whose
/// payload the relay sends as it is. The class writes reactions, so it runs in their collection.
/// <para>
/// The rule that keeps a pass out of a test's writes: a test writes only when no pass runs and none is due. A test that asserts how
/// many events its writes made, such as <see cref="A_channels_subscribers_are_published"/>, relies on it: a pass still to run when the
/// test writes would publish part of the writes as an event of its own. So the clock moves only in three ways:
/// </para>
/// <list type="bullet">
/// <item><see cref="TickAsync(IServiceProvider[])"/> and <see cref="MoveClockToAsync"/>, which return only when every named host's
/// pass of that move has ended, with no tick left over.</item>
/// <item><see cref="StartTick"/>, for a test that must act while the tick's pass runs: called only when no pass runs, and always
/// followed by <see cref="WaitForTickAsync"/> for that tick before the clock moves again or the test ends.</item>
/// <item><c>Clock.AdjustTime</c> by hand, only for a move that must fire no timer, such as the live check's minute while a pass is
/// held.</item>
/// </list>
/// </summary>
[Collection(ReactionsCollectionDefinition.Name)]
public sealed class StatsPublisherTests(StatsAppFactory factory) : IClassFixture<StatsAppFactory>, IAsyncLifetime
{
    private static readonly TimeSpan s_limit = TimeSpan.FromSeconds(30);

    /// <summary>The properties of <see cref="VideoStats"/>, as the brief lists them.</summary>
    private static readonly string[] s_videoStatsFields =
        ["EventId", "OccurredAt", "VideoId", "Views", "Likes", "Comments", "RatingCount", "RatingSum", "ViewsLast7Days", "Version"];

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    /// <summary>
    /// Publishes what an earlier test left, so a pass in this test sends only this test's changes. First it waits until no pass
    /// runs: an earlier test that failed while its pass was blocked (a hold, a writer's lock) may have left one, and a tick started
    /// beside it would be coalesced into it and let a pass into this test's writes. A pass that never ends fails here, by name.
    /// </summary>
    public async ValueTask InitializeAsync()
    {
        await EventuallyAsync(
            () => Task.FromResult(!factory.Services.GetRequiredService<StatsPublisherHeartbeat>().PassRunning),
            "no pass left running by an earlier test");
        await TickUntilAsync(async () => await factory.QueryAsync(async db =>
            !await db.VideoStats.AnyAsync(s => s.ChangedAt != null, Ct) && !await db.ChannelStats.AnyAsync(s => s.ChangedAt != null, Ct)),
            "every earlier change was published");
    }

    public ValueTask DisposeAsync() => ValueTask.CompletedTask;

    [Fact]
    public async Task A_changed_video_is_published_once_with_the_next_version()
    {
        var video = await NewVideoAsync();
        // A video whose last stats were version 41: five likes since, and not published yet.
        await factory.QueryAsync(db => db.Database.ExecuteSqlAsync(
            $"INSERT INTO video_stats (video_id, likes, changed_at, published_version) VALUES ({video}, 5, {factory.Clock.GetUtcNow()}, 41)",
            Ct));

        await TickUntilPublishedAsync([video]);
        await TickAsync(3);

        var stats = Assert.Single(await VideoEventsAsync(video));
        Assert.Equal(
            new VideoStats
            {
                EventId = stats.EventId,
                OccurredAt = stats.OccurredAt,
                VideoId = video,
                Views = 0,
                Likes = 5,
                Comments = 0,
                RatingCount = 0,
                RatingSum = 0,
                ViewsLast7Days = 0,
                Version = 42,
            },
            stats);
        var row = (await factory.StatsAsync(video))!;
        Assert.Equal((42L, null), (row.PublishedVersion, row.ChangedAt));

        await LikeAsync(video);
        await TickUntilPublishedAsync([video]);

        Assert.Equal([(42L, 5L), (43L, 6L)], (await VideoEventsAsync(video)).Select(e => (e.Version, e.Likes)));
    }

    [Fact]
    public async Task An_unchanged_video_is_not_published()
    {
        var (unchanged, changed) = (await NewVideoAsync(), await NewVideoAsync());
        await LikeAsync(unchanged);
        await TickUntilPublishedAsync([unchanged]);

        await LikeAsync(changed);
        await TickUntilPublishedAsync([changed]);
        await TickAsync(3);

        Assert.Single(await VideoEventsAsync(unchanged));
        Assert.Single(await VideoEventsAsync(changed));
    }

    [Fact]
    public async Task A_hundred_likes_inside_one_interval_make_one_event()
    {
        var video = await NewVideoAsync();
        // The clock stands still while they land, so no pass runs between them.
        foreach (var chunk in Enumerable.Range(0, 100).Chunk(25))
        {
            await Task.WhenAll(chunk.Select(_ => LikeAsync(video)));
        }

        await TickUntilPublishedAsync([video]);
        await TickAsync(3);

        var stats = Assert.Single(await VideoEventsAsync(video));
        Assert.Equal((100L, 1L), (stats.Likes, stats.Version));
    }

    /// <summary>
    /// Likes that come while the pass runs, after it read the counters: the pass publishes what it read, and the likes are
    /// published by the next pass. One is of the video the pass holds, so it waits for the pass's commit; the other is of a video
    /// the pass did not lock, so it commits while the pass still runs. The pass is called as the loop calls it, at the clock's
    /// time, so every like carries the same <c>changed_at</c>. A pass that cleared the flag by comparing times
    /// (<c>changed_at &lt;= </c> the time it read) would clear a flag that came during the pass: the held video's when it reads
    /// without locks, the other video's when it clears without naming the rows it locked. Either way the next pass would miss a
    /// like.
    /// </summary>
    [Fact]
    public async Task A_change_during_the_pass_is_published_by_the_next_pass()
    {
        var (video, other) = (await NewVideoAsync(), await NewVideoAsync());
        await LikeAsync(video);
        using var client = factory.CreateClient();

        Task<StatsPassResult?> pass;
        Task<HttpResponseMessage> like;
        using (var hold = factory.Hooks.Hold(sql => sql.Contains("UPDATE video_stats SET changed_at = NULL", StringComparison.Ordinal)))
        {
            pass = PassAsync();
            await hold.Reached.WaitAsync(s_limit, Ct);
            like = client.PutReactionAsync(Viewer.New(), video, "like");
            await EventuallyAsync(async () => like.IsCompleted || await LockWaitsAsync() > 0, "the like has written or waits for the pass");
            await LikeAsync(other);
        }

        Assert.Equal(new StatsPassResult(1, 0), await pass.WaitAsync(s_limit, Ct));
        using (var response = await like.WaitAsync(s_limit, Ct))
        {
            Assert.Equal(HttpStatusCode.NoContent, response.StatusCode);
        }

        Assert.Equal(1, Assert.Single(await VideoEventsAsync(video)).Likes);
        Assert.Empty(await VideoEventsAsync(other));
        Assert.NotNull((await factory.StatsAsync(video))!.ChangedAt);
        Assert.NotNull((await factory.StatsAsync(other))!.ChangedAt);

        Assert.Equal(new StatsPassResult(2, 0), await PassAsync());
        Assert.Equal([1L, 2L], (await VideoEventsAsync(video)).Select(e => e.Likes));
        Assert.Equal(1, Assert.Single(await VideoEventsAsync(other)).Likes);
    }

    [Fact]
    public async Task Views_of_the_last_seven_days_are_summed()
    {
        var video = await NewVideoAsync();
        var now = factory.Clock.GetUtcNow();
        var today = DateOnly.FromDateTime(now.UtcDateTime);
        await factory.QueryAsync(db => db.Database.ExecuteSqlAsync(
            $"""
            INSERT INTO video_stats (video_id, views, changed_at) VALUES ({video}, 111, {now});
            INSERT INTO video_daily_stats (video_id, day, views)
            VALUES ({video}, {today}, 1), ({video}, {today.AddDays(-6)}, 10), ({video}, {today.AddDays(-7)}, 100);
            """,
            Ct));

        await TickUntilPublishedAsync([video]);

        var stats = Assert.Single(await VideoEventsAsync(video));
        Assert.Equal((111L, 11L), (stats.Views, stats.ViewsLast7Days));
    }

    /// <summary>
    /// Copies' clocks differ a little. Just after midnight a copy that is ahead has moved the stored day and republished the videos
    /// that left the window; a pass on a copy still on the day before must then publish the stored day's window. Otherwise its
    /// number counts the day that left, and no later pass corrects it; and the new day's views, which a flush on the copy ahead
    /// wrote, count too. The test sets the stored day a day ahead, as the copy ahead would have left it, and runs the pass at its
    /// clock, a day behind; then it moves the clock to the stored day, so the next tests run on one day again.
    /// </summary>
    [Fact]
    public async Task A_copy_whose_clock_is_behind_the_stored_day_publishes_that_days_window()
    {
        var video = await NewVideoAsync();
        var now = factory.Clock.GetUtcNow();
        var today = DateOnly.FromDateTime(now.UtcDateTime);
        try
        {
            await factory.QueryAsync(db => db.Database.ExecuteSqlAsync(
                $"""
                INSERT INTO video_stats (video_id, views, changed_at) VALUES ({video}, 16, {now});
                INSERT INTO video_daily_stats (video_id, day, views)
                VALUES ({video}, {today.AddDays(-6)}, 10), ({video}, {today}, 1), ({video}, {today.AddDays(1)}, 5);
                UPDATE stats_windows SET day = {today.AddDays(1)};
                """,
                Ct));

            Assert.Equal(new StatsPassResult(1, 0), await PassAsync());

            var stats = Assert.Single(await VideoEventsAsync(video));
            Assert.Equal((16L, 6L), (stats.Views, stats.ViewsLast7Days));
        }
        finally
        {
            await MoveClockToAsync(JustAfterMidnight(today));
        }
    }

    /// <summary>
    /// A day row after the stored day counts. A flush writes the next day's views before any pass has moved the day: on a copy
    /// whose clock is ahead, or on this copy just after midnight while its pass, which read the time a moment earlier, waits for
    /// that flush's lock on a total. The stored day stays today; the row is tomorrow's.
    /// </summary>
    [Fact]
    public async Task A_day_row_after_the_stored_day_is_counted()
    {
        var video = await NewVideoAsync();
        var now = factory.Clock.GetUtcNow();
        var today = DateOnly.FromDateTime(now.UtcDateTime);
        await InsertViewsAsync(video, now, (today, 1), (today.AddDays(1), 5));

        Assert.Equal(new StatsPassResult(1, 0), await PassAsync());

        Assert.Equal(6, Assert.Single(await VideoEventsAsync(video)).ViewsLast7Days);
    }

    /// <summary>
    /// Nothing changes a video's counters at midnight, but its last seven days move: the day six days back leaves them. The pass
    /// publishes again every video with views on the day that left, and no other.
    /// </summary>
    [Fact]
    public async Task At_midnight_a_video_whose_old_views_left_the_window_is_published_again()
    {
        var (leaving, staying) = (await NewVideoAsync(), await NewVideoAsync());
        var now = factory.Clock.GetUtcNow();
        var today = DateOnly.FromDateTime(now.UtcDateTime);
        await factory.QueryAsync(db => db.Database.ExecuteSqlAsync(
            $"""
            INSERT INTO video_stats (video_id, views, changed_at) VALUES ({leaving}, 11, {now}), ({staying}, 20, {now});
            INSERT INTO video_daily_stats (video_id, day, views)
            VALUES ({leaving}, {today.AddDays(-6)}, 10), ({leaving}, {today}, 1), ({staying}, {today.AddDays(-5)}, 20);
            """,
            Ct));
        await TickUntilPublishedAsync([leaving, staying]);

        await MoveClockToAsync(JustAfterMidnight(today));
        await TickAsync(3);

        Assert.Equal([(1L, 11L), (2L, 1L)], (await VideoEventsAsync(leaving)).Select(e => (e.Version, e.ViewsLast7Days)));
        Assert.Equal(20, Assert.Single(await VideoEventsAsync(staying)).ViewsLast7Days);
    }

    /// <summary>
    /// The day moves once across copies and restarts: only <c>stats_windows</c> remembers it, so three first passes of the new
    /// day, as three copies or one copy and its restarts make them, publish the leaving video once. Each is called at a time just
    /// after midnight, as a copy whose clock shows it would run it; then the clock moves there too.
    /// </summary>
    [Fact]
    public async Task The_day_moves_once_across_copies_and_restarts()
    {
        var leaving = await NewVideoAsync();
        var now = factory.Clock.GetUtcNow();
        var today = DateOnly.FromDateTime(now.UtcDateTime);
        await InsertViewsAsync(leaving, now, (today.AddDays(-6), 10), (today, 1));
        await TickUntilPublishedAsync([leaving]);

        try
        {
            for (var copy = 0; copy < 3; copy++)
            {
                await PassAsync(JustAfterMidnight(today));
            }

            Assert.Equal([(1L, 11L), (2L, 1L)], (await VideoEventsAsync(leaving)).Select(e => (e.Version, e.ViewsLast7Days)));
        }
        finally
        {
            await MoveClockToAsync(JustAfterMidnight(today));
        }
    }

    /// <summary>
    /// After three days without a pass (every copy down), the first pass publishes the videos with views on each of the three days
    /// that left the window, and not one whose views are still in it.
    /// </summary>
    [Fact]
    public async Task After_days_without_a_pass_every_day_that_left_the_window_is_published()
    {
        Guid[] videos = [await NewVideoAsync(), await NewVideoAsync(), await NewVideoAsync(), await NewVideoAsync()];
        var now = factory.Clock.GetUtcNow();
        var today = DateOnly.FromDateTime(now.UtcDateTime);
        // Views six, five, four and three days back; three days later only the last is still in the window.
        for (var i = 0; i < videos.Length; i++)
        {
            await InsertViewsAsync(videos[i], now, (today.AddDays(i - 6), 10));
        }

        await TickUntilPublishedAsync(videos);

        var later = now + TimeSpan.FromDays(3);
        try
        {
            await PassAsync(later);

            foreach (var left in videos[..3])
            {
                Assert.Equal([(1L, 10L), (2L, 0L)], (await VideoEventsAsync(left)).Select(e => (e.Version, e.ViewsLast7Days)));
            }

            Assert.Equal(10, Assert.Single(await VideoEventsAsync(videos[3])).ViewsLast7Days);
        }
        finally
        {
            await MoveClockToAsync(later);
        }
    }

    [Fact]
    public async Task Two_hosts_publish_each_change_once()
    {
        await using var second = factory.StartSecondHost();
        // A second host of its own that runs on the fixture's clock: one advance wakes both copies' passes.
        Assert.NotSame(factory.Services, second.Services);
        Assert.Same(factory.Clock, second.Services.GetRequiredService<TimeProvider>());
        var problemsBefore = PublisherProblems();
        Guid[] videos = [await NewVideoAsync(), await NewVideoAsync(), await NewVideoAsync()];
        var channel = await factory.ChannelAsync();
        using var client = factory.CreateClient();

        for (var run = 1; run <= 10; run++)
        {
            foreach (var video in videos)
            {
                await LikeAsync(video);
            }

            using (var response = await client.PutSubscriptionAsync(Viewer.New(), channel))
            {
                Assert.Equal(HttpStatusCode.NoContent, response.StatusCode);
            }

            await TickUntilPublishedAsync(videos, [channel], factory.Services, second.Services);

            // One event per change and run: versions 1 to run, each with the count of its run.
            var expected = Enumerable.Range(1, run).Select(n => ((long)n, (long)n)).ToList();
            foreach (var video in videos)
            {
                Assert.Equal(expected, (await VideoEventsAsync(video)).Select(e => (e.Version, e.Likes)));
            }

            Assert.Equal(expected, (await ChannelEventsAsync(channel)).Select(e => (e.Version, e.Subscribers)));
        }

        Assert.Equal(problemsBefore, PublisherProblems());
    }

    [Fact]
    public async Task A_channels_subscribers_are_published()
    {
        var channel = await factory.ChannelAsync();
        var (first, second) = (Viewer.New(), Viewer.New());
        using var client = factory.CreateClient();
        foreach (var call in new[]
        {
            client.PutSubscriptionAsync(first, channel), client.PutSubscriptionAsync(second, channel),
        })
        {
            using var response = await call;
            Assert.Equal(HttpStatusCode.NoContent, response.StatusCode);
        }

        using (var response = await client.DeleteSubscriptionAsync(first, channel))
        {
            Assert.Equal(HttpStatusCode.NoContent, response.StatusCode);
        }

        await TickUntilPublishedAsync([], [channel]);

        var stats = Assert.Single(await ChannelEventsAsync(channel));
        Assert.Equal((channel, 1L, 1L), (stats.ChannelId, stats.Subscribers, stats.Version));
    }

    [Fact]
    public async Task The_event_has_no_dislikes()
    {
        var video = await NewVideoAsync();
        using var client = factory.CreateClient();
        using (var response = await client.PutReactionAsync(Viewer.New(), video, "dislike"))
        {
            Assert.Equal(HttpStatusCode.NoContent, response.StatusCode);
        }

        await LikeAsync(video);
        await TickUntilPublishedAsync([video]);

        Assert.Equal(1, (await factory.StatsAsync(video))!.Dislikes);
        using var json = JsonDocument.Parse(Assert.Single(await PayloadsAsync<VideoStats>(video)));
        // A set: the outbox keeps the payload as jsonb, which "does not preserve the order of object keys"
        // (https://www.postgresql.org/docs/18/datatype-json.html), and the relay sends it as stored.
        var names = json.RootElement.EnumerateObject().Select(p => p.Name).Order(StringComparer.Ordinal).ToList();
        Assert.DoesNotContain(names, name => name.Contains("dislike", StringComparison.OrdinalIgnoreCase));
        Assert.Equal(s_videoStatsFields.Order(StringComparer.Ordinal), names);
        Assert.Equal(1, json.RootElement.GetProperty("Likes").GetInt64());
    }

    /// <summary>
    /// The lock rule of ADR 0041: the pass locks the totals it publishes in ascending <c>video_id</c>. Two changed videos,
    /// <c>low</c> &lt; <c>high</c>, <c>high</c>'s total stored first, so a plan that visits <c>video_stats</c> in the order its rows
    /// are stored meets <c>high</c> first. A writer that keeps the rule holds <c>low</c>; the pass then waits for it, holding no
    /// total. The writer takes <c>high</c> and commits. A pass that locked in the order it met the rows would hold <c>high</c>
    /// while it waits for <c>low</c>, and the writer would wait for <c>high</c>: PostgreSQL would abort one of the two, the writer
    /// with an exception or the pass with a retry it logs.
    /// </summary>
    [Fact]
    public async Task A_pass_beside_a_writer_that_locks_in_ascending_order_does_not_deadlock()
    {
        var (low, high) = await OrderedVideosAsync();
        await LikeAsync(high);
        await LikeAsync(low);
        var problemsBefore = PublisherProblems();

        DateTimeOffset tick;
        await using (var scope = factory.Services.CreateAsyncScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<CommunityDbContext>();
            await using var transaction = await db.Database.BeginTransactionAsync(Ct);
            await LockTotalAsync(db, low);
            tick = StartTick();
            await EventuallyAsync(async () => await LockWaitsAsync() > 0, "the pass waits for the writer's row");
            await LockTotalAsync(db, high).WaitAsync(s_limit, Ct);
            await transaction.CommitAsync(Ct);
        }

        await WaitForTickAsync(tick, factory.Services);
        Assert.True(await PublishedAsync([low, high], []));
        Assert.Single(await VideoEventsAsync(low));
        Assert.Single(await VideoEventsAsync(high));
        Assert.Equal(problemsBefore, PublisherProblems());
    }

    /// <summary>
    /// A writer that breaks the rule can still meet the pass: it holds <c>high</c>, the pass holds <c>low</c> and waits for
    /// <c>high</c>, and the writer asks for <c>low</c>. PostgreSQL checks for a deadlock in a session that has waited
    /// <c>deadlock_timeout</c>; the writer's is raised to a minute, so the pass's check, at the server's default, finds the cycle
    /// and the pass is the one aborted with 40P01. The loop runs the pass again in the same tick: the clock does not move.
    /// <para>
    /// The assumption: the writer's request for <c>low</c> arrives within that 1 s of the pass starting to wait, before the pass's
    /// check. A request that came later would meet a pass whose check had found no cycle, and, as the documentation describes the
    /// check ("the amount of time to wait on a lock before checking"), only the writer's own check a minute later would find it:
    /// the test would fail at its 30 s limit. The test sends the request as soon as it sees the pass wait, polling every 20 ms; on
    /// a Mac too loaded for that, this test fails first.
    /// </para>
    /// </summary>
    [Fact]
    public async Task A_pass_that_loses_a_deadlock_is_tried_again()
    {
        var (low, high) = await OrderedVideosAsync();
        await LikeAsync(low);
        await LikeAsync(high);
        var (warningsBefore, errorsBefore) = (PublisherLogs(LogLevel.Warning), PublisherLogs(LogLevel.Error));

        DateTimeOffset tick;
        await using (var scope = factory.Services.CreateAsyncScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<CommunityDbContext>();
            await using var transaction = await db.Database.BeginTransactionAsync(Ct);
            await db.Database.ExecuteSqlRawAsync("SET LOCAL deadlock_timeout = '60s'", Ct);
            await LockTotalAsync(db, high);
            tick = StartTick();
            await EventuallyAsync(async () => await LockWaitsAsync() > 0, "the pass holds low and waits for high");
            await LockTotalAsync(db, low).WaitAsync(s_limit, Ct);
            await transaction.CommitAsync(Ct);
        }

        // The pass of that tick, retried, has ended; the clock has not moved since.
        await WaitForTickAsync(tick, factory.Services);
        Assert.True(await PublishedAsync([low, high], []));
        Assert.Single(await VideoEventsAsync(low));
        Assert.Single(await VideoEventsAsync(high));
        Assert.Equal((warningsBefore + 1, errorsBefore), (PublisherLogs(LogLevel.Warning), PublisherLogs(LogLevel.Error)));
    }

    /// <summary>
    /// The live check <c>stats-publisher</c> fails for a loop that has stopped, and not for a pass that waits for the database. A
    /// second host's loop is stopped, as a loop that died would be; the first host's pass is held at its lock statement. Then the
    /// clock moves a minute, far past the limit of 3 intervals and 5 s.
    /// </summary>
    [Fact]
    public async Task The_live_check_fails_for_a_stopped_loop_and_not_for_a_slow_pass()
    {
        await using var second = factory.StartSecondHost();
        await second.Services.GetServices<IHostedService>().OfType<StatsPublisher>().Single().StopAsync(Ct);

        DateTimeOffset tick;
        using (var hold = factory.Hooks.Hold(sql => sql.Contains("SELECT video_id AS \"Value\" FROM video_stats", StringComparison.Ordinal)))
        {
            tick = StartTick();
            await hold.Reached.WaitAsync(s_limit, Ct);
            factory.Clock.AdjustTime(factory.Clock.GetUtcNow() + TimeSpan.FromMinutes(1));

            Assert.Equal(HealthStatus.Healthy, await LiveCheckAsync(factory.Services));
            Assert.Equal(HealthStatus.Unhealthy, await LiveCheckAsync(second.Services));
        }

        // The held pass ends and its loop beats at the clock's time, a minute after the tick, so the check is Healthy at once; a beat
        // that kept the pass's start would be a minute old. AdjustTime fired nothing, so no tick is left over.
        await WaitForTickAsync(tick, factory.Services);
        Assert.Equal(HealthStatus.Healthy, await LiveCheckAsync(factory.Services));
    }

    /// <summary>The live check <c>stats-publisher</c> of one host, run alone.</summary>
    private static async Task<HealthStatus> LiveCheckAsync(IServiceProvider services)
    {
        var report = await services.GetRequiredService<HealthCheckService>().CheckHealthAsync(r => r.Name == "stats-publisher", Ct);
        return Assert.Single(report.Entries).Value.Status;
    }

    /// <summary>A public video in Community's copy, of a channel of its own.</summary>
    private async Task<Guid> NewVideoAsync() => await factory.VideoAsync(await factory.ChannelAsync(), factory.Clock.GetUtcNow());

    /// <summary>Two new videos, the lower first in PostgreSQL's uuid order, which compares byte by byte as their lower-case text does.</summary>
    private async Task<(Guid Low, Guid High)> OrderedVideosAsync()
    {
        var (a, b) = (await NewVideoAsync(), await NewVideoAsync());
        return string.CompareOrdinal(a.ToString(), b.ToString()) < 0 ? (a, b) : (b, a);
    }

    /// <summary>A like by a user of its own, through the API; the answer must be 204.</summary>
    private async Task LikeAsync(Guid video)
    {
        using var client = factory.CreateClient();
        using var response = await client.PutReactionAsync(Viewer.New(), video, "like");
        Assert.Equal(HttpStatusCode.NoContent, response.StatusCode);
    }

    /// <summary>
    /// One pass, called as the loop calls it, at the clock's time or at <paramref name="at"/>, as a copy whose clock shows that
    /// time would run it; again while another pass holds the lock.
    /// </summary>
    private async Task<StatsPassResult?> PassAsync(DateTimeOffset? at = null)
    {
        var deadline = DateTime.UtcNow + s_limit;
        while (true)
        {
            await using var scope = factory.Services.CreateAsyncScope();
            var result = await StatsPublisher.PublishAsync(
                scope.ServiceProvider.GetRequiredService<CommunityDbContext>(),
                scope.ServiceProvider.GetRequiredService<IOutbox>(),
                at ?? factory.Clock.GetUtcNow(),
                Ct);
            if (result is not null || DateTime.UtcNow > deadline)
            {
                return result;
            }

            await Task.Delay(TimeSpan.FromMilliseconds(50), Ct);
        }
    }

    /// <summary>
    /// A video's total views and its views on the given days, written as the flush writes them, and the total marked for
    /// publishing at <paramref name="at"/>.
    /// </summary>
    private Task<int> InsertViewsAsync(Guid video, DateTimeOffset at, params (DateOnly Day, long Views)[] days)
    {
        var (dates, views) = (days.Select(d => d.Day).ToArray(), days.Select(d => d.Views).ToArray());
        return factory.QueryAsync(db => db.Database.ExecuteSqlAsync(
            $"""
            INSERT INTO video_stats (video_id, views, changed_at) VALUES ({video}, {views.Sum()}, {at});
            INSERT INTO video_daily_stats (video_id, day, views) SELECT {video}, d.day, d.views FROM unnest({dates}, {views}) AS d (day, views);
            """,
            Ct));
    }

    /// <summary>One second past the midnight (UTC) that ends <paramref name="day"/>.</summary>
    private static DateTimeOffset JustAfterMidnight(DateOnly day) =>
        new DateTimeOffset(day.AddDays(1).ToDateTime(TimeOnly.MinValue), TimeSpan.Zero) + TimeSpan.FromSeconds(1);

    /// <summary>Locks a video's total, as a writer of counters does.</summary>
    private static Task<List<int>> LockTotalAsync(CommunityDbContext db, Guid video) =>
        db.Database.SqlQuery<int>($"""SELECT 1 AS "Value" FROM video_stats WHERE video_id = {video} FOR UPDATE""").ToListAsync(Ct);

    /// <summary>
    /// Moves the clock one interval and returns the new time, without waiting. One interval fires each host's timer once:
    /// <c>FakeTimeProvider.Advance</c> fires a periodic timer once for every period it passes: after each callback it moves the
    /// timer's wake time on by one period and looks again (version 10.11.1, which the project pins:
    /// https://github.com/dotnet/extensions/blob/4ce23635cd1397ca82f7bc4e1acaa5eb4a79fb53/src/Libraries/Microsoft.Extensions.TimeProvider.Testing/FakeTimeProvider.cs#L300-L303),
    /// and a tick that comes while the loop runs a pass is kept for later, as <c>PeriodicTimer</c> "behaves like an auto-reset event,
    /// in that multiple ticks are coalesced into a single tick if they occur between calls to WaitForNextTickAsync"
    /// (https://learn.microsoft.com/dotnet/api/system.threading.periodictimer.waitfornexttickasync). So only call it when no pass
    /// runs, and wait with <see cref="WaitForTickAsync"/> before the clock moves again. The host is started first, so that its timer
    /// exists and the advance reaches it.
    /// </summary>
    private DateTimeOffset StartTick()
    {
        _ = factory.Services;
        factory.Clock.Advance(StatsAppFactory.PublishInterval);
        return factory.Clock.GetUtcNow();
    }

    /// <summary>
    /// Returns once every host's pass of the tick at <paramref name="at"/> has ended: the loop beats after every tick with the
    /// clock's time, and the clock stands at <paramref name="at"/>, so a beat at or after it with no pass running is that pass's.
    /// </summary>
    private static Task WaitForTickAsync(DateTimeOffset at, params IServiceProvider[] hosts) =>
        EventuallyAsync(
            () => Task.FromResult(hosts.All(host =>
                host.GetRequiredService<StatsPublisherHeartbeat>() is var heartbeat && !heartbeat.PassRunning && heartbeat.LastBeat >= at)),
            "every host's pass of the tick ended");

    /// <summary>One tick: the clock moves one interval, and every host's pass of it has ended. The fixture's host when none is named.</summary>
    private async Task TickAsync(params IServiceProvider[] hosts) =>
        await WaitForTickAsync(StartTick(), hosts.Length == 0 ? [factory.Services] : hosts);

    private async Task TickAsync(int times)
    {
        for (var tick = 0; tick < times; tick++)
        {
            await TickAsync();
        }
    }

    /// <summary>
    /// Moves the clock to <paramref name="at"/> with one pass there. <c>AdjustTime</c> adds the move to every timer's wake time and
    /// fires none (version 10.11.1:
    /// https://github.com/dotnet/extensions/blob/4ce23635cd1397ca82f7bc4e1acaa5eb4a79fb53/src/Libraries/Microsoft.Extensions.TimeProvider.Testing/FakeTimeProvider.cs#L152-L156;
    /// Learn's "has no impact on outstanding timers" says less), so the long move leaves no tick behind and the next interval's
    /// advance fires each timer once. Then one tick.
    /// </summary>
    private async Task MoveClockToAsync(DateTimeOffset at)
    {
        _ = factory.Services;
        factory.Clock.AdjustTime(at - StatsAppFactory.PublishInterval);
        await TickAsync();
    }

    private Task TickUntilPublishedAsync(Guid[] videos, Guid[]? channels = null, params IServiceProvider[] hosts) =>
        TickUntilAsync(() => PublishedAsync(videos, channels ?? []), "the pass published the changes", hosts);

    /// <summary>
    /// Ticks, then looks, and again until <paramref name="done"/> holds. Each tick's pass has ended when it looks, so when this
    /// returns no pass runs and none is due: the test's next writes are the next pass's.
    /// </summary>
    private async Task TickUntilAsync(Func<Task<bool>> done, string what, params IServiceProvider[] hosts)
    {
        var deadline = DateTime.UtcNow + s_limit;
        while (true)
        {
            await TickAsync(hosts);
            if (await done())
            {
                return;
            }

            Assert.True(DateTime.UtcNow < deadline, $"Not within {s_limit.TotalSeconds} s: {what}.");
        }
    }

    /// <summary>Every row of these videos and channels has a counter row and no <c>changed_at</c>.</summary>
    private Task<bool> PublishedAsync(Guid[] videos, Guid[] channels) =>
        factory.QueryAsync(async db =>
            await db.VideoStats.CountAsync(s => videos.Contains(s.VideoId) && s.ChangedAt == null, Ct) == videos.Length
            && await db.ChannelStats.CountAsync(s => channels.Contains(s.ChannelId) && s.ChangedAt == null, Ct) == channels.Length);

    private async Task<List<VideoStats>> VideoEventsAsync(Guid video) =>
        [.. (await PayloadsAsync<VideoStats>(video)).Select(p => JsonSerializer.Deserialize<VideoStats>(p)!).OrderBy(e => e.Version)];

    private async Task<List<ChannelStats>> ChannelEventsAsync(Guid channel) =>
        [.. (await PayloadsAsync<ChannelStats>(channel)).Select(p => JsonSerializer.Deserialize<ChannelStats>(p)!).OrderBy(e => e.Version)];

    /// <summary>The payloads of the outbox rows of one type and key on Community's topic.</summary>
    private Task<List<string>> PayloadsAsync<TEvent>(Guid key)
        where TEvent : IIntegrationEvent =>
        factory.QueryAsync(db => db.Set<OutboxMessage>()
            .Where(m => m.Topic == CommunityEvents.Topic && m.Key == key.ToString() && m.Type == typeof(TEvent).FullName)
            .Select(m => m.Payload)
            .ToListAsync(Ct));

    /// <summary>How many statements of this test's database wait for a lock now.</summary>
    private Task<int> LockWaitsAsync() =>
        factory.QueryAsync(db => db.Database
            .SqlQuery<int>($"""
                SELECT count(*)::int AS "Value" FROM pg_stat_activity
                WHERE datname = current_database() AND wait_event_type = 'Lock'
                """)
            .SingleAsync(Ct));

    /// <summary>The publisher's log records so far at exactly <paramref name="level"/>, from every host of the factory.</summary>
    private int PublisherLogs(LogLevel level) =>
        factory.Logs.Snapshot().Count(l => l.Category == typeof(StatsPublisher).FullName && l.Level == level);

    /// <summary>The publisher's warnings and errors so far: a retry is a warning, a failed pass an error.</summary>
    private int PublisherProblems() =>
        factory.Logs.Snapshot().Count(l => l.Category == typeof(StatsPublisher).FullName && l.Level >= LogLevel.Warning);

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
