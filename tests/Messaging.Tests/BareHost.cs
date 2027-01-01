using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Hosting.Server;
using Microsoft.AspNetCore.Hosting.Server.Features;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;

using NewStore.ServiceDefaults;

namespace NewStore.Messaging.Tests;

/// <summary>
/// A web host with what every service has and nothing else: <c>AddServiceDefaults</c> and <c>MapDefaultEndpoints</c>, on a free
/// port of 127.0.0.1, with no logging. <paramref name="configure"/> adds what a test needs after the defaults, as a service's
/// <c>Program.cs</c> does.
/// </summary>
internal static class BareHost
{
    /// <summary>The host, built and mapped but not started, for a test that measures its start.</summary>
    public static WebApplication Build(Action<WebApplicationBuilder> configure)
    {
        var builder = WebApplication.CreateBuilder();
        builder.WebHost.UseUrls("http://127.0.0.1:0");
        builder.Logging.SetMinimumLevel(LogLevel.None);
        builder.AddServiceDefaults();
        configure(builder);

        var app = builder.Build();
        app.MapDefaultEndpoints();
        return app;
    }

    /// <summary>The host, started.</summary>
    public static async Task<WebApplication> StartAsync(Action<WebApplicationBuilder> configure, CancellationToken ct)
    {
        var app = Build(configure);
        await app.StartAsync(ct);
        return app;
    }

    /// <summary>A client for the address the started host listens on.</summary>
    public static HttpClient ClientFor(WebApplication app) => new()
    {
        BaseAddress = new Uri(app.Services.GetRequiredService<IServer>().Features.Get<IServerAddressesFeature>()!.Addresses.First()),
    };
}
