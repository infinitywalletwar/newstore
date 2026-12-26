using System.Net.Http.Json;

using Microsoft.EntityFrameworkCore;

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

        // Two tabs: a like and a dislike sent together, 50 times. The row ends as whichever committed last, and the counters must
        // say the same thing after every round.
        for (var round = 0; round < 50; round++)
        {
            var answers = await Task.WhenAll(
                client.PutReactionAsync(viewer, video, "like"), client.PutReactionAsync(viewer, video, "dislike"));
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
        var viewer = Viewer.New();
        using var client = factory.CreateClient();
        (await client.PutReactionAsync(viewer, video, "like")).Dispose();

        // Twenty takebacks of one like at once: only the one that deleted the row may lower the count.
        var answers = await Task.WhenAll(Enumerable.Range(0, 20).Select(_ => client.DeleteReactionAsync(viewer, video)));

        Assert.All(answers, answer => Assert.Equal(HttpStatusCode.NoContent, answer.StatusCode));
        Array.ForEach(answers, answer => answer.Dispose());
        Assert.Equal((0L, 0L), await LikesAndDislikesAsync(video));
        Assert.Empty(await factory.ReactionsAsync(video));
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
}
