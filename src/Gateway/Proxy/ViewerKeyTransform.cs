using System.Security.Cryptography;
using System.Text;

using Yarp.ReverseProxy.Transforms;
using Yarp.ReverseProxy.Transforms.Builder;

namespace NewStore.Gateway.Proxy;

/// <summary>
/// Names an anonymous viewer to Community without a cookie (the plan's decision 10). <c>X-Viewer-Key</c> is the gateway's header,
/// never the client's: every route drops the one a client sent, and only the view route gets a new one, for a caller who is not
/// signed in. A signed-in view carries the user's token instead, and Community counts it by the token's <c>sub</c>.
/// </summary>
internal static class ViewerKeyTransform
{
    public const string HeaderName = "X-Viewer-Key";

    /// <summary>Adds the transforms to one route as YARP builds it; <paramref name="setKey"/> is true for the view route only.</summary>
    public static void AddTo(TransformBuilderContext context, bool setKey)
    {
        // YARP has copied the client's headers by the time request transforms run, so this removes what the client sent.
        context.AddRequestHeaderRemove(HeaderName);
        if (setKey)
        {
            context.AddRequestTransform(SetKeyAsync);
        }
    }

    private static ValueTask SetKeyAsync(RequestTransformContext transform)
    {
        var http = transform.HttpContext;
        if (http.User.Identity?.IsAuthenticated != true)
        {
            transform.ProxyRequest.Headers.Add(HeaderName, KeyOf(http));
        }

        return ValueTask.CompletedTask;
    }

    /// <summary>
    /// The first 32 lower-case hex characters of SHA-256 over <c>&lt;address&gt;|&lt;User-Agent&gt;</c>. The address is the one
    /// the forwarded-headers middleware left: the trusted proxy's report, or the sender's own when the sender is not trusted (the
    /// rate limiter's <c>ClientKey</c> reads the same). A hash, so Community never holds the address itself; 32 characters, the
    /// form Community accepts.
    /// </summary>
    private static string KeyOf(HttpContext http)
    {
        var address = http.Connection.RemoteIpAddress?.ToString() ?? "unknown";
        var text = $"{address}|{http.Request.Headers.UserAgent}";
        return Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(text)))[..32];
    }
}
