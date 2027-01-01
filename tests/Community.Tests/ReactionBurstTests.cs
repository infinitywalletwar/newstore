using System.Diagnostics;

using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;

using NewStore.Community.Views;

using Npgsql;

namespace NewStore.Community.Tests;

/// <summary>
/// The design's first unproven assumption: one hot <c>video_stats</c> row takes 1,000 like transactions in a burst without a
/// timeout. Every request goes through the test server and Community's own pool, as a burst behind the gateway would.
/// </summary>
[Collection(ReactionsCollectionDefinition.Name)]
public sealed class ReactionBurstTests(CommunityAppFactory factory) : IClassFixture<CommunityAppFactory>
{
    private const int Users = 1_000;

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public async Task A_thousand_users_like_one_video_at_once()
    {
        var video = await factory.VideoAsync();
        // Each user has a sub of their own and a token signed for it, made before the clock starts.
        var signing = Stopwatch.StartNew();
        var viewers = Enumerable.Range(0, Users).Select(_ => Viewer.New()).ToArray();
        Report($"{Users} tokens signed in {signing.ElapsedMilliseconds} ms");
        var pool = new NpgsqlConnectionStringBuilder(factory.Services.GetRequiredService<NpgsqlDataSource>().ConnectionString);
        // Npgsql's own error for a request that finds no free connection in time names both: "either raise 'Max Pool Size' (...)
        // or 'Timeout' (...)".
        Report($"the app's pool: at most {pool.MaxPoolSize} connections, Timeout {pool.Timeout} s");
        using var client = factory.CreateClient();
        var firstDay = DateOnly.FromDateTime(DateTime.UtcNow);
        // The app's start logs errors of its own (the migration's first look for its history table, the topics check before the
        // topics exist), so only the records written from here on are judged, and of those all but the view flush's (BurstLogs).
        var logsBefore = factory.Logs.Snapshot().Count;

        var first = await BurstAsync(client, viewers, video, "first");

        Assert.All(first, status => Assert.Equal(HttpStatusCode.NoContent, status));
        Assert.Equal(Users, (await factory.StatsAsync(video))?.Likes);
        Assert.Equal(Users, (await factory.ReactionsAsync(video)).Count);
        // Today's row. A run that crosses midnight UTC splits the likes over the burst's two days, so the test adds those.
        var lastDay = DateOnly.FromDateTime(DateTime.UtcNow);
        var daily = await factory.DailyStatsAsync(video);
        Assert.All(daily, d => Assert.InRange(d.Day, firstDay, lastDay));
        Assert.Equal(Users, daily.Sum(d => d.Likes));
        Assert.DoesNotContain(BurstLogs(logsBefore), log => log.Level >= LogLevel.Error);

        var again = await BurstAsync(client, viewers, video, "again");

        Assert.All(again, status => Assert.Equal(HttpStatusCode.NoContent, status));
        Assert.Equal(Users, (await factory.StatsAsync(video))?.Likes);
        Assert.Equal(Users, (await factory.DailyStatsAsync(video)).Sum(d => d.Likes));
        Assert.DoesNotContain(BurstLogs(logsBefore), log => log.Level >= LogLevel.Error);
    }

    /// <summary>
    /// The records written since <paramref name="from"/>, without the view flush's. The flush is a loop on a timer of its own
    /// beside the burst. This test records no view, so a pass only asks Redis for a batch, and on a CPU the burst starves that call
    /// can outlast the app's 1 s Redis timeout: the pass logs <c>PassFailed</c> at Error and runs again on the next tick (CI run
    /// 53011881811). That line is the loop's, not the burst's. Every other category is judged: the endpoints, the exception handler
    /// that logs a failed like, EF Core's and Npgsql's commands and connections whoever runs them, and the other loops.
    /// </summary>
    private IEnumerable<CapturedLog> BurstLogs(int from) =>
        factory.Logs.Snapshot().Skip(from).Where(log => log.Category != typeof(ViewFlusher).FullName);

    /// <summary>
    /// Starts one like per viewer at once and waits for all of them. Prints the wall time, the slowest answer, and what a sampler
    /// saw in <c>pg_stat_activity</c> meanwhile: the most of the app's sessions running a statement at once, and the most of them
    /// waiting for a lock.
    /// </summary>
    private async Task<HttpStatusCode[]> BurstAsync(HttpClient client, Viewer[] viewers, Guid video, string name)
    {
        using var stop = CancellationTokenSource.CreateLinkedTokenSource(Ct);
        var sampler = SampleSessionsAsync(stop.Token);
        var wall = Stopwatch.StartNew();

        var answers = await Task.WhenAll(viewers.Select(async viewer =>
        {
            var timer = Stopwatch.StartNew();
            using var response = await client.PutReactionAsync(viewer, video, "like");
            return (response.StatusCode, timer.Elapsed);
        }));

        wall.Stop();
        await stop.CancelAsync();
        var (active, waitingOnLock) = await sampler;
        Report($"{name}: {Users} likes in {wall.ElapsedMilliseconds} ms, slowest answer {answers.Max(a => a.Elapsed).TotalMilliseconds:F0} ms; "
            + $"at most {active} sessions active and {waitingOnLock} waiting for a lock at once");
        return [.. answers.Select(a => a.StatusCode)];
    }

    /// <summary>Samples the app's database every 10 ms on a connection of its own, outside the app's pool, until stopped.</summary>
    private async Task<(int Active, int WaitingOnLock)> SampleSessionsAsync(CancellationToken stop)
    {
        await using var connection = new NpgsqlConnection(factory.Settings["ConnectionStrings:Community"]);
        await connection.OpenAsync(Ct);
        await using var command = new NpgsqlCommand(
            """
            SELECT count(*) FILTER (WHERE state = 'active'), count(*) FILTER (WHERE wait_event_type = 'Lock')
            FROM pg_stat_activity
            WHERE datname = current_database() AND pid <> pg_backend_pid()
            """,
            connection);
        var (active, waiting) = (0, 0);
        while (!stop.IsCancellationRequested)
        {
            await using (var reader = await command.ExecuteReaderAsync(Ct))
            {
                await reader.ReadAsync(Ct);
                active = Math.Max(active, (int)reader.GetInt64(0));
                waiting = Math.Max(waiting, (int)reader.GetInt64(1));
            }

            await Task.Delay(TimeSpan.FromMilliseconds(10), CancellationToken.None);
        }

        return (active, waiting);
    }

    private static void Report(string line) => TestContext.Current.TestOutputHelper?.WriteLine(line);
}
