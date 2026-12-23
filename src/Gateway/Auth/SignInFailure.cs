using Microsoft.AspNetCore.Authentication;

namespace NewStore.Gateway.Auth;

/// <summary>
/// A sign-in that came back to <c>/signin-oidc</c> and did not finish: Keycloak refused the code (an expired or reused one), the
/// user did not sign in (<c>error=access_denied</c>), or the correlation cookie is gone (it expired, or the Back button posted the
/// callback again). Without these events the OpenID Connect handler throws and the browser gets a 500. With them the browser goes
/// back to the app's start page with a fixed short reason, which the web app shows once; the detail goes only to the log.
/// </summary>
internal sealed partial class SignInFailure(ILogger<SignInFailure> logger)
{
    // The start page, not the return URL the sign-in began with: that page may be one only a signed-in user sees, and its guard
    // would start the sign-in again at once, which Keycloak could refuse again in a loop. "/" is the default returnUrl of /auth/login.
    internal const string FailedLocation = "/?signin=failed";
    internal const string CancelledLocation = "/?signin=cancelled";

    /// <summary>Any failure of the callback: a refused code, a missing correlation cookie, a state that can't be read.</summary>
    public Task OnRemoteFailure(RemoteFailureContext context)
    {
        LogFailed(logger, context.Failure);
        return BackToTheApp(context, FailedLocation);
    }

    /// <summary>
    /// Keycloak's <c>error=access_denied</c>: the user did not sign in. The handler raises this event before it would raise
    /// <see cref="OnRemoteFailure"/>, so a cancel gets its own, quieter reason.
    /// </summary>
    public Task OnAccessDenied(AccessDeniedContext context)
    {
        LogCancelled(logger);
        return BackToTheApp(context, CancelledLocation);
    }

    private static Task BackToTheApp(HandleRequestContext<RemoteAuthenticationOptions> context, string location)
    {
        context.Response.Redirect(location);
        // The response is complete: the handler neither throws nor signs in.
        context.HandleResponse();
        return Task.CompletedTask;
    }

    [LoggerMessage(Level = LogLevel.Warning, Message = "A sign-in did not finish; the browser goes back to the app with signin=failed.")]
    private static partial void LogFailed(ILogger logger, Exception? exception);

    [LoggerMessage(Level = LogLevel.Warning, Message = "A sign-in was cancelled at Keycloak (access_denied); the browser goes back to the app with signin=cancelled.")]
    private static partial void LogCancelled(ILogger logger);
}
