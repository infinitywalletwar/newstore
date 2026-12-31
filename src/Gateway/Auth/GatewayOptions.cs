using System.Net;

using Microsoft.Extensions.Options;

namespace NewStore.Gateway.Auth;

/// <summary>Bound from the "Gateway" section and checked when the gateway starts.</summary>
public sealed class GatewayOptions
{
    public const string SectionName = "Gateway";

    /// <summary>
    /// The origins a browser loads the app from, such as <c>https://localhost:8443</c>. A cookie-authenticated WebSocket upgrade under
    /// <c>/api/hubs/</c> is accepted only with one of these as its <c>Origin</c> (ADR 0023). Required, at least one.
    /// </summary>
    public List<string> PublicOrigins { get; set; } = [];

    public DestinationHealthCheckOptions DestinationHealthChecks { get; set; } = new();

    /// <summary>
    /// True when the browser reaches the gateway over HTTPS (through Nginx): the session cookie is <c>__Host-newstore-session</c> with
    /// <c>Secure</c>, and the OpenID Connect handler keeps its defaults (<c>SameSite=None</c>, <c>Secure</c>, <c>form_post</c>). False
    /// only for plain HTTP (<c>dotnet run</c>, and Compose until Nginx ends TLS): the Phase 1b cookies (ADR 0015).
    /// </summary>
    public bool SecureCookies { get; set; } = true;

    /// <summary>
    /// The addresses whose <c>X-Forwarded-For</c> and <c>X-Forwarded-Proto</c> the gateway believes, such as Nginx's
    /// <c>172.31.250.10</c>. Each must be an IP address written out in full. Empty means the gateway adds no forwarded-headers middleware at all.
    /// </summary>
    public List<string> TrustedProxies { get; set; } = [];

    /// <summary>
    /// Networks whose senders the gateway believes just as it believes <see cref="TrustedProxies"/>, in CIDR form such as
    /// <c>10.244.0.0/16</c>: in a cluster the front door's pods have addresses nobody can list. At start each entry must be a network
    /// that lies inside a private block (10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16, 100.64.0.0/10, fc00::/7) and is not an IPv4-mapped IPv6 network (<c>::ffff:0.0.0.0/96</c>
    /// would contain every IPv4 peer), so a public or all-covering range stops the gateway. That check does not make a private range
    /// safe: a pod of that range that is not the front door can still write <c>X-Forwarded-For</c>. Only a NetworkPolicy that limits who can
    /// connect to the gateway does (ADR 0024; Task 5 tests it).
    /// </summary>
    public List<string> TrustedNetworks { get; set; } = [];

    /// <summary>The limits on how often one client may call the gateway (ADR 0025).</summary>
    public RateLimitingOptions RateLimiting { get; set; } = new();
}

/// <summary>A token bucket on every request, and a stricter sliding window on each kind of route that costs more.</summary>
public sealed class RateLimitingOptions
{
    /// <summary>False switches the limits off: the load test's overlay does, because its buyers would hit them.</summary>
    public bool Enabled { get; set; } = true;

    /// <summary>On every request except <c>/health</c>: a burst of <c>TokenLimit</c>, then <c>TokensPerPeriod</c> every period.</summary>
    public TokenBucketSettings General { get; set; } = new();

    /// <summary>On the routes that create or pay an order.</summary>
    public SlidingWindowSettings Checkout { get; set; } = new();

    /// <summary>
    /// On the route that reports a view: 30 a minute per client (ADR 0025), the user's <c>sub</c> or, for an anonymous caller, the
    /// address the trusted proxy reported. Not per viewer key, which contains the <c>User-Agent</c> the client writes.
    /// </summary>
    public SlidingWindowSettings View { get; set; } = new() { PermitLimit = 30 };

    /// <summary>
    /// On the routes that like, dislike or subscribe, or take that back: 60 a minute per client (ADR 0025), all four together. The
    /// routes are signed-in, so the client is the user.
    /// </summary>
    public SlidingWindowSettings Social { get; set; } = new() { PermitLimit = 60 };
}

public sealed class TokenBucketSettings
{
    public int TokenLimit { get; set; } = 60;
    public int TokensPerPeriod { get; set; } = 20;
    public TimeSpan ReplenishmentPeriod { get; set; } = TimeSpan.FromSeconds(1);
}

public sealed class SlidingWindowSettings
{
    public int PermitLimit { get; set; } = 10;
    public TimeSpan Window { get; set; } = TimeSpan.FromMinutes(1);
    public int SegmentsPerWindow { get; set; } = 6;
}

/// <summary>YARP's active health check of a cluster with more than one destination: Delivery's.</summary>
public sealed class DestinationHealthCheckOptions
{
    public bool Enabled { get; set; } = true;

    /// <summary>The time between two probes of <c>/health/ready</c>. Each probe times out after 2 s.</summary>
    public TimeSpan Interval { get; set; } = TimeSpan.FromSeconds(5);
}

public static class GatewayOptionsExtensions
{
    /// <summary>
    /// Binds <see cref="GatewayOptions"/>, checks it when the host starts, and returns the bound values for the routes that are
    /// built before the host is.
    /// </summary>
    public static GatewayOptions AddGatewayOptions(this IHostApplicationBuilder builder)
    {
        builder.Services.AddOptions<GatewayOptions>()
            .BindConfiguration(GatewayOptions.SectionName)
            .Validate(o => o.PublicOrigins.Count > 0, "Gateway:PublicOrigins needs at least one origin, such as https://localhost:8443.")
            .Validate(o => o.PublicOrigins.All(IsOrigin),
                "Each of Gateway:PublicOrigins must be an absolute http or https origin without a path, such as https://localhost:8443.")
            .Validate(o => o.DestinationHealthChecks.Interval > TimeSpan.Zero, "Gateway:DestinationHealthChecks:Interval must be positive.")
            .Validate(o => o.TrustedProxies.All(IsIpAddress),
                "Gateway:TrustedProxies must be IP addresses, such as 172.31.250.10.")
            .Validate(o => o.TrustedNetworks.All(IsNetwork),
                "Gateway:TrustedNetworks must be networks in CIDR form that lie inside a private range (10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16, 100.64.0.0/10 or fc00::/7), such as 10.244.0.0/16.")
            .Validate(o => o.RateLimiting.General.TokenLimit >= 1, "Gateway:RateLimiting:General:TokenLimit must be at least 1.")
            .Validate(o => o.RateLimiting.General.TokensPerPeriod >= 1, "Gateway:RateLimiting:General:TokensPerPeriod must be at least 1.")
            .Validate(o => o.RateLimiting.General.ReplenishmentPeriod > TimeSpan.Zero,
                "Gateway:RateLimiting:General:ReplenishmentPeriod must be positive.")
            .ValidateSlidingWindow("Checkout", o => o.RateLimiting.Checkout)
            .ValidateSlidingWindow("View", o => o.RateLimiting.View)
            .ValidateSlidingWindow("Social", o => o.RateLimiting.Social)
            .ValidateOnStart();

        return builder.Configuration.GetSection(GatewayOptions.SectionName).Get<GatewayOptions>() ?? new GatewayOptions();
    }

    /// <summary>The three checks of a sliding window, each message naming the setting <c>Gateway:RateLimiting:&lt;name&gt;:…</c>.</summary>
    private static OptionsBuilder<GatewayOptions> ValidateSlidingWindow(
        this OptionsBuilder<GatewayOptions> options, string name, Func<GatewayOptions, SlidingWindowSettings> window) =>
        options
            .Validate(o => window(o).PermitLimit >= 1, $"Gateway:RateLimiting:{name}:PermitLimit must be at least 1.")
            .Validate(o => window(o).Window > TimeSpan.Zero, $"Gateway:RateLimiting:{name}:Window must be positive.")
            .Validate(o => window(o).SegmentsPerWindow >= 1, $"Gateway:RateLimiting:{name}:SegmentsPerWindow must be at least 1.");

    /// <summary>The value an <c>Origin</c> header is compared with: no trailing <c>/</c>, so <c>http://a/</c> equals <c>http://a</c>.</summary>
    internal static string NormalizeOrigin(string origin) => origin.TrimEnd('/');

    /// <summary>Scheme, host and port only: what a browser sends as <c>Origin</c>.</summary>
    private static bool IsOrigin(string value) =>
        Uri.TryCreate(value, UriKind.Absolute, out var uri)
        && uri.Scheme is "http" or "https"
        && uri.UserInfo.Length == 0
        && uri.AbsolutePath == "/"
        && uri.Query.Length == 0
        && uri.Fragment.Length == 0;

    /// <summary>
    /// An address written out in full. <c>IPAddress.TryParse</c> also accepts shorthands such as <c>172.31.250</c> (read as
    /// 172.31.0.250) and <c>10</c> (0.0.0.10), so a typo would trust the wrong address; the parsed value must print back as written.
    /// Hex digits of an IPv6 address may be in either case.
    /// </summary>
    private static bool IsIpAddress(string value) =>
        IPAddress.TryParse(value, out var address) && string.Equals(address.ToString(), value, StringComparison.OrdinalIgnoreCase);

    /// <summary>The private blocks a trusted network must lie inside: RFC 1918, the shared address space of RFC 6598, and unique local IPv6.</summary>
    private static readonly IPNetwork[] PrivateBlocks =
    [
        IPNetwork.Parse("10.0.0.0/8"),
        IPNetwork.Parse("172.16.0.0/12"),
        IPNetwork.Parse("192.168.0.0/16"),
        IPNetwork.Parse("100.64.0.0/10"),
        IPNetwork.Parse("fc00::/7"),
    ];

    /// <summary>
    /// A network in CIDR form that lies inside one of <see cref="PrivateBlocks"/>. <c>IPNetwork.TryParse</c> needs the <c>/prefix</c>, so
    /// <c>10.244.0.0</c> and <c>pods</c> fail. <c>0.0.0.0/0</c>, <c>::/0</c>, <c>::ffff:0.0.0.0/96</c> and <c>0.0.0.0/1</c> all parse, and each
    /// trusts (nearly) every sender, so the block check refuses them, and an IPv4-mapped network is refused on its own.
    /// </summary>
    private static bool IsNetwork(string value) =>
        IPNetwork.TryParse(value, out var network)
        && !network.BaseAddress.IsIPv4MappedToIPv6
        && PrivateBlocks.Any(block => block.Contains(network.BaseAddress) && network.PrefixLength >= block.PrefixLength);
}
