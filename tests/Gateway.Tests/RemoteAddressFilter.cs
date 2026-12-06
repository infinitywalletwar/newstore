using System.Net;

using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.Extensions.DependencyInjection;

namespace NewStore.Gateway.Tests;

/// <summary>
/// Gives a test request a remote address. The test server leaves <c>Connection.RemoteIpAddress</c> null, and with no address the
/// .NET 10 forwarded-headers middleware applies the headers without checking the sender, so "an untrusted sender is ignored" could
/// never fail. This filter runs before the gateway's pipeline and sets the address from <see cref="HeaderName"/> when a request
/// has it.
/// </summary>
internal sealed class RemoteAddressFilter : IStartupFilter
{
    public const string HeaderName = "X-Test-Remote-Addr";

    /// <summary>
    /// Registers the filter first. The host applies startup filters so that the first one registered wraps all the others, so its
    /// middleware runs before any other filter's and before the gateway's own.
    /// </summary>
    public static void AddTo(IServiceCollection services) =>
        services.Insert(0, ServiceDescriptor.Singleton<IStartupFilter, RemoteAddressFilter>());

    public Action<IApplicationBuilder> Configure(Action<IApplicationBuilder> next) => app =>
    {
        app.Use((context, nextMiddleware) =>
        {
            if (context.Request.Headers.TryGetValue(HeaderName, out var address))
            {
                context.Connection.RemoteIpAddress = IPAddress.Parse(address.ToString());
            }

            return nextMiddleware(context);
        });
        next(app);
    };
}
