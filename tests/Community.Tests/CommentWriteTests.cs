using System.Net.Http.Json;
using System.Text.Json;

using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Storage;
using Microsoft.Extensions.DependencyInjection;

using NewStore.Contracts.Catalog;

using static NewStore.Community.Tests.CommentApi;

namespace NewStore.Community.Tests;

/// <summary>
/// The rules of a comment's writes: a counter moves by the difference the write made, in the transaction that writes the row; a
/// reply counts on its video and on its top comment; a deleted comment keeps its row and takes its replies off the count; a
/// video that is not public, or whose comments are off, lets only a comment's author and the video's creator delete. Every test
/// makes its own video and users, so it sees only its own rows.
/// </summary>
[Collection(ReactionsCollectionDefinition.Name)]
public sealed class CommentWriteTests(CommunityAppFactory factory) : IClassFixture<CommunityAppFactory>
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public async Task A_comment_is_stored_and_counted_once()
    {
        var video = await factory.VideoAsync();
        var author = Viewer.New();
        using var client = factory.CreateClient();

        using var response = await client.PostCommentAsync(author, video, "  First!  ");

        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
        var json = await response.Content.ReadFromJsonAsync<JsonElement>(Ct);
        Assert.Equal(
            ["author", "byCreator", "createdAt", "edited", "id", "likes", "parentId", "pinned", "replies", "text", "videoId"],
            json.EnumerateObject().Select(p => p.Name).Order(StringComparer.Ordinal));
        var comment = json.Deserialize<CommentDto>(JsonSerializerOptions.Web)!;
        Assert.Equal($"/comments/{comment.Id}", response.Headers.Location?.OriginalString);
        Assert.Equal(7, comment.Id.Version);
        Assert.Equal((video, null, "First!", author.Id, false), (comment.VideoId, comment.ParentId, comment.Text, comment.Author.Id, comment.ByCreator));
        Assert.Equal((0L, 0L, false, false), (comment.Likes, comment.Replies, comment.Pinned, comment.Edited));

        var row = await factory.CommentRowAsync(comment.Id);
        Assert.Equal((video, author.Id, "First!", comment.CreatedAt), (row.VideoId, row.AuthorId, row.Text, row.CreatedAt));
        Assert.Null(row.DeletedAt);
        var stats = await factory.StatsAsync(video);
        Assert.Equal(1L, stats?.Comments);
        Assert.NotNull(stats?.ChangedAt);
        var day = Assert.Single(await factory.DailyStatsAsync(video));
        Assert.Equal((DateOnly.FromDateTime(comment.CreatedAt.UtcDateTime), 1L), (day.Day, day.Comments));
        Assert.NotNull(await factory.ProfileRowAsync(author.Id));
    }

    [Fact]
    public async Task A_reply_counts_on_the_video_and_on_its_parent()
    {
        var video = await factory.VideoAsync();
        var (author, replier) = (Viewer.New(), Viewer.New());
        using var client = factory.CreateClient();
        var top = await client.CommentAsync(author, video, "A question");

        var reply = await client.CommentAsync(replier, video, "An answer", top.Id);

        Assert.Equal(top.Id, reply.ParentId);
        Assert.Equal(top.Id, (await factory.CommentRowAsync(reply.Id)).ParentId);
        Assert.Equal(1L, (await factory.CommentRowAsync(top.Id)).Replies);
        Assert.Equal((2L, 2L), await CommentsAsync(video));

        // Deleting the reply takes both back.
        using var deleted = await client.DeleteCommentAsync(replier, reply.Id);
        Assert.Equal(HttpStatusCode.NoContent, deleted.StatusCode);
        Assert.Equal(0L, (await factory.CommentRowAsync(top.Id)).Replies);
        Assert.Equal((1L, 1L), await CommentsAsync(video));
        Assert.NotNull((await factory.CommentRowAsync(reply.Id)).DeletedAt);
    }

    [Fact]
    public async Task A_reply_to_a_reply_joins_the_same_top_comment()
    {
        var video = await factory.VideoAsync();
        var (author, first, second) = (Viewer.New(), Viewer.New(), Viewer.New());
        using var client = factory.CreateClient();
        var top = await client.CommentAsync(author, video, "A question");
        var reply = await client.CommentAsync(first, video, "An answer", top.Id);

        var replyToReply = await client.CommentAsync(second, video, "A better answer", reply.Id);

        Assert.Equal(top.Id, replyToReply.ParentId);
        Assert.Equal(top.Id, (await factory.CommentRowAsync(replyToReply.Id)).ParentId);
        Assert.Equal((2L, 0L), ((await factory.CommentRowAsync(top.Id)).Replies, (await factory.CommentRowAsync(reply.Id)).Replies));
        Assert.Equal((3L, 3L), await CommentsAsync(video));
    }

    [Fact]
    public async Task Text_of_only_spaces_or_of_2_001_characters_is_a_validation_problem()
    {
        var video = await factory.VideoAsync();
        var author = Viewer.New();
        using var client = factory.CreateClient();
        var kept = await client.CommentAsync(author, video, "Kept");
        // An emoji is two UTF-16 units, and the bound counts units (string.Length), as a browser's maxLength does.
        var emoji = char.ConvertFromUtf32(0x1F600);

        foreach (var text in new[] { "   ", " \t\n ", "", null, new string('a', 2_001), string.Concat(Enumerable.Repeat(emoji, 1_000)) + "a" })
        {
            using var create = await client.PostCommentAsync(author, video, text);
            await AssertValidationAsync(create, "text");
            using var edit = await client.PatchCommentAsync(author, kept.Id, text);
            await AssertValidationAsync(edit, "text");
        }

        // The bound itself, once trimmed, is a comment.
        var longest = new string('a', 2_000);
        Assert.Equal(longest, (await client.CommentAsync(author, video, $"  {longest}  ")).Text);
        var emojis = string.Concat(Enumerable.Repeat(emoji, 1_000));
        Assert.Equal(emojis, (await client.CommentAsync(author, video, emojis)).Text);
        Assert.Equal("Kept", (await factory.CommentRowAsync(kept.Id)).Text);
        Assert.Equal((3L, 3L), await CommentsAsync(video));
    }

    [Fact]
    public async Task A_parent_id_that_is_not_an_id_is_a_validation_problem()
    {
        var video = await factory.VideoAsync();
        var author = Viewer.New();
        using var client = factory.CreateClient();

        using var response = await client.PostCommentAsync(author, video, "A reply", "not-an-id");

        await AssertValidationAsync(response, "parentId");
        Assert.Empty(await factory.CommentRowsAsync(video));
        Assert.Null(await factory.StatsAsync(video));
    }

    [Fact]
    public async Task Markup_comes_back_as_the_same_text()
    {
        var video = await factory.VideoAsync();
        var author = Viewer.New();
        using var client = factory.CreateClient();
        // Markup, an entity and a direction control (U+202E, right-to-left override) stay as they are: the web shows a comment as
        // text. Only a display name refuses direction controls.
        const string markup = "<script>alert('x')</script> <b>bold</b> &amp; \u202Eesrever";

        var comment = await client.CommentAsync(author, video, markup);
        var edited = await client.EditCommentAsync(author, comment.Id, $"<i>{markup}</i>");

        Assert.Equal(markup, comment.Text);
        Assert.Equal($"<i>{markup}</i>", edited.Text);
        Assert.Equal($"<i>{markup}</i>", (await factory.CommentRowAsync(comment.Id)).Text);
    }

    [Fact]
    public async Task A_video_that_is_not_public_is_404_and_comments_off_is_409()
    {
        var draft = await factory.VideoAsync(status: "Draft");
        var hidden = await factory.VideoAsync(visibility: "Private");
        var off = await factory.VideoAsync(commentsEnabled: false);
        var author = Viewer.New();
        using var client = factory.CreateClient();

        foreach (var video in new[] { draft, hidden, Guid.NewGuid() })
        {
            using var response = await client.PostCommentAsync(author, video, "Hello");
            await AssertProblemAsync(response, HttpStatusCode.NotFound, "video-not-public");
        }

        using var malformed = await client.SendAsync(
            ReactionApi.Request(HttpMethod.Post, "/videos/not-an-id/comments", author, JsonContent.Create(new { text = "Hello" })), Ct);
        await AssertProblemAsync(malformed, HttpStatusCode.NotFound, "video-not-public");
        using var refused = await client.PostCommentAsync(author, off, "Hello");
        await AssertProblemAsync(refused, HttpStatusCode.Conflict, "comments-off");

        foreach (var video in new[] { draft, hidden, off })
        {
            Assert.Empty(await factory.CommentRowsAsync(video));
            Assert.Null(await factory.StatsAsync(video));
        }
    }

    [Fact]
    public async Task A_reply_to_a_deleted_or_unknown_comment_is_404_and_counts_nothing()
    {
        var (video, other) = (await factory.VideoAsync(), await factory.VideoAsync());
        var (author, replier) = (Viewer.New(), Viewer.New());
        using var client = factory.CreateClient();
        var deleted = await client.CommentAsync(author, video, "Soon deleted");
        var gone = await client.CommentAsync(author, video, "Soon deleted with its reply");
        var hidden = await client.CommentAsync(replier, video, "Hidden with its parent", gone.Id);
        var elsewhere = await client.CommentAsync(author, other, "On another video");
        (await client.DeleteCommentAsync(author, deleted.Id)).Dispose();
        (await client.DeleteCommentAsync(author, gone.Id)).Dispose();
        var before = (await CommentsAsync(video), (await factory.CommentRowAsync(gone.Id)).Replies);

        foreach (var parent in new[] { deleted.Id, hidden.Id, Guid.NewGuid(), elsewhere.Id })
        {
            using var response = await client.PostCommentAsync(replier, video, "A reply", parent.ToString());
            await AssertProblemAsync(response, HttpStatusCode.NotFound, "not-found");
        }

        Assert.Equal(before, (await CommentsAsync(video), (await factory.CommentRowAsync(gone.Id)).Replies));
        Assert.Equal((0L, 0L), ((await factory.CommentRowAsync(deleted.Id)).Replies, (await factory.CommentRowAsync(elsewhere.Id)).Replies));
        Assert.Equal((1L, 1L), await CommentsAsync(other));
        Assert.Equal(3, (await factory.CommentRowsAsync(video)).Count);
    }

    [Fact]
    public async Task Only_the_author_edits_and_the_comment_then_says_edited()
    {
        var creator = Viewer.New();
        var video = await factory.VideoAsync(creatorId: creator.Id);
        var (author, stranger) = (Viewer.New(), Viewer.New());
        using var client = factory.CreateClient();
        var comment = await client.CommentAsync(author, video, "Frist");

        using var byStranger = await client.PatchCommentAsync(stranger, comment.Id, "Mine now");
        using var byCreator = await client.PatchCommentAsync(creator, comment.Id, "Mine now");
        await AssertProblemAsync(byStranger, HttpStatusCode.Forbidden, "not-yours");
        await AssertProblemAsync(byCreator, HttpStatusCode.Forbidden, "not-yours");
        Assert.Equal(("Frist", null), ((await factory.CommentRowAsync(comment.Id)).Text, (await factory.CommentRowAsync(comment.Id)).EditedAt));

        var edited = await client.EditCommentAsync(author, comment.Id, "  First  ");

        Assert.Equal((comment.Id, "First", true, comment.CreatedAt), (edited.Id, edited.Text, edited.Edited, edited.CreatedAt));
        var row = await factory.CommentRowAsync(comment.Id);
        Assert.Equal("First", row.Text);
        Assert.NotNull(row.EditedAt);
        Assert.Equal((1L, 1L), await CommentsAsync(video));

        // The creator edits their own comment like anyone else, and it carries the creator's mark.
        var own = await client.CommentAsync(creator, video, "Thanks for watching");
        Assert.True((await client.EditCommentAsync(creator, own.Id, "Thanks for watching!")).ByCreator);

        // A deleted comment is gone for its author too, as an unknown id and a malformed one are.
        (await client.DeleteCommentAsync(author, comment.Id)).Dispose();
        foreach (var id in new[] { comment.Id.ToString(), Guid.NewGuid().ToString(), "not-an-id" })
        {
            using var response = await client.PatchCommentAsync(author, id, "Again");
            await AssertProblemAsync(response, HttpStatusCode.NotFound, "not-found");
        }
    }

    [Fact]
    public async Task Editing_a_reply_hidden_with_its_top_comment_is_404()
    {
        var video = await factory.VideoAsync();
        var (author, replier) = (Viewer.New(), Viewer.New());
        using var client = factory.CreateClient();
        var top = await client.CommentAsync(author, video, "A question");
        var reply = await client.CommentAsync(replier, video, "An answer", top.Id);
        (await client.DeleteCommentAsync(author, top.Id)).Dispose();

        // The reply's own row is not deleted; it is hidden because its top comment is.
        using var response = await client.PatchCommentAsync(replier, reply.Id, "A better answer");

        await AssertProblemAsync(response, HttpStatusCode.NotFound, "not-found");
        var row = await factory.CommentRowAsync(reply.Id);
        Assert.Equal(("An answer", null, null), (row.Text, row.EditedAt, row.DeletedAt));
    }

    [Fact]
    public async Task The_author_and_the_videos_creator_delete_and_nobody_else()
    {
        var creator = Viewer.New();
        var video = await factory.VideoAsync(creatorId: creator.Id);
        var (author, other, stranger) = (Viewer.New(), Viewer.New(), Viewer.New());
        using var client = factory.CreateClient();
        var mine = await client.CommentAsync(author, video, "Mine");
        var theirs = await client.CommentAsync(other, video, "Theirs");

        using var byStranger = await client.DeleteCommentAsync(stranger, mine.Id);
        await AssertProblemAsync(byStranger, HttpStatusCode.Forbidden, "not-yours");
        Assert.Equal((2L, 2L), await CommentsAsync(video));

        using var byAuthor = await client.DeleteCommentAsync(author, mine.Id);
        using var byCreator = await client.DeleteCommentAsync(creator, theirs.Id);

        Assert.Equal((HttpStatusCode.NoContent, HttpStatusCode.NoContent), (byAuthor.StatusCode, byCreator.StatusCode));
        Assert.Equal((0L, 0L), await CommentsAsync(video));
        Assert.All(await factory.CommentRowsAsync(video), row => Assert.NotNull(row.DeletedAt));
        foreach (var id in new[] { Guid.NewGuid().ToString(), "not-an-id" })
        {
            using var response = await client.DeleteCommentAsync(author, id);
            await AssertProblemAsync(response, HttpStatusCode.NotFound, "not-found");
        }
    }

    [Fact]
    public async Task A_strangers_delete_of_a_deleted_comment_is_403()
    {
        var video = await factory.VideoAsync();
        var (author, stranger) = (Viewer.New(), Viewer.New());
        using var client = factory.CreateClient();
        var comment = await client.CommentAsync(author, video, "Soon deleted");
        (await client.DeleteCommentAsync(author, comment.Id)).Dispose();

        using var response = await client.DeleteCommentAsync(stranger, comment.Id);

        // The repeated 204 is for the author and the video's creator; anyone else is refused, deleted or not.
        await AssertProblemAsync(response, HttpStatusCode.Forbidden, "not-yours");
        Assert.Equal((0L, 0L), await CommentsAsync(video));
    }

    [Fact]
    public Task Its_author_can_still_delete_a_comment_of_a_video_that_is_not_public() =>
        AssertOnlyTheAuthorAndTheCreatorDeleteAsync(s => s with { Visibility = "Private" }, HttpStatusCode.NotFound, "not-found");

    [Fact]
    public Task Its_author_can_still_delete_a_comment_of_a_video_with_comments_off() =>
        AssertOnlyTheAuthorAndTheCreatorDeleteAsync(s => s with { CommentsEnabled = false }, HttpStatusCode.Conflict, "comments-off");

    [Fact]
    public async Task Deleting_a_top_comment_takes_it_and_its_replies_off_the_count()
    {
        var video = await factory.VideoAsync();
        var author = Viewer.New();
        using var client = factory.CreateClient();
        await client.CommentAsync(Viewer.New(), video, "Stays");
        var top = await client.CommentAsync(author, video, "A question");
        var replier = Viewer.New();
        var replies = new List<CommentDto>();
        for (var i = 0; i < 3; i++)
        {
            replies.Add(await client.CommentAsync(replier, video, $"Answer {i}", top.Id));
        }

        Assert.Equal((5L, 5L), await CommentsAsync(video));

        using var first = await client.DeleteCommentAsync(author, top.Id);

        Assert.Equal(HttpStatusCode.NoContent, first.StatusCode);
        Assert.Equal((1L, 1L), await CommentsAsync(video));
        Assert.NotNull((await factory.CommentRowAsync(top.Id)).DeletedAt);
        foreach (var reply in replies)
        {
            Assert.Null((await factory.CommentRowAsync(reply.Id)).DeletedAt);
        }

        // Deleted once is deleted: the same delete again, and the delete of a reply hidden with it, move nothing.
        using var second = await client.DeleteCommentAsync(author, top.Id);
        using var ofAHiddenReply = await client.DeleteCommentAsync(replier, replies[0].Id);

        Assert.Equal((HttpStatusCode.NoContent, HttpStatusCode.NoContent), (second.StatusCode, ofAHiddenReply.StatusCode));
        Assert.Equal((1L, 1L), await CommentsAsync(video));
        Assert.Equal((3L, null), ((await factory.CommentRowAsync(top.Id)).Replies, (await factory.CommentRowAsync(replies[0].Id)).DeletedAt));
        Assert.Equal(1, await factory.VisibleCommentsAsync(video));
    }

    [Fact]
    public async Task A_delete_and_a_reply_at_once_leave_counters_that_match_the_rows()
    {
        var video = await factory.VideoAsync();
        var (author, replier) = (Viewer.New(), Viewer.New());
        using var client = factory.CreateClient();
        // A comment that stays, so the right count is never 0.
        await client.CommentAsync(Viewer.New(), video, "Stays");
        var repliesLanded = 0;

        // A top comment's delete and a reply to it, 30 times. In every round the test holds the comment's row until both wait for
        // it, so the two meet on that row: whichever gets it first decides. The delete waits first in even rounds and the reply in
        // odd ones, so both orders run. A reply that lands after the delete, or a delete that reads replies from before the reply,
        // would leave the counter apart from the rows.
        for (var round = 0; round < 30; round++)
        {
            var top = await client.CommentAsync(author, video, $"Round {round}");
            Task<HttpResponseMessage> Delete() => client.DeleteCommentAsync(author, top.Id);
            Task<HttpResponseMessage> Reply() => client.PostCommentAsync(replier, video, "A reply", top.Id.ToString());
            var deleteFirst = round % 2 == 0;
            Task<HttpResponseMessage> delete, reply;
            await using (var held = await CommentLock.TakeAsync(factory, top.Id))
            {
                var first = deleteFirst ? Delete() : Reply();
                await held.WaitUntilWaitedForAsync([first]);
                var second = deleteFirst ? Reply() : Delete();
                await held.WaitUntilWaitedForAsync([first, second]);
                (delete, reply) = deleteFirst ? (first, second) : (second, first);
            }

            using var deleted = await delete;
            using var replied = await reply;
            Assert.Equal(HttpStatusCode.NoContent, deleted.StatusCode);
            Assert.Contains(replied.StatusCode, new[] { HttpStatusCode.Created, HttpStatusCode.NotFound });
            repliesLanded += replied.StatusCode == HttpStatusCode.Created ? 1 : 0;

            var visible = await factory.VisibleCommentsAsync(video);
            Assert.Equal((visible, visible), await CommentsAsync(video));
            var rows = await factory.CommentRowsAsync(video);
            Assert.Equal(rows.Count(r => r.ParentId == top.Id && r.DeletedAt == null), rows.Single(r => r.Id == top.Id).Replies);
        }

        TestContext.Current.TestOutputHelper?.WriteLine($"The reply landed before the delete in {repliesLanded} of 30 rounds.");
    }

    [Fact]
    public async Task A_reply_to_a_reply_deleted_while_it_waits_is_404_and_counts_nothing()
    {
        var video = await factory.VideoAsync();
        var (author, replier, second) = (Viewer.New(), Viewer.New(), Viewer.New());
        using var client = factory.CreateClient();
        var top = await client.CommentAsync(author, video, "A question");

        // In each round the delete of a reply waits for the top comment's row first, as it locks the top comment before the
        // reply; then a reply to that reply reads it as visible and waits behind the delete. The delete gets the row first (as in
        // the race test's even rounds) and commits, so only the check the reply makes under the top comment's lock sees it.
        for (var round = 0; round < 5; round++)
        {
            var answered = await client.CommentAsync(replier, video, $"Answer {round}", top.Id);
            Task<HttpResponseMessage> delete, reply;
            await using (var held = await CommentLock.TakeAsync(factory, top.Id))
            {
                delete = client.DeleteCommentAsync(replier, answered.Id);
                await held.WaitUntilWaitedForAsync([delete]);
                reply = client.PostCommentAsync(second, video, "A reply to the answer", answered.Id.ToString());
                await held.WaitUntilWaitedForAsync([delete, reply]);
            }

            using var deleted = await delete;
            using var refused = await reply;
            Assert.Equal(HttpStatusCode.NoContent, deleted.StatusCode);
            await AssertProblemAsync(refused, HttpStatusCode.NotFound, "not-found");
            Assert.Equal((1L, 1L), await CommentsAsync(video));
            Assert.Equal((1, 0L), (await factory.VisibleCommentsAsync(video), (await factory.CommentRowAsync(top.Id)).Replies));
        }
    }

    [Fact]
    public async Task A_comment_needs_a_signed_in_user()
    {
        var video = await factory.VideoAsync();
        using var client = factory.CreateClient();
        var comment = await client.CommentAsync(Viewer.New(), video, "Signed in");

        using var create = await client.PostCommentAsync(null, video, "Anonymous");
        using var edit = await client.PatchCommentAsync(null, comment.Id, "Anonymous");
        using var delete = await client.DeleteCommentAsync(null, comment.Id);

        Assert.Equal(
            (HttpStatusCode.Unauthorized, HttpStatusCode.Unauthorized, HttpStatusCode.Unauthorized),
            (create.StatusCode, edit.StatusCode, delete.StatusCode));
        var row = Assert.Single(await factory.CommentRowsAsync(video));
        Assert.Equal(("Signed in", null, null), (row.Text, row.EditedAt, row.DeletedAt));
        Assert.Equal((1L, 1L), await CommentsAsync(video));
    }

    [Fact]
    public async Task The_comments_metric_counts_by_outcome()
    {
        var video = await factory.VideoAsync();
        var (author, replier) = (Viewer.New(), Viewer.New());
        using var client = factory.CreateClient();
        using var recorder = new MetricRecorder("NewStore.Community");

        var top = await client.CommentAsync(author, video, "A question");
        var reply = await client.CommentAsync(replier, video, "An answer", top.Id);
        await client.EditCommentAsync(author, top.Id, "A better question");
        (await client.DeleteCommentAsync(replier, reply.Id)).Dispose();
        // Deleted already: the answer is the same 204, and so is the tag.
        (await client.DeleteCommentAsync(replier, reply.Id)).Dispose();
        (await client.DeleteCommentAsync(replier, top.Id)).Dispose();
        (await client.PostCommentAsync(author, Guid.NewGuid(), "Nowhere")).Dispose();
        // A 400: the request was not a comment, so it is not counted.
        (await client.PostCommentAsync(author, video, "   ")).Dispose();

        var measurements = recorder.Measurements("community.comments");
        Assert.Equal(
            ["created", "replied", "edited", "deleted", "deleted", "refused", "refused"],
            measurements.Select(m => (string)m.Tags["outcome"]!));
        Assert.All(measurements, m => Assert.Equal(1, m.Value));
    }

    /// <summary>
    /// A creator's video with a comment by its author and one by another user; then the snapshot that changes the video. After it,
    /// the author's edit and a stranger's delete get the problem, and the author and the creator still delete.
    /// </summary>
    private async Task AssertOnlyTheAuthorAndTheCreatorDeleteAsync(
        Func<VideoSnapshot, VideoSnapshot> change, HttpStatusCode status, string slug)
    {
        var creator = Viewer.New();
        var video = await factory.VideoAsync(creatorId: creator.Id);
        var (author, other, stranger) = (Viewer.New(), Viewer.New(), Viewer.New());
        using var client = factory.CreateClient();
        var mine = await client.CommentAsync(author, video, "Mine");
        var theirs = await client.CommentAsync(other, video, "Theirs");

        await factory.ChangeVideoAsync(video, change);

        using var edit = await client.PatchCommentAsync(author, mine.Id, "Edited");
        using var byStranger = await client.DeleteCommentAsync(stranger, mine.Id);
        await AssertProblemAsync(edit, status, slug);
        await AssertProblemAsync(byStranger, status, slug);
        Assert.Equal((2L, 2L), await CommentsAsync(video));

        using var byAuthor = await client.DeleteCommentAsync(author, mine.Id);
        using var byCreator = await client.DeleteCommentAsync(creator, theirs.Id);

        Assert.Equal((HttpStatusCode.NoContent, HttpStatusCode.NoContent), (byAuthor.StatusCode, byCreator.StatusCode));
        Assert.Equal((0L, 0L), await CommentsAsync(video));
        Assert.Equal("Mine", (await factory.CommentRowAsync(mine.Id)).Text);
    }

    /// <summary>
    /// The video's <c>video_stats.comments</c>, and its day rows added up: a run that crosses midnight UTC splits a test's changes
    /// over two days.
    /// </summary>
    private async Task<(long Total, long Days)> CommentsAsync(Guid video)
    {
        var total = await factory.StatsAsync(video) is { } stats ? stats.Comments : 0;
        var days = await factory.DailyStatsAsync(video);
        return (total, days.Sum(d => d.Comments));
    }

    /// <summary>
    /// Holds a comment's row with <c>SELECT … FOR UPDATE</c>, in a transaction on a connection of its own, until it is disposed,
    /// which rolls the transaction back. A request's <c>UPDATE</c> of that row waits for it.
    /// </summary>
    private sealed class CommentLock(AsyncServiceScope scope, CommunityDbContext db, IDbContextTransaction transaction) : IAsyncDisposable
    {
        public static async Task<CommentLock> TakeAsync(CommunityAppFactory factory, Guid commentId)
        {
            var scope = factory.Services.CreateAsyncScope();
            var db = scope.ServiceProvider.GetRequiredService<CommunityDbContext>();
            var transaction = await db.Database.BeginTransactionAsync(Ct);
            await db.Database.ExecuteSqlAsync($"SELECT 1 FROM comments WHERE id = {commentId} FOR UPDATE", Ct);
            return new CommentLock(scope, db, transaction);
        }

        /// <summary>
        /// Returns once every one of <paramref name="requests"/> waits in an <c>UPDATE</c> of the comments table, and fails if one
        /// answers first. Only this transaction holds the row, so an update blocked by anyone (<c>pg_blocking_pids</c>) waits for it,
        /// or for the request ahead of it. Each look clears the session's snapshot of the activity statistics first, because
        /// PostgreSQL keeps one per transaction and this one stays open, as <c>ReactionTests</c>' row lock does.
        /// </summary>
        public async Task WaitUntilWaitedForAsync(Task<HttpResponseMessage>[] requests)
        {
            var deadline = DateTime.UtcNow.AddSeconds(30);
            while (true)
            {
                Assert.DoesNotContain(requests, request => request.IsCompleted);
                await db.Database.ExecuteSqlRawAsync("SELECT pg_stat_clear_snapshot()", Ct);
                var waiting = await db.Database.SqlQuery<int>(
                    $"""
                    SELECT count(*)::int AS "Value" FROM pg_stat_activity
                    WHERE datname = current_database() AND cardinality(pg_blocking_pids(pid)) > 0 AND query LIKE '%UPDATE comments%'
                    """).SingleAsync(Ct);
                if (waiting == requests.Length)
                {
                    return;
                }

                Assert.True(DateTime.UtcNow < deadline, $"{waiting} of {requests.Length} requests waited for the row within 30 seconds.");
                await Task.Delay(TimeSpan.FromMilliseconds(10), Ct);
            }
        }

        public async ValueTask DisposeAsync()
        {
            await transaction.DisposeAsync();
            await scope.DisposeAsync();
        }
    }
}
