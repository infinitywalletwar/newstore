using System.Net.Http.Json;

using Microsoft.EntityFrameworkCore;

using NewStore.Community.Stats;
using NewStore.Community.Videos;

namespace NewStore.Community.Tests;

internal sealed record SubscribedChannelDto(Guid ChannelId, string Slug, string Name, string? AvatarPath);

internal sealed record MySubscriptionsDto(List<SubscribedChannelDto> Items);

internal sealed record FeedPageDto(List<Guid> Items, string? NextCursor);

/// <summary>
/// The subscription and feed endpoints, and the rows behind them, as the tests use them. Channels and videos are written straight
/// into Community's copy, as the snapshot handlers write them: those handlers have their own tests (<see cref="SnapshotHandlerTests"/>),
/// and a feed needs dozens of videos, or 50,000, at once.
/// </summary>
internal static class SubscriptionApi
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    public static Task<HttpResponseMessage> PutSubscriptionAsync(this HttpClient client, Viewer? viewer, Guid channelId) =>
        client.SendAsync(ReactionApi.Request(HttpMethod.Put, $"/channels/{channelId}/subscription", viewer), Ct);

    public static Task<HttpResponseMessage> DeleteSubscriptionAsync(this HttpClient client, Viewer? viewer, Guid channelId) =>
        client.SendAsync(ReactionApi.Request(HttpMethod.Delete, $"/channels/{channelId}/subscription", viewer), Ct);

    /// <summary><c>GET /me/subscriptions</c>; the answer must be 200.</summary>
    public static async Task<List<SubscribedChannelDto>> MySubscriptionsAsync(this HttpClient client, Viewer viewer)
    {
        using var response = await client.SendAsync(ReactionApi.Request(HttpMethod.Get, "/me/subscriptions", viewer), Ct);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        return (await response.Content.ReadFromJsonAsync<MySubscriptionsDto>(Ct))!.Items;
    }

    public static Task<HttpResponseMessage> GetFeedAsync(this HttpClient client, Viewer? viewer, string? cursor = null, string? limit = null)
    {
        var query = string.Join('&', new[] { ("cursor", cursor), ("limit", limit) }
            .Where(p => p.Item2 is not null)
            .Select(p => $"{p.Item1}={Uri.EscapeDataString(p.Item2!)}"));
        return client.SendAsync(ReactionApi.Request(HttpMethod.Get, $"/me/feed?{query}", viewer), Ct);
    }

    /// <summary>One page of <c>GET /me/feed</c>; the answer must be 200.</summary>
    public static async Task<FeedPageDto> FeedPageAsync(this HttpClient client, Viewer viewer, string? cursor = null, int? limit = null)
    {
        using var response = await client.GetFeedAsync(viewer, cursor, limit?.ToString(System.Globalization.CultureInfo.InvariantCulture));
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        return (await response.Content.ReadFromJsonAsync<FeedPageDto>(Ct))!;
    }

    /// <summary><c>GET /videos/{id}/me</c>; the answer must be 200.</summary>
    public static async Task<MeDto> MeAsync(this HttpClient client, Viewer viewer, Guid videoId)
    {
        using var response = await client.GetMeAsync(viewer, videoId);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        return (await response.Content.ReadFromJsonAsync<MeDto>(Ct))!;
    }

    /// <summary>A channel in Community's copy, owned by <paramref name="ownerId"/> or by a user of its own.</summary>
    public static async Task<Guid> ChannelAsync(
        this CommunityAppFactory factory, Guid? ownerId = null, string name = "A channel", string? avatarPath = null)
    {
        var channel = new Channel
        {
            ChannelId = Guid.NewGuid(),
            OwnerId = ownerId ?? Guid.NewGuid(),
            Slug = $"channel-{Guid.NewGuid():N}",
            Name = name,
            AvatarPath = avatarPath,
            Version = 1,
        };
        await factory.QueryAsync(db =>
        {
            db.Channels.Add(channel);
            return db.SaveChangesAsync(Ct);
        });
        return channel.ChannelId;
    }

    /// <summary>
    /// Videos of a channel in Community's copy, one per publish time, public unless the test says otherwise; returns their ids in
    /// the same order. The time is stored as given, whatever the status, as the snapshot handler stores a snapshot's: a draft has
    /// none (Catalog sets it when it publishes), a removed video keeps its own.
    /// </summary>
    public static async Task<List<Guid>> VideosAsync(
        this CommunityAppFactory factory, Guid channelId, IEnumerable<DateTimeOffset?> publishedAt, string status = "Published",
        string visibility = "Public")
    {
        var videos = publishedAt.Select(at => new Video
        {
            VideoId = Guid.NewGuid(),
            ChannelId = channelId,
            CreatorId = Guid.NewGuid(),
            Title = "A video",
            DurationSeconds = 60,
            Status = status,
            Visibility = visibility,
            CommentsEnabled = true,
            PublishedAt = at,
            Version = 1,
        }).ToList();
        await factory.QueryAsync(db =>
        {
            db.Videos.AddRange(videos);
            return db.SaveChangesAsync(Ct);
        });
        return [.. videos.Select(v => v.VideoId)];
    }

    public static async Task<Guid> VideoAsync(
        this CommunityAppFactory factory, Guid channelId, DateTimeOffset? publishedAt, string status = "Published",
        string visibility = "Public") =>
        (await factory.VideosAsync(channelId, [publishedAt], status, visibility))[0];

    /// <summary>The channel's row in <c>channel_stats</c>, or null before its first change.</summary>
    public static Task<ChannelStatsRow?> ChannelStatsAsync(this CommunityAppFactory factory, Guid channelId) =>
        factory.QueryAsync(db => db.ChannelStats.AsNoTracking().SingleOrDefaultAsync(s => s.ChannelId == channelId, Ct));

    /// <summary>The channel's rows in <c>channel_daily_stats</c> added up: a run that crosses midnight UTC splits them over two days.</summary>
    public static async Task<(long Gained, long Lost)> ChannelDaysAsync(this CommunityAppFactory factory, Guid channelId)
    {
        var days = await factory.QueryAsync(db =>
            db.ChannelDailyStats.AsNoTracking().Where(d => d.ChannelId == channelId).ToListAsync(Ct));
        return (days.Sum(d => d.SubscribersGained), days.Sum(d => d.SubscribersLost));
    }

    /// <summary>The users who follow the channel, from <c>subscriptions</c>.</summary>
    public static Task<List<Guid>> FollowersAsync(this CommunityAppFactory factory, Guid channelId) =>
        factory.QueryAsync(db =>
            db.Subscriptions.AsNoTracking().Where(s => s.ChannelId == channelId).Select(s => s.UserId).ToListAsync(Ct));

    /// <summary>How many channels the user follows, from <c>subscriptions</c>.</summary>
    public static Task<int> FollowingCountAsync(this CommunityAppFactory factory, Guid userId) =>
        factory.QueryAsync(db => db.Subscriptions.CountAsync(s => s.UserId == userId, Ct));

    /// <summary>
    /// Makes the user follow <paramref name="count"/> channels that exist only in <c>subscriptions</c>, in one statement: the limit
    /// counts rows, and these need no channel and move no counter.
    /// </summary>
    public static Task FollowManyAsync(this CommunityAppFactory factory, Guid userId, int count) =>
        factory.QueryAsync(db => db.Database.ExecuteSqlAsync(
            $"""
            INSERT INTO subscriptions (user_id, channel_id, created_at)
            SELECT {userId}, gen_random_uuid(), now() FROM generate_series(1, {count})
            """,
            Ct));

    public static async Task AssertProblemAsync(HttpResponseMessage response, HttpStatusCode status, string slug)
    {
        Assert.Equal(status, response.StatusCode);
        Assert.Equal("application/problem+json", response.Content.Headers.ContentType?.MediaType);
        Assert.Equal($"urn:newstore:problem:{slug}", (await response.Content.ReadFromJsonAsync<ProblemDto>(Ct))?.Type);
    }
}
