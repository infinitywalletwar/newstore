using System.Security.Claims;

using Microsoft.EntityFrameworkCore;

using NewStore.Community.Videos;
using NewStore.ServiceDefaults.Security;

namespace NewStore.Community.Reactions;

/// <summary>The body of <c>PUT /videos/{id}/reaction</c>: <c>"like"</c> or <c>"dislike"</c>.</summary>
public sealed record ReactionRequest(string? Value);

/// <summary>
/// What the signed-in user has done to one video and its channel: <c>"like"</c>, <c>"dislike"</c> or null, and whether they follow
/// the channel. <c>Subscribed</c> is false for the channel's owner, who cannot follow it, and for a video whose channel Community
/// does not hold yet, which no subscription can name.
/// </summary>
public sealed record MyVideoResponse(string? Reaction, bool Subscribed);

public static class ReactionEndpoints
{
    public static IEndpointRouteBuilder MapReactionEndpoints(this IEndpointRouteBuilder routes)
    {
        // No :guid constraint: with it a malformed id misses the route and gets a bare 404, not the video-not-public problem.
        var video = routes.MapGroup("/videos/{id}").RequireAuthorization(Policies.SignedIn);
        // PUT, not POST: the body is the state the user wants, so sending it again leaves the same state.
        video.MapPut("/reaction", PutAsync);
        video.MapDelete("/reaction", DeleteAsync);
        video.MapGet("/me", GetMineAsync);
        return routes;
    }

    private static async Task<IResult> PutAsync(
        string id, ReactionRequest request, ClaimsPrincipal user, ReactionWriter writer, ReactionMetrics metrics,
        CancellationToken ct)
    {
        // A value outside the two is not a reaction, so the metric, whose value tag has three fixed values, does not count it.
        if (Reaction.FromName(request.Value) is not { } value)
        {
            return Problems.Validation(new() { ["value"] = ["value must be \"like\" or \"dislike\"."] });
        }

        return await WriteAsync(id, value, user, writer, metrics, ct);
    }

    private static Task<IResult> DeleteAsync(
        string id, ClaimsPrincipal user, ReactionWriter writer, ReactionMetrics metrics, CancellationToken ct) =>
        WriteAsync(id, null, user, writer, metrics, ct);

    private static async Task<IResult> WriteAsync(
        string id, short? value, ClaimsPrincipal user, ReactionWriter writer, ReactionMetrics metrics, CancellationToken ct)
    {
        var outcome = Guid.TryParse(id, out var videoId)
            ? await writer.WriteAsync(user.UserId(), videoId, value, ct)
            : ReactionOutcome.NotPublic;
        metrics.Record(value, outcome);
        return outcome == ReactionOutcome.NotPublic ? Problems.VideoNotPublic() : Results.NoContent();
    }

    /// <summary>
    /// One query: the public rule and the user's rows together, so a video that is not public answers 404 whatever the rows.
    /// </summary>
    private static async Task<IResult> GetMineAsync(string id, ClaimsPrincipal user, CommunityDbContext db, CancellationToken ct)
    {
        if (!Guid.TryParse(id, out var videoId))
        {
            return Problems.VideoNotPublic();
        }

        var userId = user.UserId();
        var mine = await db.Videos.Where(Video.IsPublic)
            .Where(v => v.VideoId == videoId)
            .Select(v => new
            {
                Reaction = db.Reactions
                    .Where(r => r.UserId == userId && r.VideoId == v.VideoId)
                    .Select(r => (short?)r.Value)
                    .FirstOrDefault(),
                Subscribed = db.Subscriptions.Any(s => s.UserId == userId && s.ChannelId == v.ChannelId),
            })
            .SingleOrDefaultAsync(ct);
        return mine is null ? Problems.VideoNotPublic() : Results.Ok(new MyVideoResponse(Reaction.ToName(mine.Reaction), mine.Subscribed));
    }
}
