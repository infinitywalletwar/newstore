using System.Diagnostics;
using System.Net;
using System.Net.Http.Headers;
using System.Text.Json;

using Microsoft.Extensions.Options;

namespace NewStore.Gateway.Tests;

/// <summary>
/// The gateway's rate limits (ADR 0025). Each test sets small limits and a period of one hour, so nothing comes back during the
/// test, unless it says otherwise. Anonymous callers are told apart by the address a trusted proxy reports, which
/// <see cref="RemoteAddressFilter"/> and <c>X-Forwarded-For</c> simulate. A cookie sign-in goes through the gateway too, so a test
/// that signs in keeps its limits well above the few requests the sign-in makes.
/// </summary>
public sealed class RateLimitingTests(GatewayKeycloak keycloak)
{
    private const string Proxy = "10.0.0.5";
    private const string OneHour = "01:00:00";

    private static readonly Guid OrderId = Guid.Parse("00000000-0000-7000-8000-0000000000b1");
    private static readonly Guid VideoId = Guid.Parse("00000000-0000-7000-8001-000000000011");
    private static readonly Guid ChannelId = Guid.Parse("00000000-0000-7000-8001-000000000001");

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public async Task Request_over_the_limit_is_a_429_problem_with_retry_after()
    {
        await using var gateway = await StartAsync(general: 3);

        for (var i = 0; i < 3; i++)
        {
            Assert.Equal(HttpStatusCode.OK, (await gateway.Browser.GetAsync("/api/videos")).StatusCode);
        }

        var response = await gateway.Browser.GetAsync("/api/videos");

        Assert.Equal(HttpStatusCode.TooManyRequests, response.StatusCode);
        Assert.Equal("application/problem+json", response.Content.Headers.ContentType!.MediaType);
        Assert.Equal("urn:newstore:problem:too-many-requests", await ProblemTypeAsync(response));
        Assert.True(response.Headers.RetryAfter!.Delta >= TimeSpan.FromSeconds(1), "Retry-After is at least one second.");
        Assert.Equal(3, gateway.Stub.Requests.Count);
    }

    [Fact]
    public async Task Tokens_come_back()
    {
        // One token, which comes back one period after the first request takes it. The limiters read the real clock and take no
        // TimeProvider, so the period must be longer than the first two requests take on any runner we have seen. In CI they once
        // took longer than a period of 1 s, by an amount nobody measured (#220). With 5 s, five times that period, a correct
        // limiter fails this test only when the two requests reach it 5 s or more apart.
        var period = TimeSpan.FromSeconds(5);
        await using var gateway = await GatewayHarness.StartAsync(keycloak, app =>
        {
            app.Settings["Gateway:RateLimiting:General:TokenLimit"] = "1";
            app.Settings["Gateway:RateLimiting:General:TokensPerPeriod"] = "1";
            app.Settings["Gateway:RateLimiting:General:ReplenishmentPeriod"] = $"{period}";
            app.Stub.On(HttpMethod.Get, "/videos", _ => new HttpResponseMessage(HttpStatusCode.OK));
        });

        var sinceFirst = Stopwatch.StartNew();
        Assert.Equal(HttpStatusCode.OK, (await gateway.Browser.GetAsync("/api/videos")).StatusCode);
        var second = (await gateway.Browser.GetAsync("/api/videos")).StatusCode;
        // The stopwatch tells a broken limiter from a stalled runner: under one period, an OK means the limiter let it through.
        Assert.True(second == HttpStatusCode.TooManyRequests,
            $"The second request was {second}, {sinceFirst.Elapsed} after the first started. Under {period} the limiter failed to "
            + $"refuse it; from {period} on, the token may simply have come back.");

        // A poll with a generous deadline, not one fixed sleep: a slow runner may see the token late, never early.
        var status = HttpStatusCode.TooManyRequests;
        while (status == HttpStatusCode.TooManyRequests && sinceFirst.Elapsed < period + TimeSpan.FromSeconds(15))
        {
            await Task.Delay(100, Ct);
            status = (await gateway.Browser.GetAsync("/api/videos")).StatusCode;
        }

        Assert.Equal(HttpStatusCode.OK, status);
        // Only a lower bound, which a slow runner cannot break, on one premise: nothing sends a request through the limiter before
        // the stopwatch starts. Then the first request makes the bucket after it, so its token cannot be back sooner than one period
        // on it. A bucket that sat full before its token was taken can get the token back at the next 100 ms tick.
        Assert.True(sinceFirst.Elapsed >= period, $"The token came back {sinceFirst.Elapsed} after the first request, inside the period.");
    }

    [Fact]
    public async Task Two_users_have_separate_limits()
    {
        await using var gateway = await StartAsync(general: 2);

        Assert.Equal(HttpStatusCode.OK, (await BearerGetAsync(gateway, Users.OrbitalKitchenId, "/api/me/copies")).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await BearerGetAsync(gateway, Users.OrbitalKitchenId, "/api/me/copies")).StatusCode);
        Assert.Equal(HttpStatusCode.TooManyRequests, (await BearerGetAsync(gateway, Users.OrbitalKitchenId, "/api/me/copies")).StatusCode);

        Assert.Equal(HttpStatusCode.OK, (await BearerGetAsync(gateway, Users.TrailNotesId, "/api/me/copies")).StatusCode);
    }

    [Fact]
    public async Task Signed_in_user_is_limited_by_sub_whatever_the_address()
    {
        // Review Focus 3: the same user from two addresses (a phone and a laptop) is one client.
        await using var gateway = await StartAsync(general: 10);
        await gateway.Browser.SignInAsync(Users.OrbitalKitchen);

        var passed = 0;
        var refused = false;
        for (var i = 0; i < 15 && !refused; i++)
        {
            var address = i % 2 == 0 ? "203.0.113.1" : "203.0.113.2";
            var response = await gateway.Browser.SendAsync(HttpMethod.Get, "/api/me/copies", csrf: true, headers: From(address));
            refused = response.StatusCode == HttpStatusCode.TooManyRequests;
            passed += response.StatusCode == HttpStatusCode.OK ? 1 : 0;
        }

        // With a bucket per address the user would get 20 passes before the first refusal; with one bucket, at most the limit.
        Assert.True(refused);
        Assert.InRange(passed, 1, 10);
        Assert.Equal(passed, gateway.Stub.Requests.Count);
    }

    [Fact]
    public async Task Anonymous_requests_are_limited_by_the_forwarded_address()
    {
        await using var gateway = await StartAsync(general: 2);

        Assert.Equal(HttpStatusCode.OK, (await AnonymousGetAsync(gateway, "203.0.113.1")).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await AnonymousGetAsync(gateway, "203.0.113.1")).StatusCode);
        Assert.Equal(HttpStatusCode.TooManyRequests, (await AnonymousGetAsync(gateway, "203.0.113.1")).StatusCode);

        // Another address has a bucket of its own.
        Assert.Equal(HttpStatusCode.OK, (await AnonymousGetAsync(gateway, "203.0.113.2")).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await AnonymousGetAsync(gateway, "203.0.113.2")).StatusCode);
        Assert.Equal(HttpStatusCode.TooManyRequests, (await AnonymousGetAsync(gateway, "203.0.113.2")).StatusCode);
    }

    [Fact]
    public async Task Anonymous_flood_does_not_limit_a_signed_in_user_at_the_same_address()
    {
        // Review Focus 3: a bot that empties the address's bucket must not lock out a customer behind the same address.
        await using var gateway = await StartAsync(general: 10);
        await gateway.Browser.SignInAsync(Users.OrbitalKitchen);

        var flood = HttpStatusCode.OK;
        for (var i = 0; i < 15 && flood != HttpStatusCode.TooManyRequests; i++)
        {
            flood = (await AnonymousGetAsync(gateway, "203.0.113.1")).StatusCode;
        }

        Assert.Equal(HttpStatusCode.TooManyRequests, flood);
        var user = await gateway.Browser.SendAsync(HttpMethod.Get, "/api/me/copies", csrf: true, headers: From("203.0.113.1"));
        Assert.Equal(HttpStatusCode.OK, user.StatusCode);
    }

    [Fact]
    public async Task Bearer_request_is_limited_by_its_sub()
    {
        // The load test's path: a bearer token and no cookie, from one address.
        await using var gateway = await StartAsync(general: 2);

        Assert.Equal(HttpStatusCode.OK, (await BearerGetAsync(gateway, Users.OrbitalKitchenId, "/api/me/copies", "203.0.113.1")).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await BearerGetAsync(gateway, Users.OrbitalKitchenId, "/api/me/copies", "203.0.113.2")).StatusCode);
        Assert.Equal(HttpStatusCode.TooManyRequests, (await BearerGetAsync(gateway, Users.OrbitalKitchenId, "/api/me/copies", "203.0.113.3")).StatusCode);
    }

    [Fact]
    public async Task Checkout_routes_have_their_own_limit()
    {
        await using var gateway = await StartAsync(checkout: 2);

        Assert.Equal(HttpStatusCode.OK, (await BuyAsync(gateway, Users.OrbitalKitchenId, "/api/orders")).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await BuyAsync(gateway, Users.OrbitalKitchenId, $"/api/orders/{OrderId}/pay")).StatusCode);
        var refused = await BuyAsync(gateway, Users.OrbitalKitchenId, "/api/orders");
        Assert.Equal(HttpStatusCode.TooManyRequests, refused.StatusCode);
        Assert.Equal("urn:newstore:problem:too-many-requests", await ProblemTypeAsync(refused));
        // The sliding window's lease has no RetryAfter metadata (the token bucket's does), so the refusal has no Retry-After header.
        Assert.Null(refused.Headers.RetryAfter);

        // The window is for the buying routes only: a read of the user's own copies still passes.
        Assert.Equal(HttpStatusCode.OK, (await BearerGetAsync(gateway, Users.OrbitalKitchenId, "/api/me/copies")).StatusCode);
    }

    [Fact]
    public async Task Checkout_limit_is_per_user()
    {
        await using var gateway = await StartAsync(checkout: 1);

        Assert.Equal(HttpStatusCode.OK, (await BuyAsync(gateway, Users.OrbitalKitchenId, "/api/orders")).StatusCode);
        Assert.Equal(HttpStatusCode.TooManyRequests, (await BuyAsync(gateway, Users.OrbitalKitchenId, "/api/orders")).StatusCode);

        Assert.Equal(HttpStatusCode.OK, (await BuyAsync(gateway, Users.TrailNotesId, "/api/orders")).StatusCode);
    }

    [Fact]
    public async Task The_thirty_first_view_in_a_minute_is_a_429()
    {
        // The shipped limit and window, not a test's: 31 calls take a few seconds, and a sliding window of one minute in 6
        // segments gives a segment's permits back only when it is a whole window old.
        await using var gateway = await StartAsync();

        for (var i = 0; i < 30; i++)
        {
            Assert.Equal(HttpStatusCode.Accepted, (await AnonymousViewAsync(gateway, "203.0.113.1")).StatusCode);
        }

        var refused = await AnonymousViewAsync(gateway, "203.0.113.1");

        Assert.Equal(HttpStatusCode.TooManyRequests, refused.StatusCode);
        Assert.Equal("urn:newstore:problem:too-many-requests", await ProblemTypeAsync(refused));
        Assert.Equal(30, gateway.Stub.Requests.Count);
    }

    [Fact]
    public async Task The_sixty_first_reaction_in_a_minute_is_a_429()
    {
        // The shipped limit and window, as above. The four social writes share one budget, so the first 60 take turns.
        await using var gateway = await StartAsync();
        (HttpMethod Method, string Path)[] writes =
        [
            (HttpMethod.Put, $"/api/videos/{VideoId}/reaction"),
            (HttpMethod.Delete, $"/api/videos/{VideoId}/reaction"),
            (HttpMethod.Put, $"/api/channels/{ChannelId}/subscription"),
            (HttpMethod.Delete, $"/api/channels/{ChannelId}/subscription"),
        ];

        for (var i = 0; i < 60; i++)
        {
            var (method, path) = writes[i % writes.Length];
            Assert.Equal(HttpStatusCode.NoContent, (await BearerSendAsync(gateway, method, Users.OrbitalKitchenId, path, client: null)).StatusCode);
        }

        var refused = await BearerSendAsync(gateway, HttpMethod.Put, Users.OrbitalKitchenId, $"/api/videos/{VideoId}/reaction", client: null);

        Assert.Equal(HttpStatusCode.TooManyRequests, refused.StatusCode);
        Assert.Equal("urn:newstore:problem:too-many-requests", await ProblemTypeAsync(refused));
        Assert.Equal(60, gateway.Stub.Requests.Count);
        // The budget is for writes: the user's own reads still pass.
        Assert.Equal(HttpStatusCode.OK, (await BearerGetAsync(gateway, Users.OrbitalKitchenId, "/api/me/subscriptions")).StatusCode);
    }

    [Fact]
    public async Task Views_of_two_anonymous_addresses_have_separate_limits()
    {
        await using var gateway = await StartAsync(view: 2);

        Assert.Equal(HttpStatusCode.Accepted, (await AnonymousViewAsync(gateway, "203.0.113.1")).StatusCode);
        Assert.Equal(HttpStatusCode.Accepted, (await AnonymousViewAsync(gateway, "203.0.113.1")).StatusCode);
        Assert.Equal(HttpStatusCode.TooManyRequests, (await AnonymousViewAsync(gateway, "203.0.113.1")).StatusCode);

        // Another address the proxy reports is another viewer, with views of its own.
        Assert.Equal(HttpStatusCode.Accepted, (await AnonymousViewAsync(gateway, "203.0.113.2")).StatusCode);
        Assert.Equal(HttpStatusCode.Accepted, (await AnonymousViewAsync(gateway, "203.0.113.2")).StatusCode);
        Assert.Equal(HttpStatusCode.TooManyRequests, (await AnonymousViewAsync(gateway, "203.0.113.2")).StatusCode);
    }

    [Fact]
    public async Task The_view_limit_counts_an_address_whatever_its_user_agent()
    {
        // The viewer key includes the User-Agent, which the client writes. A limit keyed like the viewer would give every new
        // User-Agent a new budget, so the limit counts the client: here the address the proxy reported.
        await using var gateway = await StartAsync(view: 2);

        Assert.Equal(HttpStatusCode.Accepted, (await AnonymousViewAsync(gateway, "203.0.113.1", userAgent: "agent-1")).StatusCode);
        Assert.Equal(HttpStatusCode.Accepted, (await AnonymousViewAsync(gateway, "203.0.113.1", userAgent: "agent-2")).StatusCode);
        Assert.Equal(HttpStatusCode.TooManyRequests, (await AnonymousViewAsync(gateway, "203.0.113.1", userAgent: "agent-3")).StatusCode);
    }

    [Fact]
    public async Task Disabled_limiter_lets_the_social_routes_through()
    {
        await using var gateway = await StartAsync(view: 1, social: 1, enabled: false);

        for (var i = 0; i < 5; i++)
        {
            Assert.Equal(HttpStatusCode.Accepted, (await AnonymousViewAsync(gateway, "203.0.113.1")).StatusCode);
        }

        for (var i = 0; i < 5; i++)
        {
            Assert.Equal(HttpStatusCode.NoContent,
                (await BearerSendAsync(gateway, HttpMethod.Put, Users.OrbitalKitchenId, $"/api/videos/{VideoId}/reaction", client: null)).StatusCode);
        }
    }

    [Fact]
    public async Task Health_is_never_limited()
    {
        await using var gateway = await StartAsync(general: 1);

        for (var i = 0; i < 10; i++)
        {
            Assert.Equal(HttpStatusCode.OK, (await gateway.Browser.GetAsync("/health/ready")).StatusCode);
        }
    }

    [Fact]
    public async Task Disabled_limiter_lets_everything_through()
    {
        await using var gateway = await StartAsync(general: 1, checkout: 1, enabled: false);

        for (var i = 0; i < 5; i++)
        {
            Assert.Equal(HttpStatusCode.OK, (await gateway.Browser.GetAsync("/api/videos")).StatusCode);
        }

        for (var i = 0; i < 5; i++)
        {
            Assert.Equal(HttpStatusCode.OK, (await BuyAsync(gateway, Users.OrbitalKitchenId, "/api/orders")).StatusCode);
        }
    }

    [Fact]
    public async Task Limiter_runs_before_the_csrf_check()
    {
        await using var gateway = await StartAsync(general: 10);
        await gateway.Browser.SignInAsync(Users.OrbitalKitchen);

        // A cookie request without X-CSRF is 403 while the user has tokens, and 429 when it has none: the limiter answers first.
        var statuses = new List<HttpStatusCode>();
        for (var i = 0; i < 15 && !statuses.Contains(HttpStatusCode.TooManyRequests); i++)
        {
            statuses.Add((await gateway.Browser.SendAsync(HttpMethod.Post, "/api/orders", csrf: false)).StatusCode);
        }

        Assert.Equal(HttpStatusCode.Forbidden, statuses[0]);
        Assert.Equal(HttpStatusCode.TooManyRequests, statuses[^1]);
        Assert.Empty(gateway.Stub.Requests);
    }

    [Theory]
    [InlineData("General:TokenLimit", "0", "Gateway:RateLimiting:General:TokenLimit must be at least 1.")]
    [InlineData("General:TokensPerPeriod", "0", "Gateway:RateLimiting:General:TokensPerPeriod must be at least 1.")]
    [InlineData("General:ReplenishmentPeriod", "00:00:00", "Gateway:RateLimiting:General:ReplenishmentPeriod must be positive.")]
    [InlineData("Checkout:PermitLimit", "0", "Gateway:RateLimiting:Checkout:PermitLimit must be at least 1.")]
    [InlineData("Checkout:Window", "00:00:00", "Gateway:RateLimiting:Checkout:Window must be positive.")]
    [InlineData("Checkout:SegmentsPerWindow", "0", "Gateway:RateLimiting:Checkout:SegmentsPerWindow must be at least 1.")]
    [InlineData("View:PermitLimit", "0", "Gateway:RateLimiting:View:PermitLimit must be at least 1.")]
    [InlineData("View:Window", "00:00:00", "Gateway:RateLimiting:View:Window must be positive.")]
    [InlineData("View:SegmentsPerWindow", "0", "Gateway:RateLimiting:View:SegmentsPerWindow must be at least 1.")]
    [InlineData("Social:PermitLimit", "0", "Gateway:RateLimiting:Social:PermitLimit must be at least 1.")]
    [InlineData("Social:Window", "00:00:00", "Gateway:RateLimiting:Social:Window must be positive.")]
    [InlineData("Social:SegmentsPerWindow", "0", "Gateway:RateLimiting:Social:SegmentsPerWindow must be at least 1.")]
    public async Task Bad_limits_fail_startup(string setting, string value, string message)
    {
        // No harness: the start fails before anything connects to Redis, so a closed port will do.
        await using var app = new GatewayApp(keycloak, redisConnectionString: "127.0.0.1:1");
        app.Settings[$"Gateway:RateLimiting:{setting}"] = value;

        var error = await Assert.ThrowsAsync<OptionsValidationException>(
            () => Task.Run(() => _ = app.Services, Ct));

        Assert.Contains(message, error.Failures);
    }

    /// <summary>
    /// A gateway on the plain origin behind a trusted proxy at <see cref="Proxy"/>, answering every route the tests use. The limits
    /// not named keep the defaults, except that the period and the window are an hour. A view or social limit left null keeps its
    /// shipped limit and window.
    /// </summary>
    private Task<GatewayHarness> StartAsync(
        int general = 1000, int checkout = 1000, int? view = null, int? social = null, bool enabled = true) =>
        GatewayHarness.StartAsync(keycloak, app =>
        {
            app.Origin = GatewayKeycloak.PlainGatewayOrigin;
            app.Settings["Gateway:SecureCookies"] = "false"; // the plain origin, so the session cookie is the plain one
            app.Settings["Gateway:TrustedProxies:0"] = Proxy;
            app.Settings["Gateway:RateLimiting:Enabled"] = $"{enabled}";
            app.Settings["Gateway:RateLimiting:General:TokenLimit"] = $"{general}";
            app.Settings["Gateway:RateLimiting:General:ReplenishmentPeriod"] = OneHour;
            app.Settings["Gateway:RateLimiting:Checkout:PermitLimit"] = $"{checkout}";
            app.Settings["Gateway:RateLimiting:Checkout:Window"] = OneHour;
            foreach (var (name, limit) in new[] { ("View", view), ("Social", social) })
            {
                if (limit is not null)
                {
                    app.Settings[$"Gateway:RateLimiting:{name}:PermitLimit"] = $"{limit}";
                    app.Settings[$"Gateway:RateLimiting:{name}:Window"] = OneHour;
                }
            }

            app.TestServices.Add(RemoteAddressFilter.AddTo);
            app.Stub
                .On(HttpMethod.Get, "/videos", _ => new HttpResponseMessage(HttpStatusCode.OK))
                .On(HttpMethod.Get, "/me/copies", _ => new HttpResponseMessage(HttpStatusCode.OK))
                .On(HttpMethod.Post, "/orders", _ => new HttpResponseMessage(HttpStatusCode.OK))
                .On(HttpMethod.Post, "/orders/{id}/pay", _ => new HttpResponseMessage(HttpStatusCode.OK))
                .On(HttpMethod.Post, "/videos/{id}/views", _ => new HttpResponseMessage(HttpStatusCode.Accepted))
                .On(HttpMethod.Put, "/videos/{id}/reaction", _ => new HttpResponseMessage(HttpStatusCode.NoContent))
                .On(HttpMethod.Delete, "/videos/{id}/reaction", _ => new HttpResponseMessage(HttpStatusCode.NoContent))
                .On(HttpMethod.Put, "/channels/{id}/subscription", _ => new HttpResponseMessage(HttpStatusCode.NoContent))
                .On(HttpMethod.Delete, "/channels/{id}/subscription", _ => new HttpResponseMessage(HttpStatusCode.NoContent))
                .On(HttpMethod.Get, "/me/subscriptions", _ => new HttpResponseMessage(HttpStatusCode.OK));
        });

    /// <summary>The headers of a request that reaches the gateway through the trusted proxy, which saw <paramref name="client"/>.</summary>
    private static Dictionary<string, string> From(string client) => new()
    {
        [RemoteAddressFilter.HeaderName] = Proxy,
        ["X-Forwarded-For"] = client,
    };

    /// <summary>A call with no cookie, as a bot sends it: it goes to the test server's client directly, because the browser adds its cookies.</summary>
    private static Task<HttpResponseMessage> AnonymousGetAsync(GatewayHarness gateway, string client)
    {
        using var request = new HttpRequestMessage(HttpMethod.Get, "/api/videos");
        foreach (var (name, value) in From(client))
        {
            request.Headers.Add(name, value);
        }

        return gateway.Browser.Gateway.SendAsync(request, Ct);
    }

    /// <summary>An anonymous view of <see cref="VideoId"/>, with no cookie, from <paramref name="client"/>.</summary>
    private static Task<HttpResponseMessage> AnonymousViewAsync(GatewayHarness gateway, string client, string? userAgent = null)
    {
        using var request = new HttpRequestMessage(HttpMethod.Post, $"/api/videos/{VideoId}/views");
        foreach (var (name, value) in From(client))
        {
            request.Headers.Add(name, value);
        }

        if (userAgent is not null)
        {
            request.Headers.TryAddWithoutValidation("User-Agent", userAgent);
        }

        return gateway.Browser.Gateway.SendAsync(request, Ct);
    }

    private static Task<HttpResponseMessage> BearerGetAsync(GatewayHarness gateway, Guid user, string path, string? client = null) =>
        BearerSendAsync(gateway, HttpMethod.Get, user, path, client);

    private static Task<HttpResponseMessage> BuyAsync(GatewayHarness gateway, Guid user, string path) =>
        BearerSendAsync(gateway, HttpMethod.Post, user, path, client: null);

    private static Task<HttpResponseMessage> BearerSendAsync(GatewayHarness gateway, HttpMethod method, Guid user, string path, string? client)
    {
        using var request = new HttpRequestMessage(method, path);
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", TestTokens.User(user, "orders"));
        foreach (var (name, value) in client is null ? [] : From(client))
        {
            request.Headers.Add(name, value);
        }

        return gateway.Browser.Gateway.SendAsync(request, Ct);
    }

    private static async Task<string?> ProblemTypeAsync(HttpResponseMessage response) =>
        (await response.Content.ReadFromJsonAsync<JsonElement>(Ct)).GetProperty("type").GetString();
}
