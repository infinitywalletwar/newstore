using System.Threading.RateLimiting;

using Microsoft.AspNetCore.RateLimiting;
using Microsoft.Extensions.Options;

using NewStore.Gateway.Auth;

namespace NewStore.Gateway.RateLimiting;

/// <summary>Names of the rate limiter policies that a route can ask for.</summary>
public static class RateLimitPolicies
{
    /// <summary>Creating and paying an order.</summary>
    public const string Checkout = "checkout";

    /// <summary>Reporting a view of a video.</summary>
    public const string View = "view";

    /// <summary>Liking or disliking a video and subscribing to a channel, and taking either back.</summary>
    public const string Social = "social";
}

public static class RateLimitingExtensions
{
    /// <summary>
    /// Limits counted per client (ADR 0025). The global one is a token bucket on every request except <c>/health</c>. Each named
    /// policy is a sliding window that some routes name: <see cref="RateLimitPolicies.Checkout"/> the routes which create and pay an
    /// order, <see cref="RateLimitPolicies.View"/> the view report, and <see cref="RateLimitPolicies.Social"/> the four social writes.
    /// A refusal is a 429 problem, with <c>Retry-After</c> when the lease has one (the token bucket's does, the sliding window's
    /// does not), and the request is not forwarded. Counters live in this instance's memory.
    /// Add <c>UseRateLimiter</c> after <c>UseAuthentication</c>, so the key can be the user.
    /// </summary>
    public static IHostApplicationBuilder AddGatewayRateLimiting(this IHostApplicationBuilder builder)
    {
        builder.Services.AddRateLimiter(_ => { });
        // Configured from the options at first use, so a test's settings apply however the host was built.
        builder.Services.AddOptions<RateLimiterOptions>().Configure<IOptions<GatewayOptions>>((limiter, gateway) =>
        {
            var settings = gateway.Value.RateLimiting;
            (string Policy, SlidingWindowSettings Window)[] windows =
            [
                (RateLimitPolicies.Checkout, settings.Checkout),
                (RateLimitPolicies.View, settings.View),
                (RateLimitPolicies.Social, settings.Social),
            ];
            // The default rejection status is 503.
            limiter.RejectionStatusCode = StatusCodes.Status429TooManyRequests;
            limiter.OnRejected = OnRejectedAsync;

            if (!settings.Enabled)
            {
                // Routes name the policies, so they stay registered; they just never refuse.
                foreach (var (policy, _) in windows)
                {
                    limiter.AddPolicy(policy, context => RateLimitPartition.GetNoLimiter("off"));
                }

                return;
            }

            limiter.GlobalLimiter = PartitionedRateLimiter.Create<HttpContext, string>(context =>
                context.Request.Path.StartsWithSegments("/health")
                    ? RateLimitPartition.GetNoLimiter("health")
                    : RateLimitPartition.GetTokenBucketLimiter(ClientKey(context), _ => new TokenBucketRateLimiterOptions
                    {
                        TokenLimit = settings.General.TokenLimit,
                        TokensPerPeriod = settings.General.TokensPerPeriod,
                        ReplenishmentPeriod = settings.General.ReplenishmentPeriod,
                        QueueLimit = 0,
                    }));

            foreach (var (policy, window) in windows)
            {
                limiter.AddPolicy(policy, context =>
                    RateLimitPartition.GetSlidingWindowLimiter(ClientKey(context), _ => new SlidingWindowRateLimiterOptions
                    {
                        PermitLimit = window.PermitLimit,
                        Window = window.Window,
                        SegmentsPerWindow = window.SegmentsPerWindow,
                        QueueLimit = 0,
                    }));
            }
        });
        return builder;
    }

    /// <summary>
    /// Who is calling: the signed-in user's <c>sub</c> (from a validated session or token), else the client's address, which is
    /// the one the trusted proxy reported. Never a header the client chooses, because every new value makes a new counter that
    /// the limiter keeps in memory.
    /// </summary>
    internal static string ClientKey(HttpContext context) =>
        context.User.Identity?.IsAuthenticated == true && context.User.FindFirst("sub")?.Value is { Length: > 0 } sub
            ? "user:" + sub
            : "ip:" + (context.Connection.RemoteIpAddress?.ToString() ?? "unknown");

    private static async ValueTask OnRejectedAsync(OnRejectedContext rejected, CancellationToken cancellationToken)
    {
        var context = rejected.HttpContext;
        context.Response.StatusCode = StatusCodes.Status429TooManyRequests;
        if (rejected.Lease.TryGetMetadata(MetadataName.RetryAfter, out var retryAfter))
        {
            context.Response.Headers.RetryAfter = Math.Max(1, (int)Math.Ceiling(retryAfter.TotalSeconds)).ToString(System.Globalization.CultureInfo.InvariantCulture);
        }

        await Problems.TooManyRequests().ExecuteAsync(context);
    }
}
