using System.Security.Claims;

namespace NewStore.Community.Views;

public static class ViewEndpoints
{
    /// <summary>The anonymous viewer's key, which the gateway computes and sets (A11; ADR 0041 says who may send it until then).</summary>
    public const string ViewerKeyHeader = "X-Viewer-Key";

    public static IEndpointRouteBuilder MapViewEndpoints(this IEndpointRouteBuilder routes)
    {
        // Anonymous allowed: a signed-out viewer's play counts too, under the gateway's key. No :guid constraint, as on the other
        // /videos/{id} routes: a malformed id still gets the 202 every call gets.
        routes.MapPost("/videos/{id}/views", RecordAsync).AllowAnonymous();
        return routes;
    }

    /// <summary>
    /// 202 with no body, whatever happened: the player has nothing to do with the answer, and a view that was not counted is not
    /// sent again. One Redis round trip and no PostgreSQL read; a view of a video that is not public is dropped at the flush.
    /// </summary>
    private static async Task<IResult> RecordAsync(
        string id, ClaimsPrincipal user, HttpRequest request, ViewBuffer views, ViewMetrics metrics)
    {
        var outcome = Guid.TryParse(id, out var videoId) && ViewerOf(user, request.Headers) is { } viewer
            ? await views.RecordAsync(videoId, viewer)
            : ViewOutcome.Dropped;
        metrics.Record(outcome);
        return Results.Accepted();
    }

    /// <summary>
    /// The token's <c>sub</c> when the call carries a valid token (the authentication middleware validated it), whatever the header
    /// says; else the gateway's key when it is exactly 32 lower-case hex characters; else nobody. The <c>sub</c> is written as a
    /// Guid's own text, 36 characters with its hyphens, so a signed-in viewer's memory key can never be an anonymous one's.
    /// </summary>
    private static string? ViewerOf(ClaimsPrincipal user, IHeaderDictionary headers)
    {
        if (user.Identity?.IsAuthenticated == true)
        {
            return Guid.TryParse(user.FindFirstValue("sub"), out var sub) ? sub.ToString() : null;
        }

        return headers[ViewerKeyHeader] is { Count: 1 } values && values[0] is { Length: 32 } key && key.All(char.IsAsciiHexDigitLower)
            ? key
            : null;
    }
}
