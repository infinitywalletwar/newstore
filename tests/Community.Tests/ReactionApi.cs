using System.Net.Http.Headers;
using System.Net.Http.Json;

using Microsoft.EntityFrameworkCore;

using NewStore.Community.Reactions;
using NewStore.Community.Stats;

namespace NewStore.Community.Tests;

/// <summary>A signed-in user: a new <c>sub</c> and a token for it, client <c>gateway</c> and audience <c>community</c>.</summary>
internal sealed record Viewer(Guid Id, string Token)
{
    public static Viewer New()
    {
        var id = Guid.NewGuid();
        return new Viewer(id, TestTokens.User(id, "community"));
    }
}

/// <summary><c>GET /videos/{id}/me</c>. <c>Subscribed</c> is nullable so that an answer without the field reads as null, not false.</summary>
internal sealed record MeDto(string? Reaction, bool? Subscribed);

internal sealed record ProblemDto(string? Type, int Status);

/// <summary>The reaction endpoints and the rows behind them, as the tests use them.</summary>
internal static class ReactionApi
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    public static Task<HttpResponseMessage> PutReactionAsync(this HttpClient client, Viewer? viewer, Guid videoId, string value) =>
        client.SendAsync(Request(HttpMethod.Put, $"/videos/{videoId}/reaction", viewer, JsonContent.Create(new { value })), Ct);

    public static Task<HttpResponseMessage> DeleteReactionAsync(this HttpClient client, Viewer viewer, Guid videoId) =>
        client.SendAsync(Request(HttpMethod.Delete, $"/videos/{videoId}/reaction", viewer), Ct);

    public static Task<HttpResponseMessage> GetMeAsync(this HttpClient client, Viewer viewer, Guid videoId) =>
        client.SendAsync(Request(HttpMethod.Get, $"/videos/{videoId}/me", viewer), Ct);

    /// <summary>The user's reaction as <c>GET /videos/{id}/me</c> answers it; the answer must be 200.</summary>
    public static async Task<string?> MyReactionAsync(this HttpClient client, Viewer viewer, Guid videoId)
    {
        using var response = await client.GetMeAsync(viewer, videoId);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        return (await response.Content.ReadFromJsonAsync<MeDto>(Ct))!.Reaction;
    }

    /// <summary>The video's row in <c>video_stats</c>, or null before its first change.</summary>
    public static Task<VideoStatsRow?> StatsAsync(this CommunityAppFactory factory, Guid videoId) =>
        factory.QueryAsync(db => db.VideoStats.AsNoTracking().SingleOrDefaultAsync(s => s.VideoId == videoId, Ct));

    /// <summary>The video's rows in <c>video_daily_stats</c>, one per UTC day with a change.</summary>
    public static Task<List<VideoDailyStats>> DailyStatsAsync(this CommunityAppFactory factory, Guid videoId) =>
        factory.QueryAsync(db => db.VideoDailyStats.AsNoTracking().Where(d => d.VideoId == videoId).ToListAsync(Ct));

    /// <summary>The video's rows in <c>reactions</c>.</summary>
    public static Task<List<Reaction>> ReactionsAsync(this CommunityAppFactory factory, Guid videoId) =>
        factory.QueryAsync(db => db.Reactions.AsNoTracking().Where(r => r.VideoId == videoId).ToListAsync(Ct));

    /// <summary>A request with the viewer's token, or none for a null viewer.</summary>
    public static HttpRequestMessage Request(HttpMethod method, string url, Viewer? viewer, HttpContent? content = null) =>
        new(method, url)
        {
            Headers = { Authorization = viewer is null ? null : new AuthenticationHeaderValue("Bearer", viewer.Token) },
            Content = content,
        };
}
