using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;

using Yarp.ReverseProxy.Forwarder;

namespace NewStore.Gateway.Tests;

/// <summary>
/// The gateway in the test server at <see cref="Origin"/>, <see cref="GatewayKeycloak.GatewayOrigin"/> unless a test picks the plain
/// origin. Its sign-in talks to the real Keycloak and its sessions live in the real Redis. The destinations are not real: every
/// forwarded request ends in <see cref="Stub"/>, which records it.
/// </summary>
internal sealed class GatewayApp : NewStoreAppFactory<Program>
{
    public GatewayApp(GatewayKeycloak keycloak, string redisConnectionString)
    {
        Settings["Oidc:Authority"] = keycloak.Issuer;
        Settings["Oidc:ClientId"] = "gateway";
        Settings["Oidc:ClientSecret"] = RealmFile.ClientSecret("gateway");
        Settings["Oidc:RequireHttpsMetadata"] = "false";
        Settings["ConnectionStrings:Redis"] = redisConnectionString;
        Settings["Services:Catalog"] = "http://catalog.test";
        Settings["Services:Inventory"] = "http://inventory.test";
        Settings["Services:Orders"] = "http://orders.test";
        Settings["Services:Media"] = "http://media.test";
        Settings["Services:Delivery:0"] = "http://delivery-a.test";
        Settings["Services:Delivery:1"] = "http://delivery-b.test";
        Origin = GatewayKeycloak.GatewayOrigin;
        // The destinations are a stub, so probing them proves nothing; the health-check test turns it on with its own replies.
        Settings["Gateway:DestinationHealthChecks:Enabled"] = "false";
    }

    public StubHttpHandler Stub { get; } = new();

    /// <summary>
    /// Where the test server answers, and the gateway's one public origin. The scheme of this address is the scheme every request
    /// arrives with. Set it before the app starts.
    /// </summary>
    public string Origin
    {
        get;
        set
        {
            field = value;
            Settings["Gateway:PublicOrigins:0"] = value;
        }
    }

    /// <summary>Extra registrations for one test, applied after the gateway's own.</summary>
    public List<Action<IServiceCollection>> TestServices { get; } = [];

    protected override void ConfigureWebHost(IWebHostBuilder builder)
    {
        base.ConfigureWebHost(builder);
        builder.ConfigureTestServices(services =>
        {
            services.RemoveAll<IForwarderHttpClientFactory>();
            services.AddSingleton<IForwarderHttpClientFactory>(new StubForwarderHttpClientFactory(Stub));
            foreach (var configure in TestServices)
            {
                configure(services);
            }
        });
    }

    public HttpClient CreateBrowserClient() => CreateClient(new Microsoft.AspNetCore.Mvc.Testing.WebApplicationFactoryClientOptions
    {
        AllowAutoRedirect = false,
        HandleCookies = false,
        BaseAddress = new Uri(Origin),
    });

    private sealed class StubForwarderHttpClientFactory(StubHttpHandler stub) : IForwarderHttpClientFactory
    {
        public HttpMessageInvoker CreateClient(ForwarderHttpClientContext context) => new(stub);
    }
}
