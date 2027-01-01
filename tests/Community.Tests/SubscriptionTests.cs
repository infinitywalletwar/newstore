using System.Diagnostics;

using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace NewStore.Community.Tests;

/// <summary>
/// Following a channel: the subscriber counter moves by the difference the write made, in the transaction that writes the row, and
/// a user follows at most 1,000 channels. Every test makes its own channels and users, so it sees only its own rows.
/// </summary>
public sealed class SubscriptionTests(CommunityAppFactory factory) : IClassFixture<CommunityAppFactory>
{
    private const string FailingTrigger =
        """
        CREATE FUNCTION test_channel_days() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN RAISE EXCEPTION 'the day''s counter fails (a test trigger)'; END $$;
        CREATE TRIGGER test_channel_days BEFORE INSERT OR UPDATE ON channel_daily_stats FOR EACH ROW EXECUTE FUNCTION test_channel_days();
        """;

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public async Task Subscribing_counts_once()
    {
        var channel = await factory.ChannelAsync();
        var viewer = Viewer.New();
        using var client = factory.CreateClient();

        using var response = await client.PutSubscriptionAsync(viewer, channel);

        Assert.Equal(HttpStatusCode.NoContent, response.StatusCode);
        var stats = await factory.ChannelStatsAsync(channel);
        Assert.Equal(1, stats?.Subscribers);
        Assert.NotNull(stats?.ChangedAt);
        Assert.Equal((1L, 0L), await factory.ChannelDaysAsync(channel));
        Assert.Equal([viewer.Id], await factory.FollowersAsync(channel));
    }

    [Fact]
    public async Task Subscribing_twice_changes_nothing()
    {
        var channel = await factory.ChannelAsync();
        var viewer = Viewer.New();
        using var client = factory.CreateClient();
        using var first = await client.PutSubscriptionAsync(viewer, channel);
        // What the publishing pass does once it has sent the stats: nothing left to publish. The second call must not mark it again.
        await factory.QueryAsync(db =>
            db.Database.ExecuteSqlAsync($"UPDATE channel_stats SET changed_at = NULL WHERE channel_id = {channel}", Ct));

        using var second = await client.PutSubscriptionAsync(viewer, channel);

        Assert.Equal((HttpStatusCode.NoContent, HttpStatusCode.NoContent), (first.StatusCode, second.StatusCode));
        var stats = await factory.ChannelStatsAsync(channel);
        Assert.Equal(1, stats?.Subscribers);
        Assert.Null(stats?.ChangedAt);
        Assert.Equal((1L, 0L), await factory.ChannelDaysAsync(channel));
        Assert.Single(await factory.FollowersAsync(channel));
    }

    [Fact]
    public async Task Unsubscribing_lowers_the_count_and_the_days_lost()
    {
        var channel = await factory.ChannelAsync();
        var (stays, leaves) = (Viewer.New(), Viewer.New());
        using var client = factory.CreateClient();
        (await client.PutSubscriptionAsync(stays, channel)).Dispose();
        (await client.PutSubscriptionAsync(leaves, channel)).Dispose();

        using var response = await client.DeleteSubscriptionAsync(leaves, channel);

        Assert.Equal(HttpStatusCode.NoContent, response.StatusCode);
        Assert.Equal(1, (await factory.ChannelStatsAsync(channel))?.Subscribers);
        Assert.Equal((2L, 1L), await factory.ChannelDaysAsync(channel));
        Assert.Equal([stays.Id], await factory.FollowersAsync(channel));
    }

    [Fact]
    public async Task Unsubscribing_without_a_subscription_changes_nothing()
    {
        var channel = await factory.ChannelAsync();
        using var client = factory.CreateClient();

        using var response = await client.DeleteSubscriptionAsync(Viewer.New(), channel);

        Assert.Equal(HttpStatusCode.NoContent, response.StatusCode);
        Assert.Null(await factory.ChannelStatsAsync(channel));
        Assert.Equal((0L, 0L), await factory.ChannelDaysAsync(channel));
    }

    [Fact]
    public async Task A_creator_cannot_subscribe_to_their_own_channel()
    {
        var creator = Viewer.New();
        var channel = await factory.ChannelAsync(ownerId: creator.Id);
        using var client = factory.CreateClient();

        using var response = await client.PutSubscriptionAsync(creator, channel);

        await SubscriptionApi.AssertProblemAsync(response, HttpStatusCode.Conflict, "own-channel");
        Assert.Null(await factory.ChannelStatsAsync(channel));
        Assert.Empty(await factory.FollowersAsync(channel));
    }

    [Fact]
    public async Task An_unknown_channel_is_404()
    {
        // A subscription can arrive before the channel's snapshot does: Community has not heard of the channel, and the answer is not
        // a 500. An id that is not a GUID gets the same answer.
        var unknown = Guid.NewGuid();
        var viewer = Viewer.New();
        using var client = factory.CreateClient();

        using var response = await client.PutSubscriptionAsync(viewer, unknown);
        using var malformed = await client.SendAsync(ReactionApi.Request(HttpMethod.Put, "/channels/nope/subscription", viewer), Ct);

        await SubscriptionApi.AssertProblemAsync(response, HttpStatusCode.NotFound, "not-found");
        await SubscriptionApi.AssertProblemAsync(malformed, HttpStatusCode.NotFound, "not-found");
        Assert.Null(await factory.ChannelStatsAsync(unknown));
        Assert.Equal(0, await factory.FollowingCountAsync(viewer.Id));
    }

    [Fact]
    public async Task Two_hundred_users_subscribe_at_once()
    {
        const int Users = 200;
        var channel = await factory.ChannelAsync();
        var viewers = Enumerable.Range(0, Users).Select(_ => Viewer.New()).ToArray();
        using var client = factory.CreateClient();

        var wall = Stopwatch.StartNew();
        var answers = await Task.WhenAll(viewers.Select(async viewer =>
        {
            using var response = await client.PutSubscriptionAsync(viewer, channel);
            return response.StatusCode;
        }));
        wall.Stop();

        TestContext.Current.TestOutputHelper?.WriteLine($"{Users} subscriptions to one channel in {wall.ElapsedMilliseconds} ms");
        Assert.All(answers, status => Assert.Equal(HttpStatusCode.NoContent, status));
        Assert.Equal(Users, (await factory.ChannelStatsAsync(channel))?.Subscribers);
        Assert.Equal(((long)Users, 0L), await factory.ChannelDaysAsync(channel));
        Assert.Equal(Users, (await factory.FollowersAsync(channel)).Count);
    }

    [Fact]
    public async Task The_thousand_and_first_subscription_is_refused()
    {
        var viewer = Viewer.New();
        await factory.FollowManyAsync(viewer.Id, 999);
        var (thousandth, oneMore) = (await factory.ChannelAsync(), await factory.ChannelAsync());
        using var client = factory.CreateClient();

        using var accepted = await client.PutSubscriptionAsync(viewer, thousandth);
        using var refused = await client.PutSubscriptionAsync(viewer, oneMore);
        // At the limit, a channel the user already follows is still the state they asked for.
        using var again = await client.PutSubscriptionAsync(viewer, thousandth);

        Assert.Equal(HttpStatusCode.NoContent, accepted.StatusCode);
        await SubscriptionApi.AssertProblemAsync(refused, HttpStatusCode.Conflict, "subscription-limit");
        Assert.Equal(HttpStatusCode.NoContent, again.StatusCode);
        Assert.Equal(1_000, await factory.FollowingCountAsync(viewer.Id));
        Assert.Null(await factory.ChannelStatsAsync(oneMore));
        Assert.Equal(1, (await factory.ChannelStatsAsync(thousandth))?.Subscribers);
    }

    [Fact]
    public async Task Two_subscriptions_at_999_take_the_last_place_once()
    {
        // One user, two tabs, two different channels, at 999. The test lets both requests count the user's rows and holds both
        // before they write: SHARE mode lets a SELECT through and stops an INSERT. Each request saw 999 when it counted, so a limit
        // that only counted would let both in.
        var viewer = Viewer.New();
        await factory.FollowManyAsync(viewer.Id, 999);
        var (first, second) = (await factory.ChannelAsync(), await factory.ChannelAsync());
        using var client = factory.CreateClient();

        Task<HttpResponseMessage>[] requests;
        await using (var scope = factory.Services.CreateAsyncScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<CommunityDbContext>();
            await using var transaction = await db.Database.BeginTransactionAsync(Ct);
            await db.Database.ExecuteSqlRawAsync("LOCK TABLE subscriptions IN SHARE MODE", Ct);
            requests = [client.PutSubscriptionAsync(viewer, first), client.PutSubscriptionAsync(viewer, second)];
            await WaitUntilBlockedAsync(db, requests);
        }

        var answers = await Task.WhenAll(requests);
        var statuses = answers.Select(a => a.StatusCode).Order().ToArray();
        Array.ForEach(answers, answer => answer.Dispose());
        Assert.Equal([HttpStatusCode.NoContent, HttpStatusCode.Conflict], statuses);
        Assert.Equal(1_000, await factory.FollowingCountAsync(viewer.Id));
    }

    [Fact]
    public async Task My_subscriptions_are_sorted_by_name()
    {
        var viewer = Viewer.New();
        var charlie = await factory.ChannelAsync(name: "Charlie");
        var alpha = await factory.ChannelAsync(name: "Alpha", avatarPath: "avatars/alpha.jpg");
        var bravo = await factory.ChannelAsync(name: "Bravo");
        await factory.ChannelAsync(name: "Aardvark");
        using var client = factory.CreateClient();
        foreach (var channel in new[] { charlie, alpha, bravo })
        {
            (await client.PutSubscriptionAsync(viewer, channel)).Dispose();
        }

        var mine = await client.MySubscriptionsAsync(viewer);

        Assert.Equal([alpha, bravo, charlie], mine.Select(c => c.ChannelId));
        Assert.Equal(["Alpha", "Bravo", "Charlie"], mine.Select(c => c.Name));
        Assert.Equal(("avatars/alpha.jpg", (string?)null), (mine[0].AvatarPath, mine[1].AvatarPath));
        var slugs = await factory.QueryAsync(db =>
            db.Channels.Where(c => c.ChannelId == alpha || c.ChannelId == bravo || c.ChannelId == charlie)
                .ToDictionaryAsync(c => c.ChannelId, c => c.Slug, Ct));
        Assert.All(mine, c => Assert.Equal(slugs[c.ChannelId], c.Slug));
    }

    [Fact]
    public async Task The_video_page_says_whether_I_follow_its_channel()
    {
        var channel = await factory.ChannelAsync();
        var video = await factory.VideoAsync(channel, DateTimeOffset.UtcNow);
        var viewer = Viewer.New();
        using var client = factory.CreateClient();

        var before = await client.MeAsync(viewer, video);
        (await client.PutSubscriptionAsync(viewer, channel)).Dispose();
        var following = await client.MeAsync(viewer, video);
        (await client.DeleteSubscriptionAsync(viewer, channel)).Dispose();
        var after = await client.MeAsync(viewer, video);

        Assert.Equal((false, true, false), (before.Subscribed, following.Subscribed, after.Subscribed));
    }

    [Fact]
    public async Task The_owner_and_a_video_without_its_channel_are_not_following()
    {
        // The owner cannot subscribe, so their own video says false. A video whose channel's snapshot has not arrived yet is still a
        // public video: 200, and false, because no subscription can name a channel Community does not hold.
        var creator = Viewer.New();
        var own = await factory.VideoAsync(await factory.ChannelAsync(ownerId: creator.Id), DateTimeOffset.UtcNow);
        var orphan = await factory.VideoAsync(Guid.NewGuid(), DateTimeOffset.UtcNow);
        using var client = factory.CreateClient();

        Assert.Equal(new MeDto(null, false), await client.MeAsync(creator, own));
        Assert.Equal(new MeDto(null, false), await client.MeAsync(Viewer.New(), orphan));
    }

    [Fact]
    public async Task A_subscription_whose_last_write_fails_leaves_nothing()
    {
        // The day's counter is the last statement of both writes. A trigger that fails it, after the row and the total were written,
        // must leave both as they were: without the transaction they would stay.
        var channel = await factory.ChannelAsync();
        var (fails, stays) = (Viewer.New(), Viewer.New());
        using var client = factory.CreateClient();
        (await client.PutSubscriptionAsync(stays, channel)).Dispose();

        await factory.QueryAsync(db => db.Database.ExecuteSqlRawAsync(FailingTrigger, Ct));
        try
        {
            using var subscribe = await client.PutSubscriptionAsync(fails, channel);
            using var unsubscribe = await client.DeleteSubscriptionAsync(stays, channel);
            Assert.Equal((HttpStatusCode.InternalServerError, HttpStatusCode.InternalServerError), (subscribe.StatusCode, unsubscribe.StatusCode));
        }
        finally
        {
            await factory.QueryAsync(db => db.Database.ExecuteSqlRawAsync(
                "DROP TRIGGER test_channel_days ON channel_daily_stats; DROP FUNCTION test_channel_days();", Ct));
        }

        Assert.Equal([stays.Id], await factory.FollowersAsync(channel));
        Assert.Equal(1, (await factory.ChannelStatsAsync(channel))?.Subscribers);
        Assert.Equal((1L, 0L), await factory.ChannelDaysAsync(channel));
    }

    [Fact]
    public async Task Subscriptions_and_the_feed_need_a_signed_in_user()
    {
        var channel = await factory.ChannelAsync();
        using var client = factory.CreateClient();

        using var put = await client.PutSubscriptionAsync(null, channel);
        using var delete = await client.DeleteSubscriptionAsync(null, channel);
        using var mine = await client.GetAsync("/me/subscriptions", Ct);
        using var feed = await client.GetFeedAsync(null);

        Assert.All(new[] { put, delete, mine, feed }, r => Assert.Equal(HttpStatusCode.Unauthorized, r.StatusCode));
        Assert.Null(await factory.ChannelStatsAsync(channel));
    }

    /// <summary>
    /// Returns once every one of <paramref name="requests"/> waits for a lock, and fails if one answers first. The test's
    /// transaction stays open, and PostgreSQL keeps one snapshot of the activity statistics per transaction, so each look clears it
    /// first, as <c>ReactionTests</c> does.
    /// </summary>
    private static async Task WaitUntilBlockedAsync(CommunityDbContext db, Task<HttpResponseMessage>[] requests)
    {
        var deadline = DateTime.UtcNow.AddSeconds(30);
        while (true)
        {
            Assert.DoesNotContain(requests, request => request.IsCompleted);
            await db.Database.ExecuteSqlRawAsync("SELECT pg_stat_clear_snapshot()", Ct);
            var waiting = await db.Database.SqlQuery<int>(
                $"""
                SELECT count(*)::int AS "Value" FROM pg_stat_activity
                WHERE datname = current_database() AND cardinality(pg_blocking_pids(pid)) > 0
                """).SingleAsync(Ct);
            if (waiting == requests.Length)
            {
                return;
            }

            Assert.True(DateTime.UtcNow < deadline, $"{waiting} of {requests.Length} requests waited for a lock within 30 seconds.");
            await Task.Delay(TimeSpan.FromMilliseconds(10), Ct);
        }
    }
}
