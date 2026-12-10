using System.Net;
using System.Net.Sockets;

using Microsoft.AspNetCore.HttpOverrides;
using Microsoft.Extensions.Options;

using NewStore.Gateway.Auth;

namespace NewStore.Gateway.Proxy;

/// <summary>
/// Behind Nginx every connection comes from Nginx, over plain HTTP. Nginx reports the browser's scheme and address in
/// <c>X-Forwarded-Proto</c> and <c>X-Forwarded-For</c>, and the gateway believes them only from the addresses in
/// <c>Gateway:TrustedProxies</c> and <c>Gateway:TrustedNetworks</c>: anyone else who reaches port 8100 could write the same headers.
/// </summary>
public static class ForwardedHeadersExtensions
{
    public static IHostApplicationBuilder AddGatewayForwardedHeaders(this IHostApplicationBuilder builder)
    {
        builder.Services.AddOptions<ForwardedHeadersOptions>().Configure<IOptions<GatewayOptions>>((forwarded, gateway) =>
        {
            var proxies = gateway.Value.TrustedProxies;
            var networks = gateway.Value.TrustedNetworks;
            if (proxies.Count == 0 && networks.Count == 0)
            {
                return; // UseGatewayForwardedHeaders adds no middleware, so the defaults (no headers processed) stay.
            }

            forwarded.ForwardedHeaders = ForwardedHeaders.XForwardedFor | ForwardedHeaders.XForwardedProto;
            // The defaults trust loopback. Clear both lists, then trust only the configured proxies, so the lists are never left
            // empty: two empty lists trust every sender.
            forwarded.KnownIPNetworks.Clear();
            forwarded.KnownProxies.Clear();
            foreach (var proxy in proxies.Select(IPAddress.Parse))
            {
                forwarded.KnownProxies.Add(proxy);
                if (proxy.AddressFamily == AddressFamily.InterNetwork)
                {
                    // A dual-mode socket reports an IPv4 peer as ::ffff:a.b.c.d.
                    forwarded.KnownProxies.Add(proxy.MapToIPv6());
                }
            }

            foreach (var network in networks.Select(System.Net.IPNetwork.Parse))
            {
                forwarded.KnownIPNetworks.Add(network);
            }

            // ForwardLimit keeps its default, 1: only the rightmost X-Forwarded-For entry, the one the trusted proxy wrote, is used.
            // Anything left of it reached the proxy in the client's own request.
        });
        return builder;
    }

    /// <summary>
    /// The forwarded-headers middleware, or nothing when <c>Gateway:TrustedProxies</c> and <c>Gateway:TrustedNetworks</c> are both empty. Call it after
    /// <c>MapDefaultEndpoints</c> and before anything that reads the scheme or the client's address.
    /// </summary>
    public static IApplicationBuilder UseGatewayForwardedHeaders(this IApplicationBuilder app)
    {
        var gateway = app.ApplicationServices.GetRequiredService<IOptions<GatewayOptions>>().Value;
        return gateway.TrustedProxies.Count == 0 && gateway.TrustedNetworks.Count == 0 ? app : app.UseForwardedHeaders();
    }
}
