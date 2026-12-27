using System.Security.Cryptography;

using Microsoft.Extensions.DependencyInjection;

using StackExchange.Redis;

namespace NewStore.Community.Tests;

/// <summary>The view call and the Redis keys behind it, as the tests use them. The key names are the brief's, written out here.</summary>
internal static class ViewApi
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    /// <summary>A viewer key as the gateway makes one (A11): 32 lower-case hex characters.</summary>
    public static string NewKey() => Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(16));

    /// <summary>
    /// <c>POST /videos/{id}/views</c>, with the viewer's token when there is one and <c>X-Viewer-Key</c> when a key is given. The
    /// header goes on without validation, so a test can send a key the server must refuse.
    /// </summary>
    public static Task<HttpResponseMessage> PostViewAsync(this HttpClient client, Guid videoId, Viewer? viewer = null, string? key = null)
    {
        var request = ReactionApi.Request(HttpMethod.Post, $"/videos/{videoId}/views", viewer);
        if (key is not null)
        {
            request.Headers.TryAddWithoutValidation("X-Viewer-Key", key);
        }

        return client.SendAsync(request, Ct);
    }

    /// <summary>The answer every view call gets: 202 with no body.</summary>
    public static async Task AssertAcceptedAsync(this HttpResponseMessage response)
    {
        Assert.Equal(HttpStatusCode.Accepted, response.StatusCode);
        Assert.Equal("", await response.Content.ReadAsStringAsync(Ct));
    }

    /// <summary>The app's own Redis connection.</summary>
    public static IDatabase Redis(this CommunityAppFactory factory) =>
        factory.Services.GetRequiredService<IConnectionMultiplexer>().GetDatabase();

    /// <summary>The viewer's memory of the video: <c>view:{video}:{viewer}</c>.</summary>
    public static RedisKey MemoryKey(Guid videoId, string viewer) => $"view:{videoId}:{viewer}";

    /// <summary>The video's count in <c>views:pending</c>, or null when it has none.</summary>
    public static async Task<long?> PendingAsync(this CommunityAppFactory factory, Guid videoId)
    {
        var value = await factory.Redis().HashGetAsync("views:pending", videoId.ToString());
        return value.IsNull ? null : (long)value;
    }
}
