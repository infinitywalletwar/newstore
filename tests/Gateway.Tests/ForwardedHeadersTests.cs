using System.Net;

using Microsoft.Extensions.Options;

namespace NewStore.Gateway.Tests;

/// <summary>
/// Which sender the gateway believes about the scheme and the client's address (Review Focus 1). The gateway runs on the plain
/// origin, so <c>https</c> can only come from <c>X-Forwarded-Proto</c>. The test server has no remote address of its own, so
/// <see cref="RemoteAddressFilter"/> sets it from a test header. YARP writes <c>X-Forwarded-Proto</c> from the request's scheme and
/// <c>X-Forwarded-For</c> from its remote address, so the request the stub received shows what the gateway believed.
/// </summary>
public sealed class ForwardedHeadersTests(GatewayKeycloak keycloak)
{
    private const string Proxy = "10.0.0.5";

    [Fact]
    public async Task Trusted_proxy_sets_the_scheme_and_the_client_address()
    {
        await using var gateway = await StartAsync(Proxy);

        var forwarded = await CallAsync(gateway, remote: Proxy, forwardedFor: "203.0.113.7");

        Assert.Equal("https", Header(forwarded, "X-Forwarded-Proto"));
        Assert.Equal("203.0.113.7", Header(forwarded, "X-Forwarded-For"));
    }

    [Fact]
    public async Task Untrusted_sender_cannot_set_the_scheme_or_the_address()
    {
        await using var gateway = await StartAsync(Proxy);

        var forwarded = await CallAsync(gateway, remote: "10.0.0.9", forwardedFor: "203.0.113.7");

        Assert.Equal("http", Header(forwarded, "X-Forwarded-Proto"));
        Assert.Equal("10.0.0.9", Header(forwarded, "X-Forwarded-For"));
    }

    [Fact]
    public async Task Only_the_last_forwarded_address_is_used()
    {
        await using var gateway = await StartAsync(Proxy);

        // As from a proxy that appends: the first entry is whatever the client wrote, the last is the address the proxy saw.
        var forwarded = await CallAsync(gateway, remote: Proxy, forwardedFor: "198.51.100.1, 203.0.113.7");

        Assert.Equal("203.0.113.7", Header(forwarded, "X-Forwarded-For"));
    }

    [Fact]
    public async Task Trusted_proxy_in_ipv6_mapped_form_is_trusted()
    {
        await using var gateway = await StartAsync(Proxy);

        var forwarded = await CallAsync(gateway, remote: "::ffff:10.0.0.5", forwardedFor: "203.0.113.7");

        Assert.Equal("https", Header(forwarded, "X-Forwarded-Proto"));
        Assert.Equal("203.0.113.7", Header(forwarded, "X-Forwarded-For"));
    }

    [Fact]
    public async Task No_trusted_proxy_means_the_headers_are_ignored()
    {
        await using var gateway = await StartAsync(trustedProxy: null);

        var forwarded = await CallAsync(gateway, remote: Proxy, forwardedFor: "203.0.113.7");

        Assert.Equal("http", Header(forwarded, "X-Forwarded-Proto"));
        Assert.Equal(Proxy, Header(forwarded, "X-Forwarded-For"));
    }

    [Fact]
    public async Task Trusted_proxies_in_ipv6_form_are_accepted()
    {
        // The startup check must not refuse a real IPv6 entry, in either case of hex digits.
        await using var gateway = await GatewayHarness.StartAsync(keycloak, app =>
        {
            app.Origin = GatewayKeycloak.PlainGatewayOrigin;
            app.Settings["Gateway:TrustedProxies:0"] = "FD00::1";
            app.Settings["Gateway:TrustedProxies:1"] = "::ffff:10.0.0.6";
            app.Settings["Gateway:TrustedProxies:2"] = Proxy;
            app.TestServices.Add(RemoteAddressFilter.AddTo);
        });

        var forwarded = await CallAsync(gateway, remote: "fd00::1", forwardedFor: "203.0.113.7");

        Assert.Equal("https", Header(forwarded, "X-Forwarded-Proto"));
        Assert.Equal("203.0.113.7", Header(forwarded, "X-Forwarded-For"));
    }

    [Theory]
    [InlineData("nginx")]
    // IPAddress.TryParse accepts these shorthands, as 172.31.0.250 and 0.0.0.10: a typo that would trust the wrong address.
    [InlineData("172.31.250")]
    [InlineData("10")]
    public async Task Trusted_proxy_that_is_not_an_address_fails_startup(string proxy)
    {
        // No harness: the start fails before anything connects to Redis, so a closed port will do.
        await using var app = new GatewayApp(keycloak, redisConnectionString: "127.0.0.1:1");
        app.Settings["Gateway:TrustedProxies:0"] = proxy;

        var error = await Assert.ThrowsAsync<OptionsValidationException>(
            () => Task.Run(() => _ = app.Services, TestContext.Current.CancellationToken));

        Assert.Contains("Gateway:TrustedProxies must be IP addresses, such as 172.31.250.10.", error.Failures);
    }

    private const string Network = "10.244.0.0/16";

    [Fact]
    public async Task Sender_inside_a_trusted_network_is_believed()
    {
        await using var gateway = await StartWithNetworksAsync(networks: [Network]);

        var forwarded = await CallAsync(gateway, remote: "10.244.1.7", forwardedFor: "203.0.113.7");

        Assert.Equal("https", Header(forwarded, "X-Forwarded-Proto"));
        Assert.Equal("203.0.113.7", Header(forwarded, "X-Forwarded-For"));
    }

    [Fact]
    public async Task Sender_outside_every_trusted_network_is_ignored()
    {
        await using var gateway = await StartWithNetworksAsync(networks: [Network]);

        var forwarded = await CallAsync(gateway, remote: "10.96.0.9", forwardedFor: "203.0.113.7");

        Assert.Equal("http", Header(forwarded, "X-Forwarded-Proto"));
        Assert.Equal("10.96.0.9", Header(forwarded, "X-Forwarded-For"));
    }

    [Fact]
    public async Task Sender_in_ipv6_mapped_form_inside_a_trusted_network_is_believed()
    {
        await using var gateway = await StartWithNetworksAsync(networks: [Network]);

        var forwarded = await CallAsync(gateway, remote: "::ffff:10.244.1.7", forwardedFor: "203.0.113.7");

        Assert.Equal("https", Header(forwarded, "X-Forwarded-Proto"));
        Assert.Equal("203.0.113.7", Header(forwarded, "X-Forwarded-For"));
    }

    [Fact]
    public async Task A_trusted_proxy_and_a_trusted_network_both_work()
    {
        await using var gateway = await StartWithNetworksAsync(networks: [Network], trustedProxy: Proxy);

        var fromProxy = await CallAsync(gateway, remote: Proxy, forwardedFor: "203.0.113.7");
        Assert.Equal("203.0.113.7", Header(fromProxy, "X-Forwarded-For"));

        var fromNetwork = await CallAsync(gateway, remote: "10.244.1.7", forwardedFor: "203.0.113.8");
        Assert.Equal("203.0.113.8", Header(fromNetwork, "X-Forwarded-For"));
    }

    [Theory]
    [InlineData("10.244.0.0")]
    [InlineData("pods")]
    public async Task Trusted_network_that_is_not_a_network_fails_startup(string network)
    {
        var error = await StartFailsAsync(network);

        Assert.Contains("Gateway:TrustedNetworks must be networks in CIDR form that lie inside a private range (10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16, 100.64.0.0/10 or fc00::/7), such as 10.244.0.0/16.", error.Failures);
    }

    [Theory]
    [InlineData("0.0.0.0/0")]
    [InlineData("::/0")]
    // Parses, and is not a /0, but contains every IPv4 peer of a dual-mode socket (they arrive as ::ffff:a.b.c.d).
    [InlineData("::ffff:0.0.0.0/96")]
    // Half the address space, and not a private range.
    [InlineData("0.0.0.0/1")]
    [InlineData("128.0.0.0/1")]
    [InlineData("::/1")]
    // A public range.
    [InlineData("203.0.113.0/24")]
    public async Task A_network_that_trusts_everyone_fails_startup(string network)
    {
        var error = await StartFailsAsync(network);

        Assert.Contains("Gateway:TrustedNetworks must be networks in CIDR form that lie inside a private range (10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16, 100.64.0.0/10 or fc00::/7), such as 10.244.0.0/16.", error.Failures);
    }

    private async Task<OptionsValidationException> StartFailsAsync(string network)
    {
        // No harness: the start fails before anything connects to Redis, so a closed port will do.
        await using var app = new GatewayApp(keycloak, redisConnectionString: "127.0.0.1:1");
        app.Settings["Gateway:TrustedNetworks:0"] = network;

        return await Assert.ThrowsAsync<OptionsValidationException>(
            () => Task.Run(() => _ = app.Services, TestContext.Current.CancellationToken));
    }

    private Task<GatewayHarness> StartWithNetworksAsync(string[] networks, string? trustedProxy = null) => GatewayHarness.StartAsync(keycloak, app =>
    {
        app.Origin = GatewayKeycloak.PlainGatewayOrigin;
        for (var i = 0; i < networks.Length; i++)
        {
            app.Settings[$"Gateway:TrustedNetworks:{i}"] = networks[i];
        }

        if (trustedProxy is not null)
        {
            app.Settings["Gateway:TrustedProxies:0"] = trustedProxy;
        }

        app.TestServices.Add(RemoteAddressFilter.AddTo);
    });

    private Task<GatewayHarness> StartAsync(string? trustedProxy) => GatewayHarness.StartAsync(keycloak, app =>
    {
        app.Origin = GatewayKeycloak.PlainGatewayOrigin;
        if (trustedProxy is not null)
        {
            app.Settings["Gateway:TrustedProxies:0"] = trustedProxy;
        }

        app.TestServices.Add(RemoteAddressFilter.AddTo);
    });

    /// <summary>The anonymous <c>GET /api/videos</c> from <paramref name="remote"/>, claiming HTTPS. Returns what Catalog's stub received.</summary>
    private static async Task<HttpRequestMessage> CallAsync(GatewayHarness gateway, string remote, string forwardedFor)
    {
        gateway.Stub.On(HttpMethod.Get, "/videos", _ => new HttpResponseMessage(HttpStatusCode.OK));

        var response = await gateway.Browser.SendAsync(HttpMethod.Get, "/api/videos", headers: new Dictionary<string, string>
        {
            [RemoteAddressFilter.HeaderName] = remote,
            ["X-Forwarded-Proto"] = "https",
            ["X-Forwarded-For"] = forwardedFor,
        });

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        // The latest request: a test that calls twice reads the second one.
        return gateway.Stub.Requests[^1];
    }

    private static string Header(HttpRequestMessage request, string name) => string.Join(", ", request.Headers.GetValues(name));
}
