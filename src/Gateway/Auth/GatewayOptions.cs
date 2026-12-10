using System.Net;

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
    /// <c>10.244.0.0/16</c>: in a cluster the front door's pods have addresses nobody can list. Each prefix must be longer than 0, so
    /// no entry trusts everyone. List one only where a NetworkPolicy limits who can open a connection to the gateway (ADR 0024).
    /// </summary>
    public List<string> TrustedNetworks { get; set; } = [];

    /// <summary>The limits on how often one client may call the gateway (ADR 0025).</summary>
    public RateLimitingOptions RateLimiting { get; set; } = new();
}

/// <summary>Two limits: a token bucket on every request, and a stricter sliding window on the routes that buy.</summary>
public sealed class RateLimitingOptions
{
    /// <summary>False switches the limits off: the load test's overlay does, because its buyers would hit them.</summary>
    public bool Enabled { get; set; } = true;

    /// <summary>On every request except <c>/health</c>: a burst of <c>TokenLimit</c>, then <c>TokensPerPeriod</c> every period.</summary>
    public TokenBucketSettings General { get; set; } = new();

    /// <summary>On the routes that create or pay an order.</summary>
    public SlidingWindowSettings Checkout { get; set; } = new();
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
                "Gateway:TrustedNetworks must be networks in CIDR form, such as 10.244.0.0/16, that do not trust everyone.")
            .Validate(o => o.RateLimiting.General.TokenLimit >= 1, "Gateway:RateLimiting:General:TokenLimit must be at least 1.")
            .Validate(o => o.RateLimiting.General.TokensPerPeriod >= 1, "Gateway:RateLimiting:General:TokensPerPeriod must be at least 1.")
            .Validate(o => o.RateLimiting.General.ReplenishmentPeriod > TimeSpan.Zero,
                "Gateway:RateLimiting:General:ReplenishmentPeriod must be positive.")
            .Validate(o => o.RateLimiting.Checkout.PermitLimit >= 1, "Gateway:RateLimiting:Checkout:PermitLimit must be at least 1.")
            .Validate(o => o.RateLimiting.Checkout.Window > TimeSpan.Zero, "Gateway:RateLimiting:Checkout:Window must be positive.")
            .Validate(o => o.RateLimiting.Checkout.SegmentsPerWindow >= 1,
                "Gateway:RateLimiting:Checkout:SegmentsPerWindow must be at least 1.")
            .ValidateOnStart();

        return builder.Configuration.GetSection(GatewayOptions.SectionName).Get<GatewayOptions>() ?? new GatewayOptions();
    }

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

    /// <summary>
    /// A network in CIDR form with at least one bit of prefix. <c>IPNetwork.TryParse</c> needs the <c>/prefix</c>, so <c>10.244.0.0</c>
    /// and <c>pods</c> fail; a prefix of 0 would trust every sender, so <c>0.0.0.0/0</c> and <c>::/0</c>, which parse, are refused here.
    /// </summary>
    private static bool IsNetwork(string value) => IPNetwork.TryParse(value, out var network) && network.PrefixLength > 0;
}
