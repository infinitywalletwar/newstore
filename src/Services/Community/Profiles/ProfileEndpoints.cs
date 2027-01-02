using System.Security.Claims;

using Microsoft.EntityFrameworkCore;

using NewStore.ServiceDefaults.Security;

namespace NewStore.Community.Profiles;

/// <summary>The body of <c>PATCH /me/profile</c>.</summary>
public sealed record ProfileRequest(string? DisplayName);

/// <summary>The user's channel, as their profile lists it.</summary>
public sealed record ProfileChannel(Guid Id, string Slug, string Name);

/// <summary>
/// The signed-in user's profile. <c>DisplayName</c> is the profile's own name, or the default while there is no row;
/// <c>Channel</c> is the channel Community holds that they own, or null. Where the user has a channel, others see its name, not
/// this one (<see cref="AuthorResolver"/>).
/// </summary>
public sealed record ProfileResponse(Guid UserId, string DisplayName, string? AvatarPath, ProfileChannel? Channel);

public static class ProfileEndpoints
{
    public static IEndpointRouteBuilder MapProfileEndpoints(this IEndpointRouteBuilder routes)
    {
        var me = routes.MapGroup("/me").RequireAuthorization(Policies.SignedIn);
        me.MapGet("/profile", GetAsync);
        me.MapPatch("/profile", PatchAsync);
        return routes;
    }

    /// <summary>A read only: a user without a row sees the default name, and nothing is written.</summary>
    private static async Task<IResult> GetAsync(ClaimsPrincipal user, CommunityDbContext db, CancellationToken ct) =>
        Results.Ok(await ReadAsync(user, db, ct));

    private static async Task<IResult> PatchAsync(
        ProfileRequest request, ClaimsPrincipal user, ProfileWriter writer, CommunityDbContext db, TimeProvider time,
        CancellationToken ct)
    {
        if (Profile.ChosenName(request.DisplayName) is not { } name)
        {
            return Problems.Validation(new()
            {
                ["displayName"] =
                [
                    $"displayName must be 1 to {Profile.MaxNameLength} characters once trimmed, without control or direction characters.",
                ],
            });
        }

        await writer.RenameAsync(user.UserId(), name, time.GetUtcNow(), ct);
        return Results.Ok(await ReadAsync(user, db, ct));
    }

    /// <summary>Two reads by key: the user's row in <c>profiles</c>, and their channel by the index on <c>channels (owner_id)</c>.</summary>
    private static async Task<ProfileResponse> ReadAsync(ClaimsPrincipal user, CommunityDbContext db, CancellationToken ct)
    {
        var userId = user.UserId();
        var profile = await db.Profiles
            .Where(p => p.UserId == userId)
            .Select(p => new { p.DisplayName, p.AvatarPath })
            .SingleOrDefaultAsync(ct);
        // Catalog allows one channel per user; the order makes the answer the same whatever the copy holds, as AuthorResolver's.
        var channel = await db.Channels
            .Where(c => c.OwnerId == userId)
            .OrderBy(c => c.ChannelId)
            .Select(c => new ProfileChannel(c.ChannelId, c.Slug, c.Name))
            .FirstOrDefaultAsync(ct);
        return new ProfileResponse(userId, profile?.DisplayName ?? Profile.DefaultName(user), profile?.AvatarPath, channel);
    }
}
