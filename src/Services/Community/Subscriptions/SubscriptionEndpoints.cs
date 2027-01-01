using System.Globalization;
using System.Security.Claims;

using Microsoft.EntityFrameworkCore;

using NewStore.ServiceDefaults.Security;

namespace NewStore.Community.Subscriptions;

/// <summary>One channel the user follows, as <c>GET /me/subscriptions</c> lists it.</summary>
public sealed record SubscribedChannel(Guid ChannelId, string Slug, string Name, string? AvatarPath);

/// <summary>Every channel the user follows, by name: at most <see cref="SubscriptionWriter.Limit"/>, so no paging.</summary>
public sealed record MySubscriptionsResponse(IReadOnlyList<SubscribedChannel> Items);

/// <summary>
/// One page of the feed: video ids, newest first, and the cursor of the next page, null after the last. Catalog turns the ids into
/// cards and leaves out any video that is not public by then.
/// </summary>
public sealed record FeedPage(IReadOnlyList<Guid> Items, string? NextCursor);

public static class SubscriptionEndpoints
{
    public static IEndpointRouteBuilder MapSubscriptionEndpoints(this IEndpointRouteBuilder routes)
    {
        // No :guid constraint, as on /videos/{id}: a malformed id gets the not-found problem, not a bare 404.
        var channel = routes.MapGroup("/channels/{id}").RequireAuthorization(Policies.SignedIn);
        // PUT and DELETE, not POST: each says the state the user wants, so sending it again leaves the same state.
        channel.MapPut("/subscription", SubscribeAsync);
        channel.MapDelete("/subscription", UnsubscribeAsync);

        var me = routes.MapGroup("/me").RequireAuthorization(Policies.SignedIn);
        me.MapGet("/subscriptions", GetMineAsync);
        me.MapGet("/feed", GetFeedAsync);
        return routes;
    }

    private static async Task<IResult> SubscribeAsync(string id, ClaimsPrincipal user, SubscriptionWriter writer, CancellationToken ct)
    {
        if (!Guid.TryParse(id, out var channelId))
        {
            return Problems.ChannelNotFound();
        }

        return await writer.SubscribeAsync(user.UserId(), channelId, ct) switch
        {
            SubscribeOutcome.UnknownChannel => Problems.ChannelNotFound(),
            SubscribeOutcome.OwnChannel => Problems.OwnChannel(),
            SubscribeOutcome.LimitReached => Problems.SubscriptionLimit(),
            _ => Results.NoContent(),
        };
    }

    /// <summary>204 whatever the channel: the user does not follow it afterwards, which is what they asked for.</summary>
    private static async Task<IResult> UnsubscribeAsync(string id, ClaimsPrincipal user, SubscriptionWriter writer, CancellationToken ct)
    {
        if (Guid.TryParse(id, out var channelId))
        {
            await writer.UnsubscribeAsync(user.UserId(), channelId, ct);
        }

        return Results.NoContent();
    }

    private static async Task<IResult> GetMineAsync(ClaimsPrincipal user, CommunityDbContext db, CancellationToken ct)
    {
        var userId = user.UserId();
        // An inner join: a subscription names only a channel Community held when it was written, and channels are never deleted.
        var items = await (
            from s in db.Subscriptions
            where s.UserId == userId
            join c in db.Channels on s.ChannelId equals c.ChannelId
            orderby c.Name, c.ChannelId
            select new SubscribedChannel(c.ChannelId, c.Slug, c.Name, c.AvatarPath))
            .ToListAsync(ct);
        return Results.Ok(new MySubscriptionsResponse(items));
    }

    /// <summary>
    /// <c>cursor</c> and <c>limit</c> are read as text, so that a value that is not ours, or not a whole number, gets the same
    /// validation problem as one out of range, as Catalog's paging does.
    /// </summary>
    private static async Task<IResult> GetFeedAsync(
        string? cursor, string? limit, ClaimsPrincipal user, CommunityDbContext db, CancellationToken ct)
    {
        var errors = new Dictionary<string, string[]>();
        FeedCursor? after = null;
        if (!string.IsNullOrEmpty(cursor) && !FeedCursor.TryParse(cursor, out after))
        {
            errors["cursor"] = ["cursor is not one this service made."];
        }

        if (ReadLimit(limit) is not { } take)
        {
            errors["limit"] = [$"limit must be a whole number between 1 and {FeedQuery.MaxLimit}."];
            take = 0;
        }

        if (errors.Count > 0)
        {
            return Problems.Validation(errors);
        }

        // One row more than the page: when it comes back, another page follows, and the page's last row is its cursor.
        var rows = await FeedQuery.Page(db, user.UserId(), after, take + 1).ToListAsync(ct);
        var page = rows.Take(take).ToList();
        var next = rows.Count > take ? page[^1].Encode() : null;
        return Results.Ok(new FeedPage([.. page.Select(r => r.VideoId)], next));
    }

    private static int? ReadLimit(string? text) =>
        text is null ? FeedQuery.DefaultLimit
        : int.TryParse(text, NumberStyles.Integer, CultureInfo.InvariantCulture, out var value) && value is >= 1 and <= FeedQuery.MaxLimit
            ? value
            : null;
}
