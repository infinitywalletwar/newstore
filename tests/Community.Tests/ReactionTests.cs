using System.Net.Http.Json;

using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Storage;
using Microsoft.Extensions.DependencyInjection;

using NewStore.Community.Reactions;

namespace NewStore.Community.Tests;

/// <summary>
/// The rules of a like and a dislike: a counter moves by the difference the write made, in the transaction that writes the row,
/// and only for a public video. Every test makes its own video and users, so it sees only its own rows.
/// </summary>
[Collection(ReactionsCollectionDefinition.Name)]
public sealed class ReactionTests(CommunityAppFactory factory) : IClassFixture<CommunityAppFactory>
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public async Task A_like_counts_once()
    {
        var video = await factory.VideoAsync();
        var viewer = Viewer.New();
        using var client = factory.CreateClient();

        using var response = await client.PutReactionAsync(viewer, video, "like");

        Assert.Equal(HttpStatusCode.NoContent, response.StatusCode);
        Assert.Equal((1L, 0L), await LikesAndDislikesAsync(video));
        Assert.Equal((1L, 0L), await DailyLikesAndDislikesAsync(video));
        var row = Assert.Single(await factory.ReactionsAsync(video));
        Assert.Equal((viewer.Id, Reaction.Like), (row.UserId, row.Value));
    }

    [Fact]
    public async Task The_same_like_twice_changes_nothing()
    {
        var video = await factory.VideoAsync();
        var viewer = Viewer.New();
        using var client = factory.CreateClient();

        using var first = await client.PutReactionAsync(viewer, video, "like");
        using var second = await client.PutReactionAsync(viewer, video, "like");

        Assert.Equal((HttpStatusCode.NoContent, HttpStatusCode.NoContent), (first.StatusCode, second.StatusCode));
        Assert.Equal((1L, 0L), await LikesAndDislikesAsync(video));
        Assert.Equal((1L, 0L), await DailyLikesAndDislikesAsync(video));
        Assert.Single(await factory.ReactionsAsync(video));
    }

    [Fact]
    public async Task Taking_a_like_back_lowers_the_count()
    {
        var video = await factory.VideoAsync();
        var (stays, leaves) = (Viewer.New(), Viewer.New());
        using var client = factory.CreateClient();
        (await client.PutReactionAsync(stays, video, "like")).Dispose();
        (await client.PutReactionAsync(leaves, video, "like")).Dispose();

        using var response = await client.DeleteReactionAsync(leaves, video);

        Assert.Equal(HttpStatusCode.NoContent, response.StatusCode);
        Assert.Equal((1L, 0L), await LikesAndDislikesAsync(video));
        Assert.Equal((1L, 0L), await DailyLikesAndDislikesAsync(video));
        Assert.Equal(stays.Id, Assert.Single(await factory.ReactionsAsync(video)).UserId);
    }

    [Fact]
    public async Task Taking_back_nothing_changes_nothing()
    {
        var video = await factory.VideoAsync();
        using var client = factory.CreateClient();

        using var response = await client.DeleteReactionAsync(Viewer.New(), video);

        Assert.Equal(HttpStatusCode.NoContent, response.StatusCode);
        Assert.Null(await factory.StatsAsync(video));
        Assert.Empty(await factory.DailyStatsAsync(video));
    }

    [Fact]
    public async Task A_like_that_becomes_a_dislike_moves_one_count_down_and_the_other_up()
    {
        var video = await factory.VideoAsync();
        var (keeps, changes) = (Viewer.New(), Viewer.New());
        using var client = factory.CreateClient();
        (await client.PutReactionAsync(keeps, video, "like")).Dispose();
        (await client.PutReactionAsync(changes, video, "like")).Dispose();

        using var response = await client.PutReactionAsync(changes, video, "dislike");

        Assert.Equal(HttpStatusCode.NoContent, response.StatusCode);
        Assert.Equal((1L, 1L), await LikesAndDislikesAsync(video));
        Assert.Equal((1L, 1L), await DailyLikesAndDislikesAsync(video));
        Assert.Equal(Reaction.Dislike, (await factory.ReactionsAsync(video)).Single(r => r.UserId == changes.Id).Value);
    }

    [Fact]
    public async Task Two_requests_of_one_user_at_once_leave_one_reaction_and_matching_counters()
    {
        var video = await factory.VideoAsync();
        var viewer = Viewer.New();
        using var client = factory.CreateClient();
        (await client.PutReactionAsync(viewer, video, "like")).Dispose();

        // Two tabs: a like and a dislike sent together, 50 times. In every round the test holds the user's row until both wait for
        // it, so the two overlap: the second writes after the first has committed, and a difference taken from a value read before
        // that commit would leave the counters apart from the row. Which one commits last is the scheduler's choice; that the
        // counters match the row is certain.
        for (var round = 0; round < 50; round++)
        {
            Task<HttpResponseMessage>[] requests;
            await using (var held = await RowLock.TakeAsync(factory, viewer.Id, video))
            {
                requests = [client.PutReactionAsync(viewer, video, "like"), client.PutReactionAsync(viewer, video, "dislike")];
                await held.WaitUntilWaitedForAsync(requests);
            }

            var answers = await Task.WhenAll(requests);
            Assert.All(answers, answer => Assert.Equal(HttpStatusCode.NoContent, answer.StatusCode));
            Array.ForEach(answers, answer => answer.Dispose());

            var row = Assert.Single(await factory.ReactionsAsync(video));
            var expected = row.Value == Reaction.Like ? (1L, 0L) : (0L, 1L);
            Assert.Equal(expected, await LikesAndDislikesAsync(video));
            Assert.Equal(expected, await DailyLikesAndDislikesAsync(video));
        }
    }

    [Fact]
    public async Task A_counter_never_goes_below_zero()
    {
        var video = await factory.VideoAsync();
        var (stays, leaves) = (Viewer.New(), Viewer.New());
        using var client = factory.CreateClient();
        (await client.PutReactionAsync(stays, video, "like")).Dispose();
        (await client.PutReactionAsync(leaves, video, "like")).Dispose();

        // Twenty takebacks of one like at once: only the one that deleted the row may lower the count. The other user's like keeps
        // the right answer at 1, so a count that went past 0 and was held there would show as 0.
        var answers = await Task.WhenAll(Enumerable.Range(0, 20).Select(_ => client.DeleteReactionAsync(leaves, video)));

        Assert.All(answers, answer => Assert.Equal(HttpStatusCode.NoContent, answer.StatusCode));
        Array.ForEach(answers, answer => answer.Dispose());
        Assert.Equal((1L, 0L), await LikesAndDislikesAsync(video));
        Assert.Equal((1L, 0L), await DailyLikesAndDislikesAsync(video));
        Assert.Equal(stays.Id, Assert.Single(await factory.ReactionsAsync(video)).UserId);
    }

    [Fact]
    public async Task A_like_for_an_unknown_video_is_404()
    {
        // A like can arrive before the video's snapshot does: Community has not heard of the video, and the answer is not a 500.
        var unknown = Guid.NewGuid();

        await AssertNotPublicAsync(unknown);
    }

    [Fact]
    public async Task A_like_for_a_draft_or_a_private_video_is_404()
    {
        var draft = await factory.VideoAsync(status: "Draft");
        var hidden = await factory.VideoAsync(visibility: "Private");

        await AssertNotPublicAsync(draft);
        await AssertNotPublicAsync(hidden);
    }

    [Fact]
    public async Task A_reaction_needs_a_signed_in_user()
    {
        var video = await factory.VideoAsync();
        using var client = factory.CreateClient();

        using var put = await client.PutReactionAsync(null, video, "like");
        using var delete = await client.SendAsync(new HttpRequestMessage(HttpMethod.Delete, $"/videos/{video}/reaction"), Ct);
        using var me = await client.GetAsync($"/videos/{video}/me", Ct);

        Assert.Equal(
            (HttpStatusCode.Unauthorized, HttpStatusCode.Unauthorized, HttpStatusCode.Unauthorized),
            (put.StatusCode, delete.StatusCode, me.StatusCode));
        Assert.Null(await factory.StatsAsync(video));
    }

    [Theory]
    [InlineData("love")]
    [InlineData("Like")]
    [InlineData("")]
    [InlineData(null)]
    public async Task An_unknown_value_is_a_validation_problem(string? value)
    {
        var video = await factory.VideoAsync();
        using var client = factory.CreateClient();

        using var response = await client.PutReactionAsync(Viewer.New(), video, value!);

        await AssertProblemAsync(response, HttpStatusCode.BadRequest, "urn:newstore:problem:validation");
        Assert.Null(await factory.StatsAsync(video));
    }

    [Fact]
    public async Task A_change_marks_the_stats_for_publishing()
    {
        var video = await factory.VideoAsync();
        var viewer = Viewer.New();
        using var client = factory.CreateClient();

        (await client.PutReactionAsync(viewer, video, "like")).Dispose();
        Assert.NotNull((await factory.StatsAsync(video))?.ChangedAt);

        // What the publishing pass does once it has sent the stats: nothing left to publish.
        await factory.QueryAsync(db => db.Database.ExecuteSqlAsync($"UPDATE video_stats SET changed_at = NULL WHERE video_id = {video}", Ct));
        (await client.PutReactionAsync(viewer, video, "like")).Dispose();
        Assert.Null((await factory.StatsAsync(video))?.ChangedAt);

        (await client.PutReactionAsync(viewer, video, "dislike")).Dispose();
        Assert.NotNull((await factory.StatsAsync(video))?.ChangedAt);
    }

    /// <summary>All three endpoints answer 404 <c>video-not-public</c> for the video, and no counter row appears.</summary>
    private async Task AssertNotPublicAsync(Guid video)
    {
        var viewer = Viewer.New();
        using var client = factory.CreateClient();

        using var put = await client.PutReactionAsync(viewer, video, "like");
        using var delete = await client.DeleteReactionAsync(viewer, video);
        using var me = await client.GetMeAsync(viewer, video);

        foreach (var response in new[] { put, delete, me })
        {
            await AssertProblemAsync(response, HttpStatusCode.NotFound, "urn:newstore:problem:video-not-public");
        }

        Assert.Null(await factory.StatsAsync(video));
        Assert.Empty(await factory.ReactionsAsync(video));
    }

    private static async Task AssertProblemAsync(HttpResponseMessage response, HttpStatusCode status, string type)
    {
        Assert.Equal(status, response.StatusCode);
        Assert.Equal("application/problem+json", response.Content.Headers.ContentType?.MediaType);
        Assert.Equal(type, (await response.Content.ReadFromJsonAsync<ProblemDto>(Ct))?.Type);
    }

    private async Task<(long Likes, long Dislikes)> LikesAndDislikesAsync(Guid video) =>
        await factory.StatsAsync(video) is { } stats ? (stats.Likes, stats.Dislikes) : (0, 0);

    /// <summary>The day's rows added up: a run that crosses midnight UTC splits a test's changes over two days.</summary>
    private async Task<(long Likes, long Dislikes)> DailyLikesAndDislikesAsync(Guid video)
    {
        var days = await factory.DailyStatsAsync(video);
        return (days.Sum(d => d.Likes), days.Sum(d => d.Dislikes));
    }

    /// <summary>
    /// Holds a user's <c>reactions</c> row with <c>SELECT … FOR UPDATE</c>, in a transaction on a connection of its own, until it is
    /// disposed, which rolls the transaction back. A request's upsert of that row waits for it.
    /// </summary>
    private sealed class RowLock(AsyncServiceScope scope, CommunityDbContext db, IDbContextTransaction transaction) : IAsyncDisposable
    {
        public static async Task<RowLock> TakeAsync(CommunityAppFactory factory, Guid userId, Guid videoId)
        {
            var scope = factory.Services.CreateAsyncScope();
            var db = scope.ServiceProvider.GetRequiredService<CommunityDbContext>();
            var transaction = await db.Database.BeginTransactionAsync(Ct);
            await db.Database.ExecuteSqlAsync(
                $"SELECT 1 FROM reactions WHERE user_id = {userId} AND video_id = {videoId} FOR UPDATE", Ct);
            return new RowLock(scope, db, transaction);
        }

        /// <summary>
        /// Returns once every one of <paramref name="requests"/> waits in its upsert, and fails if one answers first. The first waits
        /// for this transaction; the second waits behind the first, so <c>pg_blocking_pids(pid)</c>, which lists the sessions that
        /// block <c>pid</c>, names the first one for it. Only this transaction holds the row, so an upsert blocked by anyone is
        /// waiting for it. This session's transaction stays open, and PostgreSQL keeps one snapshot of the activity statistics per
        /// transaction, so each look clears it first, as Payments' tests do.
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
                    WHERE datname = current_database() AND cardinality(pg_blocking_pids(pid)) > 0 AND query LIKE '%INSERT INTO reactions%'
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
