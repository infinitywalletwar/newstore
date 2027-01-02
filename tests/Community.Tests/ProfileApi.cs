using System.Net.Http.Json;
using System.Security.Claims;
using System.Text.Json;

using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

using NewStore.Community.Profiles;

namespace NewStore.Community.Tests;

internal sealed record ProfileChannelDto(Guid Id, string Slug, string Name);

/// <summary><c>GET</c> and <c>PATCH /me/profile</c>.</summary>
internal sealed record ProfileDto(Guid UserId, string DisplayName, string? AvatarPath, ProfileChannelDto? Channel);

/// <summary>
/// The profile endpoints, <see cref="ProfileWriter"/>, <see cref="AuthorResolver"/> and the rows behind them, as the tests use them.
/// </summary>
internal static class ProfileApi
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    /// <summary>A signed-in user whose token carries <c>preferred_username</c>, as Keycloak's does.</summary>
    public static Viewer NamedViewer(string preferredUsername, Guid? id = null)
    {
        var userId = id ?? Guid.NewGuid();
        return new Viewer(userId, TestTokens.User(userId, "community", preferredUsername: preferredUsername));
    }

    public static Task<HttpResponseMessage> GetProfileAsync(this HttpClient client, Viewer? viewer) =>
        client.SendAsync(ReactionApi.Request(HttpMethod.Get, "/me/profile", viewer), Ct);

    public static Task<HttpResponseMessage> PatchProfileAsync(this HttpClient client, Viewer? viewer, string? displayName) =>
        client.SendAsync(ReactionApi.Request(HttpMethod.Patch, "/me/profile", viewer, JsonContent.Create(new { displayName })), Ct);

    /// <summary><c>GET /me/profile</c>; the answer must be 200.</summary>
    public static async Task<ProfileDto> ProfileAsync(this HttpClient client, Viewer viewer)
    {
        using var response = await client.GetProfileAsync(viewer);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        return (await response.Content.ReadFromJsonAsync<ProfileDto>(Ct))!;
    }

    /// <summary><c>PATCH /me/profile</c>; the answer must be 200.</summary>
    public static async Task<ProfileDto> RenameAsync(this HttpClient client, Viewer viewer, string displayName)
    {
        using var response = await client.PatchProfileAsync(viewer, displayName);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        return (await response.Content.ReadFromJsonAsync<ProfileDto>(Ct))!;
    }

    /// <summary>A 400 <c>validation</c> problem whose errors name <c>displayName</c>.</summary>
    public static async Task AssertNameProblemAsync(HttpResponseMessage response)
    {
        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        Assert.Equal("application/problem+json", response.Content.Headers.ContentType?.MediaType);
        var problem = await response.Content.ReadFromJsonAsync<JsonElement>(Ct);
        Assert.Equal("urn:newstore:problem:validation", problem.GetProperty("type").GetString());
        Assert.True(problem.GetProperty("errors").TryGetProperty("displayName", out _), "The errors must name displayName.");
    }

    /// <summary>The user's row in <c>profiles</c>, or null when none was written.</summary>
    public static Task<Profile?> ProfileRowAsync(this CommunityAppFactory factory, Guid userId) =>
        factory.QueryAsync(db => db.Profiles.AsNoTracking().SingleOrDefaultAsync(p => p.UserId == userId, Ct));

    /// <summary>
    /// <see cref="ProfileWriter.EnsureAsync"/> in a scope of its own, as a write that shows its author calls it, for a user whose
    /// token has these claims.
    /// </summary>
    public static async Task EnsureAsync(this CommunityAppFactory factory, Guid userId, string? preferredUsername)
    {
        await using var scope = factory.Services.CreateAsyncScope();
        var writer = scope.ServiceProvider.GetRequiredService<ProfileWriter>();
        await writer.EnsureAsync(Principal(userId, preferredUsername), DateTimeOffset.UtcNow, Ct);
    }

    /// <summary><see cref="AuthorResolver.ResolveAsync"/> on a context of its own.</summary>
    public static Task<IReadOnlyDictionary<Guid, Author>> AuthorsAsync(this CommunityAppFactory factory, params Guid[] userIds) =>
        factory.QueryAsync(db => AuthorResolver.ResolveAsync(db, userIds, Ct));

    /// <summary>The channel's slug in Community's copy.</summary>
    public static Task<string> SlugAsync(this CommunityAppFactory factory, Guid channelId) =>
        factory.QueryAsync(db => db.Channels.Where(c => c.ChannelId == channelId).Select(c => c.Slug).SingleAsync(Ct));

    /// <summary>The user as the app sees a validated token: claims under their JWT names (<c>MapInboundClaims = false</c>).</summary>
    private static ClaimsPrincipal Principal(Guid userId, string? preferredUsername)
    {
        List<Claim> claims = [new("sub", userId.ToString())];
        if (preferredUsername is not null)
        {
            claims.Add(new Claim("preferred_username", preferredUsername));
        }

        return new ClaimsPrincipal(new ClaimsIdentity(claims, authenticationType: "test"));
    }
}
