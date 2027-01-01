using System.Net;
using System.Net.Http.Headers;
using System.Security.Cryptography;
using System.Text;

using Microsoft.IdentityModel.JsonWebTokens;

namespace NewStore.Gateway.Tests;

/// <summary>
/// The anonymous viewer's key (the plan's decision 10; the design's "not proven" row 3). The gateway runs behind a trusted proxy at
/// <see cref="Proxy"/>, as in <see cref="ForwardedHeadersTests"/>: <see cref="RemoteAddressFilter"/> gives a request the address it
/// came from, and <c>X-Forwarded-For</c> holds the address the proxy saw. Community's stub records what the gateway sent it.
/// </summary>
public sealed class ViewerKeyTests(GatewayKeycloak keycloak)
{
    private const string Proxy = "10.0.0.5";
    private const string ViewerKey = "X-Viewer-Key";
    private const string Firefox = "Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0";
    private const string Safari = "Mozilla/5.0 (Macintosh; Intel Mac OS X 15_6) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15";

    /// <summary>32 lower-case hex characters, as Community accepts them, but not one the gateway would make.</summary>
    private const string Forged = "0123456789abcdef0123456789abcdef";

    private static readonly Guid VideoId = Guid.Parse("00000000-0000-7000-8001-000000000011");
    private static readonly Guid ChannelId = Guid.Parse("00000000-0000-7000-8001-000000000001");

    [Fact]
    public async Task Anonymous_view_carries_a_key_made_from_the_proxys_address_and_the_user_agent()
    {
        await using var gateway = await StartAsync();

        var first = KeyOf(await ViewAsync(gateway, remote: Proxy, forwardedFor: "203.0.113.7", Firefox));
        var second = KeyOf(await ViewAsync(gateway, remote: Proxy, forwardedFor: "203.0.113.7", Firefox));

        Assert.Matches("^[0-9a-f]{32}$", first);
        Assert.Equal(first, second);
        // The address is the one the proxy reported, not the proxy's own.
        Assert.Equal(Expected("203.0.113.7", Firefox), first);
    }

    [Fact]
    public async Task Another_address_or_another_user_agent_is_another_key()
    {
        await using var gateway = await StartAsync();

        var key = KeyOf(await ViewAsync(gateway, remote: Proxy, forwardedFor: "203.0.113.7", Firefox));
        var otherAddress = KeyOf(await ViewAsync(gateway, remote: Proxy, forwardedFor: "203.0.113.8", Firefox));
        var otherAgent = KeyOf(await ViewAsync(gateway, remote: Proxy, forwardedFor: "203.0.113.7", Safari));

        Assert.Equal(3, new[] { key, otherAddress, otherAgent }.Distinct().Count());
    }

    [Fact]
    public async Task A_key_the_client_sends_is_replaced()
    {
        await using var gateway = await StartAsync();

        var own = KeyOf(await ViewAsync(gateway, remote: Proxy, forwardedFor: "203.0.113.7", Firefox));
        var withForged = KeyOf(await ViewAsync(gateway, remote: Proxy, forwardedFor: "203.0.113.7", Firefox, viewerKey: Forged));

        // KeyOf asserts a single value: the client's key is gone, not sent next to the gateway's.
        Assert.Equal(own, withForged);
    }

    [Fact]
    public async Task A_forwarded_address_from_an_untrusted_sender_does_not_change_the_key()
    {
        await using var gateway = await StartAsync();

        // 10.0.0.9 is not the trusted proxy, so its X-Forwarded-For is ignored and the address is the sender's own.
        var one = KeyOf(await ViewAsync(gateway, remote: "10.0.0.9", forwardedFor: "203.0.113.7", Firefox));
        var two = KeyOf(await ViewAsync(gateway, remote: "10.0.0.9", forwardedFor: "198.51.100.1", Firefox));

        Assert.Equal(one, two);
        Assert.Equal(Expected("10.0.0.9", Firefox), one);
    }

    [Fact]
    public async Task A_signed_in_view_carries_the_token_and_no_key()
    {
        await using var gateway = await StartAsync();
        await gateway.Browser.SignInAsync(Users.OrbitalKitchen);

        var response = await gateway.Browser.SendAsync(HttpMethod.Post, $"/api/videos/{VideoId}/views", csrf: true,
            headers: Headers(Proxy, "203.0.113.7", Firefox, viewerKey: Forged));

        Assert.Equal(HttpStatusCode.Accepted, response.StatusCode);
        var forwarded = Assert.Single(gateway.Stub.Requests);
        // Community counts a signed-in viewer by the token's sub, so the gateway sends no key at all.
        Assert.False(forwarded.Headers.Contains(ViewerKey), "A signed-in view carries no viewer key.");
        var token = new JsonWebTokenHandler().ReadJsonWebToken(forwarded.Headers.Authorization!.Parameter);
        Assert.Equal(Users.OrbitalKitchenId.ToString(), token.GetClaim("sub").Value);
    }

    [Fact]
    public async Task A_view_with_a_token_the_gateway_cannot_validate_carries_the_token_and_a_key()
    {
        await using var gateway = await StartAsync();

        var forwarded = await ViewAsync(gateway, remote: Proxy, forwardedFor: "203.0.113.7", Firefox, bearer: "not-a-valid-token");

        // The caller is anonymous at the gateway, so the view gets a key. The token goes along as it came, as every bearer
        // request's does; Community cannot validate it either, and on a call that is not authenticated it reads the key
        // (ViewEndpoints.ViewerOf).
        Assert.Equal(Expected("203.0.113.7", Firefox), KeyOf(forwarded));
        Assert.Equal("not-a-valid-token", forwarded.Headers.Authorization?.Parameter);
    }

    [Fact]
    public async Task Other_routes_never_carry_the_key()
    {
        await using var gateway = await StartAsync();
        // Every other route to Community, signed in, and one of Catalog's anonymous reads.
        (HttpMethod Method, string Path, bool SignedIn)[] routes =
        [
            (HttpMethod.Get, $"/api/videos/{VideoId}/me", true),
            (HttpMethod.Put, $"/api/videos/{VideoId}/reaction", true),
            (HttpMethod.Delete, $"/api/videos/{VideoId}/reaction", true),
            (HttpMethod.Put, $"/api/channels/{ChannelId}/subscription", true),
            (HttpMethod.Delete, $"/api/channels/{ChannelId}/subscription", true),
            (HttpMethod.Get, "/api/me/subscriptions", true),
            (HttpMethod.Get, "/api/me/feed", true),
            (HttpMethod.Get, "/api/videos", false),
        ];
        foreach (var (method, path, _) in routes)
        {
            gateway.Stub.On(method, path["/api".Length..], _ => new HttpResponseMessage(HttpStatusCode.OK));
        }

        foreach (var (method, path, signedIn) in routes)
        {
            using var request = new HttpRequestMessage(method, path);
            foreach (var (name, value) in Headers(Proxy, "203.0.113.7", Firefox, viewerKey: Forged))
            {
                request.Headers.TryAddWithoutValidation(name, value);
            }

            if (signedIn)
            {
                request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", TestTokens.User(Users.OrbitalKitchenId, "community"));
            }

            var response = await gateway.Browser.Gateway.SendAsync(request, TestContext.Current.CancellationToken);

            Assert.True(response.StatusCode == HttpStatusCode.OK, $"{method} {path} answered {(int)response.StatusCode}.");
            Assert.False(gateway.Stub.Requests[^1].Headers.Contains(ViewerKey), $"{method} {path} carried {ViewerKey}.");
        }
    }

    /// <summary>The key the plan names: the first 32 hex characters of SHA-256 over <c>&lt;address&gt;|&lt;User-Agent&gt;</c>.</summary>
    private static string Expected(string address, string userAgent) =>
        Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes($"{address}|{userAgent}")))[..32];

    private Task<GatewayHarness> StartAsync() => GatewayHarness.StartAsync(keycloak, app =>
    {
        app.Settings["Gateway:TrustedProxies:0"] = Proxy;
        app.TestServices.Add(RemoteAddressFilter.AddTo);
        app.Stub.On(HttpMethod.Post, "/videos/{id}/views", _ => new HttpResponseMessage(HttpStatusCode.Accepted));
    });

    /// <summary>
    /// A view with no cookie from <paramref name="remote"/>, anonymous unless <paramref name="bearer"/> is a valid token. Returns what
    /// Community's stub received.
    /// </summary>
    private static async Task<HttpRequestMessage> ViewAsync(
        GatewayHarness gateway, string remote, string forwardedFor, string userAgent, string? viewerKey = null, string? bearer = null)
    {
        using var request = new HttpRequestMessage(HttpMethod.Post, $"/api/videos/{VideoId}/views");
        foreach (var (name, value) in Headers(remote, forwardedFor, userAgent, viewerKey))
        {
            request.Headers.TryAddWithoutValidation(name, value);
        }

        if (bearer is not null)
        {
            request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", bearer);
        }

        var response = await gateway.Browser.Gateway.SendAsync(request, TestContext.Current.CancellationToken);

        Assert.Equal(HttpStatusCode.Accepted, response.StatusCode);
        var forwarded = gateway.Stub.Requests[^1];
        Assert.Equal($"http://community.test/videos/{VideoId}/views", forwarded.RequestUri!.ToString());
        return forwarded;
    }

    private static Dictionary<string, string> Headers(string remote, string forwardedFor, string userAgent, string? viewerKey)
    {
        var headers = new Dictionary<string, string>
        {
            [RemoteAddressFilter.HeaderName] = remote,
            ["X-Forwarded-For"] = forwardedFor,
            ["User-Agent"] = userAgent,
        };
        if (viewerKey is not null)
        {
            headers[ViewerKey] = viewerKey;
        }

        return headers;
    }

    /// <summary>The one viewer key the request carried. Fails when it carried none or more than one.</summary>
    private static string KeyOf(HttpRequestMessage forwarded) =>
        Assert.Single(forwarded.Headers.TryGetValues(ViewerKey, out var values) ? values : []);
}
