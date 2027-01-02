using System.Buffers.Binary;
using System.Buffers.Text;
using System.Globalization;
using System.Net.Http.Json;
using System.Text.Json;
using System.Text.RegularExpressions;

using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

using NewStore.Community.Comments;
using NewStore.Community.Subscriptions;

using static NewStore.Community.Tests.CommentApi;

namespace NewStore.Community.Tests;

/// <summary>
/// The two anonymous lists of comments: a video's top comments, newest first, and a top comment's replies, oldest first, each a page
/// at a time by a keyset cursor. A deleted comment, and a reply under a deleted top comment, is never listed; a video that is not
/// public, or whose comments are off, lists nothing. Every test makes its own video and users, so it sees only its own rows.
/// </summary>
[Collection(ReactionsCollectionDefinition.Name)]
public sealed partial class CommentListTests(CommunityAppFactory factory) : IClassFixture<CommunityAppFactory>
{
    // Whole seconds: created_at keeps microseconds, so every time a test writes is stored as it is.
    private static readonly DateTimeOffset s_start = new(2026, 12, 1, 10, 0, 0, TimeSpan.Zero);

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public async Task Newest_lists_top_comments_with_their_authors()
    {
        // The creator owns a channel, so they show under its name and slug; the viewer has only the profile their comment wrote.
        var creator = ProfileApi.NamedViewer("the-creator");
        var channel = await factory.ChannelAsync(creator.Id, name: "Long Takes");
        var video = await factory.VideoAsync(creatorId: creator.Id);
        var viewer = ProfileApi.NamedViewer("ann");
        using var client = factory.CreateClient();
        var first = await client.CommentAsync(viewer, video, "First!");
        var second = await client.CommentAsync(creator, video, "Thanks for watching");

        using var response = await client.GetCommentsAsync(video.ToString());

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var json = await response.Content.ReadFromJsonAsync<JsonElement>(Ct);
        Assert.Equal(["commentsEnabled", "items", "nextCursor", "total"], json.EnumerateObject().Select(p => p.Name).Order(StringComparer.Ordinal));
        Assert.Equal(
            ["author", "byCreator", "createdAt", "edited", "id", "likes", "parentId", "pinned", "replies", "text", "videoId"],
            json.GetProperty("items")[0].EnumerateObject().Select(p => p.Name).Order(StringComparer.Ordinal));
        var page = json.Deserialize<CommentPageDto>(JsonSerializerOptions.Web)!;
        Assert.Equal((true, 2L, (string?)null), (page.CommentsEnabled, page.Total, page.NextCursor));
        Assert.Equal([second.Id, first.Id], page.Items.Select(c => c.Id));
        Assert.Equal(new AuthorDto(creator.Id, "Long Takes", null, await factory.SlugAsync(channel)), page.Items[0].Author);
        Assert.True(page.Items[0].ByCreator);
        Assert.Equal(new AuthorDto(viewer.Id, "ann", null, null), page.Items[1].Author);
        Assert.False(page.Items[1].ByCreator);
        // Every other field is as the create answered it.
        Assert.Equal([second, first], page.Items);
    }

    [Fact]
    public async Task A_deleted_comment_and_the_replies_under_it_are_never_listed()
    {
        var video = await factory.VideoAsync();
        var (author, replier) = (Viewer.New(), Viewer.New());
        using var client = factory.CreateClient();
        var deleted = await client.CommentAsync(author, video, "Deleted later");
        await client.CommentAsync(replier, video, "Hidden with it", deleted.Id);
        var kept = await client.CommentAsync(author, video, "Kept");
        var deletedReply = await client.CommentAsync(replier, video, "A reply deleted later", kept.Id);
        var keptReply = await client.CommentAsync(replier, video, "A reply kept", kept.Id);
        await DeleteAsync(client, author, deleted.Id);
        await DeleteAsync(client, replier, deletedReply.Id);

        var top = await client.CommentPageAsync(video);
        var replies = await client.RepliesPageAsync(kept.Id);
        using var hidden = await client.GetRepliesAsync(deleted.Id.ToString());

        Assert.Equal([kept.Id], top.Items.Select(c => c.Id));
        Assert.Equal((2L, 1L), (top.Total, top.Items[0].Replies));
        Assert.Equal([keptReply.Id], replies.Items.Select(c => c.Id));
        // The reply under the deleted comment keeps its row, and no list reaches it: its top comment's replies are gone with it.
        await AssertProblemAsync(hidden, HttpStatusCode.NotFound, "not-found");
    }

    [Fact]
    public async Task Pages_do_not_repeat_or_skip()
    {
        // 45 comments through the API, one after another, so each is newer than the one before; the default page is 20.
        var video = await factory.VideoAsync();
        var author = Viewer.New();
        using var client = factory.CreateClient();
        var posted = new List<Guid>();
        for (var i = 0; i < 45; i++)
        {
            posted.Add((await client.CommentAsync(author, video, $"Comment {i}")).Id);
        }

        var pages = await client.AllCommentPagesAsync(video);

        Assert.Equal([20, 20, 5], pages.Select(p => p.Count));
        Assert.Equal(Enumerable.Reverse(posted), pages.SelectMany(p => p));
    }

    [Fact]
    public async Task A_comment_posted_between_two_pages_does_not_shift_the_next_page()
    {
        var video = await factory.VideoAsync();
        var author = Viewer.New();
        using var client = factory.CreateClient();
        var newestFirst = new List<Guid>();
        for (var i = 0; i < 30; i++)
        {
            newestFirst.Insert(0, (await client.CommentAsync(author, video, $"Comment {i}")).Id);
        }

        var first = await client.CommentPageAsync(video, limit: 10);
        // A new comment becomes the newest of all while the reader looks at the first page. With OFFSET 10 the second page would
        // start one row earlier and show the first page's last comment again.
        var posted = await client.CommentAsync(Viewer.New(), video, "Posted in between");
        var second = await client.CommentPageAsync(video, first.NextCursor, limit: 10);

        Assert.Equal(newestFirst[..10], first.Items.Select(c => c.Id));
        Assert.Equal(newestFirst[10..20], second.Items.Select(c => c.Id));
        Assert.Equal(posted.Id, (await client.CommentPageAsync(video, limit: 1)).Items.Single().Id);
    }

    [Fact]
    public async Task Two_comments_of_the_same_instant_are_both_listed_once()
    {
        // A cursor of the time alone would cut the second twin off: it is not older than the first.
        var video = await factory.VideoAsync();
        var twins = await factory.InsertCommentsAsync(video, s_start.AddSeconds(2), s_start.AddSeconds(2));
        var older = (await factory.InsertCommentsAsync(video, s_start.AddSeconds(1)))[0];
        using var client = factory.CreateClient();

        var pages = await client.AllCommentPagesAsync(video, limit: 1);

        Assert.Equal([1, 1, 1], pages.Select(p => p.Count));
        Assert.Equal(twins.Order(), pages.Take(2).SelectMany(p => p).Order());
        Assert.Equal(older, pages[2].Single());
    }

    [Fact]
    public async Task Replies_are_listed_oldest_first_by_cursor()
    {
        // 25 replies: the 24th by the video's creator, the 25th a reply to the first reply, which joins the same top comment. A
        // reply under another top comment must not show. Pages of 10, then the default 20.
        var creator = Viewer.New();
        var video = await factory.VideoAsync(creatorId: creator.Id);
        var (author, replier) = (Viewer.New(), Viewer.New());
        using var client = factory.CreateClient();
        var top = await client.CommentAsync(author, video, "A question");
        var other = await client.CommentAsync(author, video, "Another question");
        var oldestFirst = new List<Guid>();
        for (var i = 0; i < 23; i++)
        {
            oldestFirst.Add((await client.CommentAsync(replier, video, $"Answer {i}", top.Id)).Id);
        }

        oldestFirst.Add((await client.CommentAsync(creator, video, "The creator's answer", top.Id)).Id);
        oldestFirst.Add((await client.CommentAsync(author, video, "An answer to the first answer", oldestFirst[0])).Id);
        await client.CommentAsync(replier, video, "An answer elsewhere", other.Id);

        var pages = await client.AllReplyPagesAsync(top.Id, limit: 10);
        var byDefault = await client.RepliesPageAsync(top.Id);

        Assert.Equal([10, 10, 5], pages.Select(p => p.Count));
        Assert.Equal(oldestFirst, pages.SelectMany(p => p));
        Assert.Equal(oldestFirst[..20], byDefault.Items.Select(c => c.Id));
        Assert.NotNull(byDefault.NextCursor);
        var last = await client.RepliesPageAsync(top.Id, byDefault.NextCursor);
        Assert.Equal(oldestFirst[20..], last.Items.Select(c => c.Id));
        Assert.Null(last.NextCursor);
        Assert.All(last.Items, r => Assert.Equal(top.Id, r.ParentId));
        Assert.Equal([false, false, false, true, false], last.Items.Select(r => r.ByCreator));
        // A reply's own list is empty: the answer to the first reply is in its top comment's list.
        var ofAReply = await client.RepliesPageAsync(oldestFirst[0]);
        Assert.Empty(ofAReply.Items);
        Assert.Null(ofAReply.NextCursor);
    }

    [Fact]
    public async Task Replies_of_a_deleted_parent_are_404()
    {
        // So are those of an id never written, of one that is not an id, and of a reply hidden with its top comment.
        var video = await factory.VideoAsync();
        var author = Viewer.New();
        using var client = factory.CreateClient();
        var top = await client.CommentAsync(author, video, "Deleted later");
        var hidden = await client.CommentAsync(author, video, "Hidden with it", top.Id);
        await DeleteAsync(client, author, top.Id);

        foreach (var id in new[] { top.Id.ToString(), hidden.Id.ToString(), Guid.NewGuid().ToString(), "not-an-id" })
        {
            using var response = await client.GetRepliesAsync(id);
            await AssertProblemAsync(response, HttpStatusCode.NotFound, "not-found");
        }
    }

    [Fact]
    public async Task Replies_of_a_video_that_is_not_public_are_404()
    {
        var video = await factory.VideoAsync();
        using var client = factory.CreateClient();
        var top = await client.CommentAsync(Viewer.New(), video, "A question");
        await factory.ChangeVideoAsync(video, v => v with { Visibility = "Private" });

        using var response = await client.GetRepliesAsync(top.Id.ToString());

        await AssertProblemAsync(response, HttpStatusCode.NotFound, "not-found");
    }

    [Fact]
    public async Task Replies_of_a_video_with_comments_off_are_409()
    {
        var video = await factory.VideoAsync();
        using var client = factory.CreateClient();
        var top = await client.CommentAsync(Viewer.New(), video, "A question");
        await factory.ChangeVideoAsync(video, v => v with { CommentsEnabled = false });

        using var response = await client.GetRepliesAsync(top.Id.ToString());

        await AssertProblemAsync(response, HttpStatusCode.Conflict, "comments-off");
    }

    [Fact]
    public async Task With_comments_off_the_list_is_empty_and_says_so()
    {
        var video = await factory.VideoAsync();
        using var client = factory.CreateClient();
        await client.CommentAsync(Viewer.New(), video, "Written while they were on");
        await factory.ChangeVideoAsync(video, v => v with { CommentsEnabled = false });

        var page = await client.CommentPageAsync(video);

        Assert.Equal((false, 0L, (string?)null), (page.CommentsEnabled, page.Total, page.NextCursor));
        Assert.Empty(page.Items);
        // The row stays (the plan's decision 5), and so does the counter.
        Assert.Single(await factory.CommentRowsAsync(video));
        Assert.Equal(1L, (await factory.StatsAsync(video))?.Comments);
    }

    [Fact]
    public async Task The_list_of_a_video_that_is_not_public_is_404()
    {
        // A draft, a private video, an id never sent by Catalog and one that is not an id all get the same answer.
        var draft = await factory.VideoAsync(status: "Draft");
        var hidden = await factory.VideoAsync(visibility: "Private");
        using var client = factory.CreateClient();

        foreach (var id in new[] { draft.ToString(), hidden.ToString(), Guid.NewGuid().ToString(), "not-an-id" })
        {
            using var response = await client.GetCommentsAsync(id);
            await AssertProblemAsync(response, HttpStatusCode.NotFound, "video-not-public");
        }
    }

    [Fact]
    public async Task The_total_is_the_videos_counter()
    {
        var video = await factory.VideoAsync();
        var author = Viewer.New();
        using var client = factory.CreateClient();
        // Before the first comment the video has no counter row.
        var none = await client.CommentPageAsync(video);
        var top = await client.CommentAsync(author, video, "One");
        await client.CommentAsync(author, video, "Two");
        await client.CommentAsync(author, video, "A reply", top.Id);

        var counted = await client.CommentPageAsync(video);
        // Only the counter changes, as one that drifted from its rows would: the total follows it, so it is read, not counted.
        await factory.QueryAsync(db => db.VideoStats.Where(s => s.VideoId == video)
            .ExecuteUpdateAsync(set => set.SetProperty(s => s.Comments, 42L), Ct));
        var moved = await client.CommentPageAsync(video);

        Assert.Equal((0L, 0), (none.Total, none.Items.Count));
        // Replies count in the total and are not on the page.
        Assert.Equal((3L, 2), (counted.Total, counted.Items.Count));
        Assert.Equal((42L, 2), (moved.Total, moved.Items.Count));
    }

    [Fact]
    public async Task An_anonymous_reader_gets_the_list()
    {
        var video = await factory.VideoAsync();
        var author = Viewer.New();
        using var client = factory.CreateClient();
        var top = await client.CommentAsync(author, video, "A question");
        var reply = await client.CommentAsync(author, video, "An answer", top.Id);

        using var comments = await client.GetCommentsAsync(video.ToString());
        using var replies = await client.GetRepliesAsync(top.Id.ToString());
        using var signedIn = await client.GetCommentsAsync(video.ToString(), viewer: author);

        Assert.Equal(HttpStatusCode.OK, comments.StatusCode);
        Assert.Equal([top.Id], (await comments.Content.ReadFromJsonAsync<CommentPageDto>(Ct))!.Items.Select(c => c.Id));
        Assert.Equal(HttpStatusCode.OK, replies.StatusCode);
        Assert.Equal([reply.Id], (await replies.Content.ReadFromJsonAsync<RepliesPageDto>(Ct))!.Items.Select(c => c.Id));
        // A signed-in reader gets the same answer.
        Assert.Equal(HttpStatusCode.OK, signedIn.StatusCode);
        Assert.Equal(await comments.Content.ReadAsStringAsync(Ct), await signedIn.Content.ReadAsStringAsync(Ct));
    }

    [Fact]
    public async Task A_foreign_cursor_an_unknown_sort_and_a_limit_of_51_are_validation_problems()
    {
        var video = await factory.VideoAsync();
        using var client = factory.CreateClient();
        var top = await client.CommentAsync(Viewer.New(), video, "A question");
        var (videoId, topId) = (video.ToString(), top.Id.ToString());
        // Text that is not a cursor; the feed's cursor, laid out alike with its own format byte; and bytes laid out as a comment
        // cursor but holding what it never writes: a time outside DateTimeOffset's range would throw when read, a 500.
        string[] foreignCursors =
        [
            "made-up",
            new FeedCursor(s_start, Guid.NewGuid()).Encode(),
            RawCursor(ticks: -1),
            RawCursor(ticks: DateTimeOffset.MaxValue.UtcTicks + 1),
            RawCursor(ticks: 0, extraBytes: 1),
        ];

        foreach (var cursor in foreignCursors)
        {
            await AssertRefusedAsync(client.GetCommentsAsync(videoId, cursor: cursor), "cursor");
            await AssertRefusedAsync(client.GetRepliesAsync(topId, cursor), "cursor");
        }

        // "top" is B3's.
        await AssertRefusedAsync(client.GetCommentsAsync(videoId, sort: "top"), "sort");
        await AssertRefusedAsync(client.GetCommentsAsync(videoId, sort: "oldest"), "sort");
        foreach (var limit in new[] { "51", "0", "ten" })
        {
            await AssertRefusedAsync(client.GetCommentsAsync(videoId, limit: limit), "limit");
            await AssertRefusedAsync(client.GetRepliesAsync(topId, limit: limit), "limit");
        }

        // The query is checked before the video or the comment: an id never written gets the 400 too, not the 404.
        await AssertRefusedAsync(client.GetCommentsAsync(Guid.NewGuid().ToString(), limit: "51"), "limit");
        await AssertRefusedAsync(client.GetRepliesAsync(Guid.NewGuid().ToString(), limit: "51"), "limit");

        // A limit of 50 and sort=newest are ours.
        using var ours = await client.GetCommentsAsync(videoId, sort: "newest", limit: "50");
        Assert.Equal(HttpStatusCode.OK, ours.StatusCode);
    }

    [Fact]
    public async Task The_list_query_uses_an_index()
    {
        // 100 videos of 250 top comments each, one a second, and 250 replies under each video's oldest top comment, half a second
        // after each top comment: 50,000 rows in two statements. ANALYZE gives the planner the statistics autovacuum would gather.
        var videos = Enumerable.Range(0, 100).Select(_ => Guid.NewGuid()).ToArray();
        await factory.QueryAsync(db => db.Database.ExecuteSqlAsync(
            $"""
            INSERT INTO comments (id, video_id, author_id, text, created_at)
            SELECT gen_random_uuid(), v.video_id, gen_random_uuid(), 'A comment', {s_start} + n * interval '1 second'
            FROM unnest({videos}) AS v(video_id) CROSS JOIN generate_series(1, 250) AS n
            """,
            Ct));
        await factory.QueryAsync(db => db.Database.ExecuteSqlAsync(
            $"""
            INSERT INTO comments (id, video_id, author_id, parent_id, text, created_at)
            SELECT gen_random_uuid(), t.video_id, gen_random_uuid(), t.id, 'A reply', t.created_at + (n - 0.5) * interval '1 second'
            FROM comments t CROSS JOIN generate_series(1, 250) AS n
            WHERE t.video_id = ANY({videos}) AND t.parent_id IS NULL AND t.created_at = {s_start} + interval '1 second'
            """,
            Ct));
        await factory.QueryAsync(db => db.Database.ExecuteSqlRawAsync("ANALYZE comments", Ct));
        var video = videos[0];
        var parent = await factory.QueryAsync(db =>
            db.Comments.Where(c => c.VideoId == video && c.ParentId == null).OrderBy(c => c.CreatedAt).Select(c => c.Id).FirstAsync(Ct));
        var take = CommentQueries.DefaultLimit + 1;

        // Each list's first page and the page after its cursor, as the endpoints ask for them.
        var pages = new (string Index, Func<CommunityDbContext, CommentCursor?, IQueryable<Comment>> Query)[]
        {
            (TopIndex, (db, after) => CommentQueries.TopPage(db, video, after, take)),
            (RepliesIndex, (db, after) => CommentQueries.RepliesPage(db, parent, after, take)),
        };
        foreach (var (index, query) in pages)
        {
            var firstPage = await factory.QueryAsync(db => query(db, null).ToListAsync(Ct));
            Assert.Equal(take, firstPage.Count);
            var cursor = new CommentCursor(firstPage[^2].CreatedAt, firstPage[^2].Id);
            foreach (var after in new[] { null, cursor })
            {
                var (sql, plan) = await ExplainAsync(db => query(db, after));
                TestContext.Current.TestOutputHelper?.WriteLine($"{sql}\n{plan}\n");
                Assert.DoesNotContain("Seq Scan on comments", plan, StringComparison.Ordinal);
                // The index gives the order, so nothing is sorted, and its walk stops after one page and its extra row.
                Assert.DoesNotContain("Sort Key", plan, StringComparison.Ordinal);
                var walk = IndexWalk().Match(plan);
                Assert.True(walk.Success, "The plan walks no index of comments.");
                Assert.Equal(index, walk.Groups["index"].Value);
                Assert.InRange(double.Parse(walk.Groups["rows"].Value, CultureInfo.InvariantCulture), 0, take);
            }
        }
    }

    private const string TopIndex = "ix_comments_video_id_created_at_id";

    private const string RepliesIndex = "ix_comments_parent_id_created_at_id";

    private static async Task DeleteAsync(HttpClient client, Viewer viewer, Guid commentId)
    {
        using var response = await client.DeleteCommentAsync(viewer, commentId);
        Assert.Equal(HttpStatusCode.NoContent, response.StatusCode);
    }

    private static async Task AssertRefusedAsync(Task<HttpResponseMessage> call, string key)
    {
        using var response = await call;
        await AssertValidationAsync(response, key);
    }

    /// <summary>
    /// A comment cursor's bytes as <see cref="CommentCursor.Encode"/> lays them out (format byte 2, the UTC ticks big-endian, a zero
    /// id), with any ticks, and <paramref name="extraBytes"/> more after them, in base64url.
    /// </summary>
    private static string RawCursor(long ticks, int extraBytes = 0)
    {
        var bytes = new byte[1 + sizeof(long) + 16 + extraBytes];
        bytes[0] = 2;
        BinaryPrimitives.WriteInt64BigEndian(bytes.AsSpan(1), ticks);
        return Base64Url.EncodeToString(bytes);
    }

    /// <summary>The plan's line for a walk of an index of comments, either way, with its name and its actual rows per loop.</summary>
    [GeneratedRegex(@"Index Scan(?: Backward)? using (?<index>\S+) on comments .*\(actual time=\S+ rows=(?<rows>[0-9.]+) loops=[0-9]+\)")]
    private static partial Regex IndexWalk();

    /// <summary>The SQL of one page's query, and its <c>EXPLAIN ANALYZE</c> with the parameters EF Core binds to it.</summary>
    private async Task<(string Sql, string Plan)> ExplainAsync(Func<CommunityDbContext, IQueryable<Comment>> query)
    {
        await using var scope = factory.Services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<CommunityDbContext>();
        await db.Database.OpenConnectionAsync(Ct);
        await using var command = query(db).CreateDbCommand();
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
