using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Extensions.DependencyInjection;

using NewStore.ServiceDefaults.Security;

namespace NewStore.Community.Tests;

public class AuthSettingsTests(KafkaServer kafka)
{
    private const string Route = "/test/signed-in";

    [Fact]
    public async Task A_token_for_another_audience_is_refused()
    {
        var ct = TestContext.Current.CancellationToken;
        // Checking a token reads neither the database nor Redis, so both may point at closed ports.
        await using var community = new NewStoreAppFactory<Program>
        {
            Settings =
            {
                ["ConnectionStrings:Community"] = "Host=127.0.0.1;Port=1;Database=community;Username=community;Password=community;Timeout=2",
                ["ConnectionStrings:Redis"] = "127.0.0.1:1",
            },
        }.UseKafka(kafka);
        // NewStoreAppFactory adds "gateway" to Auth:UserClients, which would hide a missing line in appsettings.json. Without it, the
        // 200 below needs both lines of the file: the audience "community" and the user client "gateway".
        community.Settings.Remove("Auth:UserClients:0");
        await using var app = community.WithWebHostBuilder(host =>
            host.ConfigureTestServices(services => services.AddSingleton<IStartupFilter, SignedInRoute>()));
        using var client = app.CreateClient();
        var userId = Guid.NewGuid();

        var forCatalog = await client.WithBearer(TestTokens.User(userId, "catalog")).GetAsync(Route, ct);
        var forCommunity = await client.WithBearer(TestTokens.User(userId, "community")).GetAsync(Route, ct);

        Assert.Equal(HttpStatusCode.Unauthorized, forCatalog.StatusCode);
        Assert.Equal(HttpStatusCode.OK, forCommunity.StatusCode);
    }

    /// <summary>
    /// Community has no endpoint of its own yet, so the test adds one: <see cref="Route"/>, which needs <see cref="Policies.SignedIn"/>.
    /// A startup filter puts it in front of Community's own pipeline, on a branch with its own routing, and it runs on Community's
    /// services, so the token is checked with Community's settings.
    /// </summary>
    private sealed class SignedInRoute : IStartupFilter
    {
        public Action<IApplicationBuilder> Configure(Action<IApplicationBuilder> next) => app =>
        {
            app.Map(Route, branch =>
            {
                branch.UseRouting();
                branch.UseAuthentication();
                branch.UseAuthorization();
                branch.UseEndpoints(endpoints => endpoints.MapGet("/", () => "signed in").RequireAuthorization(Policies.SignedIn));
            });
            next(app);
        };
    }
}
