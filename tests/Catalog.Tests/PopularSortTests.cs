using System.Data.Common;
using System.Diagnostics;
using System.Text;
using System.Text.Json;

using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;

using NewStore.Catalog.Videos;

using Npgsql;

namespace NewStore.Catalog.Tests;

/// <summary>
/// The plan PostgreSQL chooses for <c>GET /videos?sort=popular&amp;page=1&amp;pageSize=20</c> on a store of 100,000 published videos,
/// each with a stats row (the design, "What is not proven yet", row 5). The statements are the ones <see cref="VideoQueries.ListAsync"/>
/// sends, recorded with their parameters as they leave EF Core, and run again under <c>EXPLAIN</c>.
/// </summary>
public sealed class PopularSortTests(PostgresServer postgres)
{
    private const int Videos = 100_000;

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public async Task Sorting_by_popular_does_not_sort_every_stats_row_at_100_000_videos()
    {
        var connectionString = await postgres.CreateDatabaseAsync("catalog_popular", Ct);
        try
        {
            await ExplainThePopularPageAsync(connectionString);
        }
        finally
        {
            // About 70 MB, which would otherwise stay in the assembly's PostgreSQL for the rest of the run.
            await DropDatabaseAsync(connectionString);
        }
    }

    private static async Task ExplainThePopularPageAsync(string connectionString)
    {
        var recorder = new CommandRecorder();
        await using var db = new CatalogDbContext(new DbContextOptionsBuilder<CatalogDbContext>()
            .UseNpgsql(connectionString)
            .UseSnakeCaseNamingConvention()
            .AddInterceptors(recorder)
            .Options);
        await db.Database.MigrateAsync(Ct);

        // 100 channels and 100,000 published videos, each with stats. views_last_7_days takes 1,000 values, so about 100 videos
        // share each one and the order needs its second key. ANALYZE gives the planner the tables' statistics.
        var fill = Stopwatch.StartNew();
        db.Database.SetCommandTimeout(TimeSpan.FromMinutes(2));
        await db.Database.ExecuteSqlRawAsync("""
            INSERT INTO channels (id, creator_id, name, slug, description, created_at)
            SELECT gen_random_uuid(), gen_random_uuid(), 'Channel ' || i, 'channel-' || i, '', now()
            FROM generate_series(0, 99) AS i;

            INSERT INTO videos (id, channel_id, title, description, duration_seconds, status, created_at, published_at,
                                playlist_path, thumbnail_path)
            SELECT gen_random_uuid(), c.id, 'Video ' || i, '', 60, 'Published', now(), now() - i * interval '1 minute',
                   'hls/sample/master.m3u8', 'hls/sample/thumbnail.jpg'
            FROM generate_series(1, 100000) AS i
            JOIN channels c ON c.slug = 'channel-' || (i % 100);

            INSERT INTO video_stats (video_id, views, likes, comments, rating_count, rating_sum, views_last_7_days, version, updated_at)
            SELECT id, 1000, 10, 0, 0, 0, abs(hashtext(id::text)) % 1000, 1, now()
            FROM videos;

            ANALYZE channels;
            ANALYZE videos;
            ANALYZE video_stats;
            """, Ct);
        fill.Stop();
        db.ChangeTracker.Clear();

        recorder.Commands.Clear();
        var page = await VideoQueries.ListAsync(
            db, KafkaSettings.MediaBaseUrl, new VideoFilter { Sort = VideoSort.Popular }, page: 1, pageSize: 20, Ct);
        Assert.Equal(20, page.Items.Count);
        Assert.Equal(Videos, page.Total);

        // ListAsync sends the count behind Total, then the page, then the page's editions.
        Assert.Equal(3, recorder.Commands.Count);
        var count = await ExplainAsync(connectionString, recorder.Commands[0]);
        var pageQuery = await ExplainAsync(connectionString, recorder.Commands[1]);
        var output = TestContext.Current.TestOutputHelper;
        var size = await db.Database
            .SqlQueryRaw<string>("SELECT pg_size_pretty(pg_database_size(current_database())) AS \"Value\"").SingleAsync(Ct);
        output?.WriteLine($"Filled {Videos:N0} videos and their stats in {fill.Elapsed.TotalSeconds:F1} s; the database holds {size}.");
        output?.WriteLine($"The page, {pageQuery.ExecutionMs:F3} ms:\n{recorder.Commands[1].Sql}\n{pageQuery.Text}");
        output?.WriteLine($"The count behind Total, {count.ExecutionMs:F3} ms:\n{recorder.Commands[0].Sql}\n{count.Text}");

        // The plan must not sort every row of video_stats to answer one page: no Sort node at all, and the stats are read in
        // order and only as far as the page needs.
        var nodes = Nodes(pageQuery.Plan).ToList();
        Assert.DoesNotContain(nodes, n => n.GetProperty("Node Type").GetString() is "Sort" or "Incremental Sort");
        var stats = Assert.Single(nodes, n => n.TryGetProperty("Relation Name", out var relation) && relation.GetString() == "video_stats");
        Assert.True(
            stats.GetProperty("Actual Rows").GetDouble() * stats.GetProperty("Actual Loops").GetDouble() < Videos,
            $"The page read every stats row: {stats}");
    }

    /// <summary>
    /// "It cannot be executed while you are connected to the target database" (PostgreSQL, DROP DATABASE), so from the server's
    /// own <c>postgres</c> database; <c>FORCE</c> ends the test's pooled connections, and clearing the pool forgets them.
    /// </summary>
    private static async Task DropDatabaseAsync(string connectionString)
    {
        var builder = new NpgsqlConnectionStringBuilder(connectionString);
        var database = builder.Database;
        using (var pooled = new NpgsqlConnection(connectionString))
        {
            NpgsqlConnection.ClearPool(pooled);
        }
        builder.Database = "postgres";
        await using var connection = new NpgsqlConnection(builder.ConnectionString);
        await connection.OpenAsync(Ct);
        await using var drop = new NpgsqlCommand($"DROP DATABASE \"{database}\" WITH (FORCE)", connection);
        await drop.ExecuteNonQueryAsync(Ct);
    }

    /// <summary>
    /// Runs <paramref name="command"/> again under <c>EXPLAIN (ANALYZE, FORMAT JSON)</c>, and under the text format for the reader.
    /// </summary>
    private static async Task<(JsonElement Plan, double ExecutionMs, string Text)> ExplainAsync(
        string connectionString, RecordedCommand command)
    {
        await using var connection = new NpgsqlConnection(connectionString);
        await connection.OpenAsync(Ct);

        await using var json = new NpgsqlCommand("EXPLAIN (ANALYZE, FORMAT JSON) " + command.Sql, connection);
        json.Parameters.AddRange(command.Parameters.Select(p => p.Clone()).ToArray());
        using var document = JsonDocument.Parse((string)(await json.ExecuteScalarAsync(Ct))!);
        var root = document.RootElement[0].Clone();

        await using var text = new NpgsqlCommand("EXPLAIN (ANALYZE, BUFFERS OFF) " + command.Sql, connection);
        text.Parameters.AddRange(command.Parameters.Select(p => p.Clone()).ToArray());
        var lines = new StringBuilder();
        await using (var reader = await text.ExecuteReaderAsync(Ct))
        {
            while (await reader.ReadAsync(Ct))
            {
                lines.AppendLine(reader.GetString(0));
            }
        }

        return (root.GetProperty("Plan"), root.GetProperty("Execution Time").GetDouble(), lines.ToString());
    }

    private static IEnumerable<JsonElement> Nodes(JsonElement node)
    {
        yield return node;
        if (node.TryGetProperty("Plans", out var children))
        {
            foreach (var child in children.EnumerateArray().SelectMany(Nodes))
            {
                yield return child;
            }
        }
    }

    private sealed record RecordedCommand(string Sql, NpgsqlParameter[] Parameters);

    /// <summary>Keeps every query a context sends with a copy of its parameters, so the test can explain the very statements.</summary>
    private sealed class CommandRecorder : DbCommandInterceptor
    {
        public List<RecordedCommand> Commands { get; } = [];

        public override ValueTask<InterceptionResult<DbDataReader>> ReaderExecutingAsync(
            DbCommand command, CommandEventData eventData, InterceptionResult<DbDataReader> result,
            CancellationToken cancellationToken = default)
        {
            Commands.Add(new RecordedCommand(command.CommandText, [.. command.Parameters.Cast<NpgsqlParameter>().Select(p => p.Clone())]));
            return base.ReaderExecutingAsync(command, eventData, result, cancellationToken);
        }
    }
}
