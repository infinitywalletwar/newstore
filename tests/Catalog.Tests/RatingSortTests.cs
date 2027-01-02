using System.Diagnostics;

using Microsoft.EntityFrameworkCore;

using NewStore.Catalog.Videos;

namespace NewStore.Catalog.Tests;

/// <summary>
/// The plan PostgreSQL chooses for <c>GET /videos?sort=rating&amp;page=1&amp;pageSize=20</c> on a store of 100,000 published videos,
/// each with a stats row, 60,000 of them reviewed. The statements are the ones <see cref="VideoQueries.ListAsync"/> sends,
/// recorded with their parameters as they leave EF Core, and run again under <c>EXPLAIN</c>.
/// </summary>
public sealed class RatingSortTests(PostgresServer postgres)
{
    private const int Videos = 100_000;

    private const int Reviewed = 60_000;

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public async Task Sorting_by_rating_does_not_sort_every_stats_row_at_100_000_videos()
    {
        var connectionString = await postgres.CreateDatabaseAsync("catalog_rating", Ct);
        try
        {
            await ExplainTheRatingPageAsync(connectionString);
        }
        finally
        {
            // About 70 MB, which would otherwise stay in the assembly's PostgreSQL for the rest of the run.
            await QueryPlans.DropDatabaseAsync(connectionString);
        }
    }

    private static async Task ExplainTheRatingPageAsync(string connectionString)
    {
        var recorder = new CommandRecorder();
        await using var db = new CatalogDbContext(new DbContextOptionsBuilder<CatalogDbContext>()
            .UseNpgsql(connectionString)
            .UseSnakeCaseNamingConvention()
            .AddInterceptors(recorder)
            .Options);
        await db.Database.MigrateAsync(Ct);

        // 100 channels and 100,000 published videos, each with stats. 60,000 have 1 to 20 reviews and a sum of stars between one
        // and five stars a review, so many videos share an average and a count and the order needs all three keys; the other
        // 40,000 were viewed and never reviewed. ANALYZE gives the planner the tables' statistics.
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
            SELECT v.id, 1000, 10, 0, r.reviews, r.reviews + v.h / 20 % (4 * r.reviews + 1), 0, 1, now()
            FROM (SELECT id, abs(hashtext(id::text)) AS h, row_number() OVER (ORDER BY id) AS n FROM videos) AS v
            CROSS JOIN LATERAL (SELECT CASE WHEN v.n <= 60000 THEN 1 + v.h % 20 ELSE 0 END AS reviews) AS r;

            ANALYZE channels;
            ANALYZE videos;
            ANALYZE video_stats;
            """, Ct);
        fill.Stop();
        db.ChangeTracker.Clear();

        recorder.Commands.Clear();
        var page = await VideoQueries.ListAsync(
            db, KafkaSettings.MediaBaseUrl, new VideoFilter { Sort = VideoSort.Rating }, page: 1, pageSize: 20, Ct);
        Assert.Equal(20, page.Items.Count);
        Assert.Equal(Reviewed, page.Total);

        // ListAsync sends the count behind Total, then the page, then the page's editions.
        Assert.Equal(3, recorder.Commands.Count);
        var count = await QueryPlans.ExplainAsync(connectionString, recorder.Commands[0]);
        var pageQuery = await QueryPlans.ExplainAsync(connectionString, recorder.Commands[1]);
        var output = TestContext.Current.TestOutputHelper;
        var size = await db.Database
            .SqlQueryRaw<string>("SELECT pg_size_pretty(pg_database_size(current_database())) AS \"Value\"").SingleAsync(Ct);
        output?.WriteLine($"Filled {Videos:N0} videos and their stats in {fill.Elapsed.TotalSeconds:F1} s; the database holds {size}.");
        output?.WriteLine($"The page, {pageQuery.ExecutionMs:F3} ms:\n{recorder.Commands[1].Sql}\n{pageQuery.Text}");
        output?.WriteLine($"The count behind Total, {count.ExecutionMs:F3} ms:\n{recorder.Commands[0].Sql}\n{count.Text}");

        // The plan must not sort the reviewed stats rows to answer one page: no Sort node at all, and the stats are read in order
        // and only as far as the page needs, so fewer than the 60,000 reviewed rows. A scan's "Actual Rows" counts only the rows
        // its filter kept, so the rows it removed are added: a scan of every row that keeps the reviewed ones read 100,000.
        var nodes = QueryPlans.Nodes(pageQuery.Plan).ToList();
        Assert.DoesNotContain(nodes, n => n.GetProperty("Node Type").GetString() is "Sort" or "Incremental Sort");
        var stats = Assert.Single(nodes, n => n.TryGetProperty("Relation Name", out var relation) && relation.GetString() == "video_stats");
        var removed = stats.TryGetProperty("Rows Removed by Filter", out var filtered) ? filtered.GetDouble() : 0;
        Assert.True(
            (stats.GetProperty("Actual Rows").GetDouble() + removed) * stats.GetProperty("Actual Loops").GetDouble() < Reviewed,
            $"The page read every reviewed stats row: {stats}");
    }
}
