using System.Diagnostics;

using Microsoft.EntityFrameworkCore;

using NewStore.Catalog.Videos;

namespace NewStore.Catalog.Tests;

/// <summary>
/// The plan PostgreSQL chooses for <c>GET /search/suggest?q=vI</c> on a store of 100,000 published videos whose titles all start
/// with "Video", each title twice: every row matches, the worst case for <c>DISTINCT</c> with <c>LIMIT</c>. The statement is the
/// one <see cref="VideoQueries.SuggestAsync"/> sends, run again under <c>EXPLAIN</c>, with the index and then without it.
/// </summary>
public sealed class SuggestPlanTests(PostgresServer postgres)
{
    private const int Videos = 100_000;

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public async Task A_suggestion_reads_only_the_first_titles_at_100_000_videos()
    {
        var connectionString = await postgres.CreateDatabaseAsync("catalog_suggest", Ct);
        try
        {
            await ExplainASuggestionAsync(connectionString);
        }
        finally
        {
            await QueryPlans.DropDatabaseAsync(connectionString);
        }
    }

    private static async Task ExplainASuggestionAsync(string connectionString)
    {
        var recorder = new CommandRecorder();
        await using var db = new CatalogDbContext(new DbContextOptionsBuilder<CatalogDbContext>()
            .UseNpgsql(connectionString)
            .UseSnakeCaseNamingConvention()
            .AddInterceptors(recorder)
            .Options);
        await db.Database.MigrateAsync(Ct);

        // 100 channels, 100,000 published videos titled "Video 0" to "Video 49999", each title twice, and 1,000 drafts whose
        // titles would come second. ANALYZE gives the planner the tables' statistics.
        var fill = Stopwatch.StartNew();
        db.Database.SetCommandTimeout(TimeSpan.FromMinutes(2));
        await db.Database.ExecuteSqlRawAsync("""
            INSERT INTO channels (id, creator_id, name, slug, description, created_at)
            SELECT gen_random_uuid(), gen_random_uuid(), 'Channel ' || i, 'channel-' || i, '', now()
            FROM generate_series(0, 99) AS i;

            INSERT INTO videos (id, channel_id, title, description, duration_seconds, status, created_at, published_at)
            SELECT gen_random_uuid(), c.id, 'Video ' || (i % 50000), '', 60, 'Published', now(), now() - i * interval '1 minute'
            FROM generate_series(1, 100000) AS i
            JOIN channels c ON c.slug = 'channel-' || (i % 100);

            INSERT INTO videos (id, channel_id, title, description, duration_seconds, status, created_at)
            SELECT gen_random_uuid(), c.id, 'Video 0 draft ' || i, '', 0, 'Draft', now()
            FROM generate_series(1, 1000) AS i
            JOIN channels c ON c.slug = 'channel-' || (i % 100);

            ANALYZE channels;
            ANALYZE videos;
            """, Ct);
        fill.Stop();

        recorder.Commands.Clear();
        var titles = await VideoQueries.SuggestAsync(db, "vI", Ct);
        Assert.Equal(["Video 0", "Video 1", "Video 10", "Video 100", "Video 1000", "Video 10000", "Video 10001", "Video 10002"], titles);

        var command = Assert.Single(recorder.Commands);
        var withIndex = await QueryPlans.ExplainAsync(connectionString, command);
        var locale = await db.Database.SqlQueryRaw<string>("""
            SELECT 'collation ' || datcollate || ', ctype ' || datctype || ', ' || pg_encoding_to_char(encoding) AS "Value"
            FROM pg_database WHERE datname = current_database()
            """).SingleAsync(Ct);
        var output = TestContext.Current.TestOutputHelper;
        output?.WriteLine($"Filled {Videos:N0} videos and 1,000 drafts in {fill.Elapsed.TotalSeconds:F1} s; the database: {locale}.");
        output?.WriteLine($"The suggestion, {withIndex.ExecutionMs:F3} ms:\n{command.Sql}\n{withIndex.Text}");

        // The index hands the titles over in the answer's order, so nothing sorts or hashes every match, and the scan stops after
        // the first eight distinct titles instead of reading the 100,000 that match.
        var nodes = QueryPlans.Nodes(withIndex.Plan).ToList();
        Assert.DoesNotContain(nodes, n => n.GetProperty("Node Type").GetString() is "Sort" or "Incremental Sort" or "HashAggregate");
        var scan = Assert.Single(nodes, n => n.TryGetProperty("Relation Name", out var relation) && relation.GetString() == "videos");
        Assert.Equal("ix_videos_title_prefix", scan.GetProperty("Index Name").GetString());
        Assert.True(
            scan.GetProperty("Actual Rows").GetDouble() * scan.GetProperty("Actual Loops").GetDouble() < 100,
            $"The suggestion read more than its first titles: {scan}");

        // The same statement without the index, for the comparison in the pull request.
        await db.Database.ExecuteSqlRawAsync("DROP INDEX ix_videos_title_prefix", Ct);
        var withoutIndex = await QueryPlans.ExplainAsync(connectionString, command);
        output?.WriteLine($"Without the index, {withoutIndex.ExecutionMs:F3} ms:\n{withoutIndex.Text}");
    }
}
