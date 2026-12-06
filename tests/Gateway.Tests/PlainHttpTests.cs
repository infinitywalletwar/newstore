using System.Net;

namespace NewStore.Gateway.Tests;

/// <summary>
/// The gateway over plain HTTP with <c>Gateway:SecureCookies</c> false, as <c>dotnet run</c> runs it: the Phase 1b cookies, which a
/// browser accepts without HTTPS (ADR 0015).
/// </summary>
public sealed class PlainHttpTests(GatewayKeycloak keycloak)
{
    private static readonly Guid EditionId = Guid.Parse("00000000-0000-7000-8000-0000000000e1");

    [Fact]
    public async Task Plain_mode_keeps_the_phase_1b_cookies()
    {
        await using var gateway = await StartAsync();

        var landing = await gateway.Browser.SignInAsync(Users.OrbitalKitchen);

        Assert.Equal(HttpStatusCode.OK, landing.StatusCode);
        var cookie = Assert.Single(gateway.Browser.GatewayCookies);
        Assert.Equal("newstore-session", cookie.Name);
        Assert.True(cookie.HttpOnly);
        var setCookie = gateway.Browser.GatewaySetCookies.Last(c => c.StartsWith("newstore-session=", StringComparison.Ordinal));
        Assert.Contains("samesite=strict", setCookie, StringComparison.OrdinalIgnoreCase);
        Assert.Contains("httponly", setCookie, StringComparison.OrdinalIgnoreCase);
        // No Secure flag anywhere: a browser drops a Secure cookie that arrives over plain HTTP. The handler's cookies are Lax, so
        // they come back on Keycloak's redirect, which carries the code in the query string.
        Assert.NotEmpty(gateway.Browser.GatewaySetCookies);
        Assert.DoesNotContain(gateway.Browser.GatewaySetCookies, c => c.Contains("secure", StringComparison.OrdinalIgnoreCase));
        Assert.Contains(gateway.Browser.GatewaySetCookies, c => c.StartsWith(".AspNetCore.Correlation.", StringComparison.Ordinal)
            && c.Contains("samesite=lax", StringComparison.OrdinalIgnoreCase));
        Assert.Contains(gateway.Browser.GatewaySetCookies, c => c.StartsWith(".AspNetCore.OpenIdConnect.Nonce.", StringComparison.Ordinal)
            && c.Contains("samesite=lax", StringComparison.OrdinalIgnoreCase));
    }

    [Fact]
    public async Task Plain_mode_signs_in_and_calls_an_api()
    {
        await using var gateway = await StartAsync();
        gateway.Stub.On(HttpMethod.Get, "/editions/{id}", _ => new HttpResponseMessage(HttpStatusCode.OK));
        await gateway.Browser.SignInAsync(Users.OrbitalKitchen);

        var response = await gateway.Browser.GetAsync($"/api/editions/{EditionId}", csrf: true);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var forwarded = Assert.Single(gateway.Stub.Requests);
        Assert.Equal("Bearer", forwarded.Headers.Authorization!.Scheme);
    }

    private Task<GatewayHarness> StartAsync() => GatewayHarness.StartAsync(keycloak, app =>
    {
        app.Origin = GatewayKeycloak.PlainGatewayOrigin;
        app.Settings["Gateway:SecureCookies"] = "false";
    });
}
