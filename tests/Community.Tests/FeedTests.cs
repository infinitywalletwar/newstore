using System.Buffers.Binary;
using System.Buffers.Text;
using System.Globalization;
using System.Text.RegularExpressions;

using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

using NewStore.Community.Subscriptions;

namespace NewStore.Community.Tests;

/// <summary>
/// <c>GET /me/feed</c>: the ids of the public videos of the channels I follow, newest first, a page at a time by a keyset cursor.
/// Every test makes its own channels and users, so it sees only its own rows.
/// </summary>
public sealed partial class FeedTests(CommunityAppFactory factory) : IClassFixture<CommunityAppFactory>
{
    // Whole minutes: published_at keeps microseconds, so every time a test writes is stored as it is.
    private static readonly DateTimeOffset s_start = new(2026, 12, 1, 10, 0, 0, TimeSpan.Zero);

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public async Task The_feed_is_my_channels_public_videos_newest_first()
    {
        var (me, other) = (Viewer.New(), Viewer.New());
        var (first, second, notMine) = (await factory.ChannelAsync(), await factory.ChannelAsync(), await factory.ChannelAsync());
        var oldest = await factory.VideoAsync(first, At(1));
        var newest = await factory.VideoAsync(second, At(3));
        var middle = await factory.VideoAsync(first, At(2));
        // The newest video of all is in a channel only the other user follows.
        await factory.VideoAsync(notMine, At(4));
        using var client = factory.CreateClient();
        await FollowAsync(client, me, first, second);
        await FollowAsync(client, other, notMine);

        var page = await client.FeedPageAsync(me);

        Assert.Equal([newest, middle, oldest], page.Items);
        Assert.Null(page.NextCursor);
    }

    [Fact]
    public async Task A_draft_a_private_and_a_removed_video_are_not_in_the_feed()
    {
        var me = Viewer.New();
        var channel = await factory.ChannelAsync();
        var shown = await factory.VideoAsync(channel, At(1));
        // A draft has no publish time: Catalog sets it when it publishes. The private and the removed video keep theirs, newer
        // than the shown one, so only the public rule can leave them out.
        await factory.VideoAsync(channel, null, status: "Draft");
        await factory.VideoAsync(channel, At(3), visibility: "Private");
        await factory.VideoAsync(channel, At(4), status: "Removed");
        using var client = factory.CreateClient();
        await FollowAsync(client, me, channel);

        var page = await client.FeedPageAsync(me);

        Assert.Equal([shown], page.Items);
    }

    [Fact]
    public async Task Pages_do_not_repeat_or_skip()
    {
        // 45 videos over three channels, interleaved in time; the default page is 20.
        var me = Viewer.New();
        var channels = new[] { await factory.ChannelAsync(), await factory.ChannelAsync(), await factory.ChannelAsync() };
        var expected = new List<Guid>();
        for (var minute = 45; minute >= 1; minute--)
        {
            expected.Add(await factory.VideoAsync(channels[minute % 3], At(minute)));
        }

        using var client = factory.CreateClient();
        await FollowAsync(client, me, channels);

        var pages = await AllPagesAsync(client, me, limit: null);

        Assert.Equal([20, 20, 5], pages.Select(p => p.Count));
        Assert.Equal(expected, pages.SelectMany(p => p));
    }

    [Fact]
    public async Task A_video_published_between_two_pages_does_not_shift_the_next_page()
    {
        var me = Viewer.New();
        var channel = await factory.ChannelAsync();
        // Newest first: the video of minute 30 is the first of the feed, minute 1 the last.
        var byMinute = await factory.VideosAsync(channel, Enumerable.Range(1, 30).Select(m => (DateTimeOffset?)At(m)));
        var newestFirst = Enumerable.Reverse(byMinute).ToList();
        using var client = factory.CreateClient();
        await FollowAsync(client, me, channel);

        var first = await client.FeedPageAsync(me, limit: 10);
        // A new video becomes the newest of all while the viewer reads the first page. With OFFSET 10 the second page would start
        // one row earlier and show the first page's last video again.
        var published = await factory.VideoAsync(channel, At(31));
        var second = await client.FeedPageAsync(me, first.NextCursor, limit: 10);

        Assert.Equal(newestFirst[..10], first.Items);
        Assert.Equal(newestFirst[10..20], second.Items);
        Assert.Equal(published, (await client.FeedPageAsync(me, limit: 1)).Items.Single());
    }

    [Fact]
    public async Task Two_videos_published_in_the_same_instant_are_both_listed_once()
    {
        // A cursor of the publish time alone would cut the second twin off: it is not older than the first.
        var me = Viewer.New();
        var channel = await factory.ChannelAsync();
        var twins = await factory.VideosAsync(channel, [At(2), At(2)]);
        var older = await factory.VideoAsync(channel, At(1));
        using var client = factory.CreateClient();
        await FollowAsync(client, me, channel);

        var pages = await AllPagesAsync(client, me, limit: 1);

        Assert.Equal([1, 1, 1], pages.Select(p => p.Count));
        Assert.Equal(twins.Order(), pages.Take(2).SelectMany(p => p).Order());
        Assert.Equal(older, pages[2].Single());
    }

    /// <summary>
    /// Text that is not a cursor, and bytes laid out as <see cref="FeedCursor"/> lays them out but holding what it never writes. A
    /// time outside <see cref="DateTimeOffset"/>'s range would throw when read, which would answer 500.
    /// </summary>
    public static TheoryData<string> CursorsThatAreNotOurs => new()
    {
        "made-up",
        "next-20",
        "AAAA",
        RawCursor(format: 2, ticks: 0),
        RawCursor(format: 1, ticks: -1),
        RawCursor(format: 1, ticks: DateTimeOffset.MaxValue.UtcTicks + 1),
        RawCursor(format: 1, ticks: 0, extraBytes: 1),
        new string('A', 2_000),
    };

    [Theory]
    [MemberData(nameof(CursorsThatAreNotOurs))]
    public async Task A_cursor_that_is_not_ours_is_a_validation_problem(string cursor)
    {
        using var client = factory.CreateClient();

        using var response = await client.GetFeedAsync(Viewer.New(), cursor);

        await SubscriptionApi.AssertProblemAsync(response, HttpStatusCode.BadRequest, "validation");
    }

    [Fact]
    public async Task Cursors_at_the_ends_of_time_answer_an_empty_and_a_full_page()
    {
        var me = Viewer.New();
        var channel = await factory.ChannelAsync();
        var byMinute = await factory.VideosAsync(channel, [At(1), At(2)]);
        using var client = factory.CreateClient();
        await FollowAsync(client, me, channel);

        var beforeEverything = await client.FeedPageAsync(me, new FeedCursor(DateTimeOffset.MinValue, Guid.Empty).Encode());
        var afterEverything = await client.FeedPageAsync(me, new FeedCursor(DateTimeOffset.MaxValue, Guid.Empty).Encode());

        Assert.Empty(beforeEverything.Items);
        Assert.Null(beforeEverything.NextCursor);
        Assert.Equal([byMinute[1], byMinute[0]], afterEverything.Items);
    }

    [Theory]
    [InlineData("0")]
    [InlineData("51")]
    [InlineData("ten")]
    public async Task A_limit_outside_1_to_50_is_a_validation_problem(string limit)
    {
        using var client = factory.CreateClient();

        using var response = await client.GetFeedAsync(Viewer.New(), limit: limit);

        await SubscriptionApi.AssertProblemAsync(response, HttpStatusCode.BadRequest, "validation");
    }

    [Fact]
    public async Task An_empty_feed_has_no_cursor()
    {
        using var client = factory.CreateClient();

        var page = await client.FeedPageAsync(Viewer.New());

        Assert.Empty(page.Items);
        Assert.Null(page.NextCursor);
    }

    [Fact]
    public async Task The_feed_query_uses_the_index()
    {
        // 100 channels of 500 public videos each, one a minute, in two statements; ANALYZE gives the planner the statistics that
        // autovacuum would gather on a live database.
        var me = Viewer.New();
        await factory.FollowManyAsync(me.Id, 100);
        await factory.QueryAsync(db => db.Database.ExecuteSqlAsync(
            $"""
            INSERT INTO videos (video_id, channel_id, creator_id, title, duration_seconds, status, visibility, comments_enabled,
                                published_at, version)
            SELECT gen_random_uuid(), s.channel_id, gen_random_uuid(), 'A video', 60, 'Published', 'Public', true,
                   {s_start} + n * interval '1 minute', 1
            FROM subscriptions s CROSS JOIN generate_series(1, 500) AS n
            WHERE s.user_id = {me.Id}
            """,
            Ct));
        await factory.QueryAsync(db => db.Database.ExecuteSqlRawAsync("ANALYZE subscriptions, videos", Ct));
        using var client = factory.CreateClient();
        var first = await client.FeedPageAsync(me);
        Assert.True(FeedCursor.TryParse(first.NextCursor, out var after));

        // The first page and the one after its cursor, as the endpoint asks for them.
        foreach (var cursor in new FeedCursor?[] { null, after })
        {
            var (sql, plan) = await ExplainAsync(me.Id, cursor);
            TestContext.Current.TestOutputHelper?.WriteLine($"{sql}\n{plan}");
            // One subquery per followed channel...
            Assert.Contains("JOIN LATERAL", sql, StringComparison.Ordinal);
            Assert.DoesNotContain("Seq Scan on videos", plan, StringComparison.Ordinal);
            // ...each a walk of A4's index backwards from the cursor, which stops after one page and its extra row: 21 of the
            // channel's 500 videos, once for each of the 100 channels.
            var walk = IndexWalk().Match(plan);
            Assert.True(walk.Success, "The plan does not walk ix_videos_channel_id_published_at_video_id backwards.");
            Assert.Equal(100, int.Parse(walk.Groups["loops"].Value, CultureInfo.InvariantCulture));
            Assert.InRange(double.Parse(walk.Groups["rows"].Value, CultureInfo.InvariantCulture), 0, FeedQuery.DefaultLimit + 1);
        }
    }

    private static DateTimeOffset At(int minute) => s_start.AddMinutes(minute);

    /// <summary>
    /// A cursor's bytes as <see cref="FeedCursor.Encode"/> lays them out (a format byte, the UTC ticks big-endian, a zero id),
    /// with any format and ticks, and <paramref name="extraBytes"/> more after them, in base64url.
    /// </summary>
    private static string RawCursor(byte format, long ticks, int extraBytes = 0)
    {
        var bytes = new byte[1 + sizeof(long) + 16 + extraBytes];
        bytes[0] = format;
        BinaryPrimitives.WriteInt64BigEndian(bytes.AsSpan(1), ticks);
        return Base64Url.EncodeToString(bytes);
    }

    /// <summary>The plan's line for the index walk, with its actual rows per loop and its loops.</summary>
    [GeneratedRegex(@"Index Scan Backward using ix_videos_channel_id_published_at_video_id on videos .*\(actual time=\S+ rows=(?<rows>[0-9.]+) loops=(?<loops>[0-9]+)\)")]
    private static partial Regex IndexWalk();

    private static async Task FollowAsync(HttpClient client, Viewer viewer, params Guid[] channels)
    {
        foreach (var channel in channels)
        {
            using var response = await client.PutSubscriptionAsync(viewer, channel);
            Assert.Equal(HttpStatusCode.NoContent, response.StatusCode);
        }
    }

    /// <summary>Every page of the viewer's feed, from no cursor until <c>nextCursor</c> is null; fails after 100 pages.</summary>
    private static async Task<List<List<Guid>>> AllPagesAsync(HttpClient client, Viewer viewer, int? limit)
    {
        var pages = new List<List<Guid>>();
        string? cursor = null;
        do
        {
            var page = await client.FeedPageAsync(viewer, cursor, limit);
            pages.Add(page.Items);
            cursor = page.NextCursor;
            Assert.True(pages.Count <= 100, "The feed did not end within 100 pages.");
        }
        while (cursor is not null);

        return pages;
    }

    /// <summary>
    /// The SQL of the feed's query for one page, and its <c>EXPLAIN ANALYZE</c> with the parameters EF Core binds to it.
    /// </summary>
    private async Task<(string Sql, string Plan)> ExplainAsync(Guid userId, FeedCursor? after)
    {
        await using var scope = factory.Services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<CommunityDbContext>();
        await db.Database.OpenConnectionAsync(Ct);
        await using var command = FeedQuery.Page(db, userId, after, FeedQuery.DefaultLimit + 1).CreateDbCommand();
        var sql = command.CommandText;
        command.CommandText = "EXPLAIN (ANALYZE) " + sql;
        await using var reader = await command.ExecuteReaderAsync(Ct);
        var lines = new List<string>();
        while (await reader.ReadAsync(Ct))
        {
            lines.Add(reader.GetString(0));
        }

        return (sql, string.Join('\n', lines));
    }
}
