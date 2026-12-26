using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

using NewStore.Community.Reactions;

namespace NewStore.Community.Tests;

/// <summary>
/// The reaction's row and its counters commit together or not at all. A like's last statement writes the day's counter, so a
/// trigger on <c>video_daily_stats</c> makes that statement fail, or wait until the test cancels it, after the row and the total
/// were written. Without the transaction both would stay. A class of its own, so the trigger is in a database of its own.
/// </summary>
[Collection(ReactionsCollectionDefinition.Name)]
public sealed class ReactionAtomicityTests(CommunityAppFactory factory) : IClassFixture<CommunityAppFactory>
{
    private const string FailingTrigger =
        """
        CREATE FUNCTION test_daily_stats() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN RAISE EXCEPTION 'the day''s counter fails (a test trigger)'; END $$;
        CREATE TRIGGER test_daily_stats BEFORE INSERT OR UPDATE ON video_daily_stats FOR EACH ROW EXECUTE FUNCTION test_daily_stats();
        """;

    private const string SleepingTrigger =
        """
        CREATE FUNCTION test_daily_stats() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN PERFORM pg_sleep(30); RETURN NEW; END $$;
        CREATE TRIGGER test_daily_stats BEFORE INSERT OR UPDATE ON video_daily_stats FOR EACH ROW EXECUTE FUNCTION test_daily_stats();
        """;

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public async Task A_like_whose_last_write_fails_leaves_nothing()
    {
        var video = await factory.VideoAsync();
        var viewer = Viewer.New();
        using var client = factory.CreateClient();

        await using (await TriggerAsync(FailingTrigger))
        {
            using var failed = await client.PutReactionAsync(viewer, video, "like");
            Assert.Equal(HttpStatusCode.InternalServerError, failed.StatusCode);
        }

        Assert.Empty(await factory.ReactionsAsync(video));
        Assert.Null(await factory.StatsAsync(video));

        // The same like without the trigger counts: the failure was the trigger's.
        using var counted = await client.PutReactionAsync(viewer, video, "like");
        Assert.Equal(HttpStatusCode.NoContent, counted.StatusCode);
        Assert.Equal((1L, 0L), await factory.StatsAsync(video) is { } stats ? (stats.Likes, stats.Dislikes) : (0, 0));
    }

    [Fact]
    public async Task A_like_cancelled_before_its_last_write_leaves_nothing()
    {
        var video = await factory.VideoAsync();
        var viewer = Viewer.New();

        await using (await TriggerAsync(SleepingTrigger))
        {
            // The endpoint passes the request's token (RequestAborted) to the writer; the test calls the writer with a token of its
            // own, so it knows when the writer has finished, rollback included.
            using var cancel = CancellationTokenSource.CreateLinkedTokenSource(Ct);
            await using var scope = factory.Services.CreateAsyncScope();
            var write = scope.ServiceProvider.GetRequiredService<ReactionWriter>().WriteAsync(viewer.Id, video, Reaction.Like, cancel.Token);
            await WaitUntilSleepingAsync(write);

            await cancel.CancelAsync();

            await Assert.ThrowsAnyAsync<OperationCanceledException>(() => write);
        }

        Assert.Empty(await factory.ReactionsAsync(video));
        Assert.Null(await factory.StatsAsync(video));
    }

    /// <summary>Creates the trigger; disposing the result drops it.</summary>
    private async Task<IAsyncDisposable> TriggerAsync(string sql)
    {
        await factory.QueryAsync(db => db.Database.ExecuteSqlRawAsync(sql, Ct));
        return new DropTrigger(factory);
    }

    /// <summary>Returns once a session of the app's database sleeps in the trigger; fails if the write finishes first.</summary>
    private async Task WaitUntilSleepingAsync(Task write)
    {
        var deadline = DateTime.UtcNow.AddSeconds(30);
        while (await factory.QueryAsync(db => db.Database.SqlQuery<int>(
            $"""
            SELECT count(*)::int AS "Value" FROM pg_stat_activity
            WHERE datname = current_database() AND wait_event = 'PgSleep'
            """).SingleAsync(Ct)) == 0)
        {
            Assert.False(write.IsCompleted, "The write finished before it reached the day's counter.");
            Assert.True(DateTime.UtcNow < deadline, "The write did not reach the day's counter within 30 seconds.");
            await Task.Delay(TimeSpan.FromMilliseconds(20), Ct);
        }
    }

    private sealed class DropTrigger(CommunityAppFactory factory) : IAsyncDisposable
    {
        public async ValueTask DisposeAsync() =>
            await factory.QueryAsync(db => db.Database.ExecuteSqlRawAsync(
                "DROP TRIGGER test_daily_stats ON video_daily_stats; DROP FUNCTION test_daily_stats();", Ct));
    }
}
