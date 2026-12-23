using System.Net;

using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;

using NewStore.Gateway.Auth;

namespace NewStore.Gateway.Tests;

/// <summary>
/// A sign-in that comes back from Keycloak and does not finish. The browser goes back to the app's start page with a fixed short
/// reason the app shows, never a 500, and the detail is a Warning in the gateway's log.
/// </summary>
public sealed class SignInFailureTests(GatewayKeycloak keycloak)
{
    [Fact]
    public async Task A_refused_code_sends_the_browser_back_with_signin_failed()
    {
        var logs = new LogCapture();
        await using var gateway = await StartAsync(logs);
        var callback = await gateway.Browser.CallbackFieldsAsync(Users.OrbitalKitchen);
        // Keycloak knows no such code, so it refuses to redeem it: invalid_grant, as with an expired or reused one.
        callback["code"] = "not-a-code";

        var response = await PostCallbackAsync(gateway.Browser, callback);

        AssertBackToTheApp(response, "/?signin=failed");
        var warning = AssertOneWarning(logs);
        Assert.Contains("invalid_grant", warning.Exception!.Message, StringComparison.Ordinal);
        Assert.DoesNotContain(gateway.Browser.GatewayCookies, c => c.Name == GatewayAuthExtensions.SecureSessionCookieName);
    }

    [Fact]
    public async Task A_cancelled_sign_in_sends_the_browser_back_with_signin_cancelled()
    {
        var logs = new LogCapture();
        await using var gateway = await StartAsync(logs);
        // What Keycloak posts back when the user does not sign in: error=access_denied with the state of the gateway's own challenge.
        // The state is taken from a real callback, because the handler pushes it to Keycloak (PAR) instead of putting it in the URL.
        var callback = await gateway.Browser.CallbackFieldsAsync(Users.OrbitalKitchen);

        var response = await PostCallbackAsync(gateway.Browser, new() { ["error"] = "access_denied", ["state"] = callback["state"] });

        AssertBackToTheApp(response, "/?signin=cancelled");
        AssertOneWarning(logs);
    }

    [Fact]
    public async Task A_callback_without_the_correlation_cookie_sends_the_browser_back_with_signin_failed()
    {
        var logs = new LogCapture();
        await using var gateway = await StartAsync(logs);
        var callback = await gateway.Browser.CallbackFieldsAsync(Users.OrbitalKitchen);
        // A browser that holds none of the gateway's cookies, as after the correlation cookie expired or was blocked.
        var otherBrowser = new Browser(gateway.App.CreateBrowserClient());

        var response = await PostCallbackAsync(otherBrowser, callback);

        AssertBackToTheApp(response, "/?signin=failed");
        var warning = AssertOneWarning(logs);
        Assert.Equal("Correlation failed.", warning.Exception!.Message);
    }

    // The handler logs each failure with a stack trace of its own. Capture the logs instead of printing them, and assert on them.
    private Task<GatewayHarness> StartAsync(LogCapture logs) =>
        GatewayHarness.StartAsync(keycloak, app =>
            app.TestServices.Add(services => services.AddLogging(logging => logging.ClearProviders().AddProvider(logs))));

    private static Task<HttpResponseMessage> PostCallbackAsync(Browser browser, Dictionary<string, string> fields) =>
        browser.SendAsync(HttpMethod.Post, "/signin-oidc", content: new FormUrlEncodedContent(fields));

    /// <summary>A redirect to a fixed local address: nothing of the failure itself is in the URL.</summary>
    private static void AssertBackToTheApp(HttpResponseMessage response, string location)
    {
        Assert.Equal(HttpStatusCode.Redirect, response.StatusCode);
        Assert.Equal(location, response.Headers.Location!.OriginalString);
    }

    private static CapturedLog AssertOneWarning(LogCapture logs) =>
        Assert.Single(logs.Snapshot(), l => l.Category == typeof(SignInFailure).FullName && l.Level == LogLevel.Warning);
}
