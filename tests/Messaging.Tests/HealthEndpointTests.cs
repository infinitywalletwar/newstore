using System.Net;

using Microsoft.AspNetCore.Builder;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Diagnostics.HealthChecks;

using NewStore.ServiceDefaults.HealthChecks;

namespace NewStore.Messaging.Tests;

/// <summary>
/// Which checks the two endpoints of <c>MapDefaultEndpoints</c> run, against a <see cref="BareHost"/>: <c>/health/live</c> runs
/// the checks tagged <see cref="HealthCheckExtensions.LiveTag"/>, and <c>/health/ready</c> every other one. A loop that stops is
/// liveness's to cure with a restart; it must not also take the copy out of service while it still serves.
/// </summary>
public sealed class HealthEndpointTests
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public async Task A_failing_live_check_fails_liveness_and_leaves_readiness_alone()
    {
        await using var app = await StartAsync(live: HealthStatus.Unhealthy, untagged: HealthStatus.Healthy);
        using var client = BareHost.ClientFor(app);

        Assert.Equal((HttpStatusCode.ServiceUnavailable, "Unhealthy"), await AskAsync(client, "/health/live"));
        Assert.Equal((HttpStatusCode.OK, "Healthy"), await AskAsync(client, "/health/ready"));
    }

    [Fact]
    public async Task A_failing_untagged_check_fails_readiness_and_leaves_liveness_alone()
    {
        await using var app = await StartAsync(live: HealthStatus.Healthy, untagged: HealthStatus.Unhealthy);
        using var client = BareHost.ClientFor(app);

        Assert.Equal((HttpStatusCode.OK, "Healthy"), await AskAsync(client, "/health/live"));
        Assert.Equal((HttpStatusCode.ServiceUnavailable, "Unhealthy"), await AskAsync(client, "/health/ready"));
    }

    /// <summary>The services' defaults (they add <c>self</c>, tagged live and always Healthy) and one check of each kind.</summary>
    private static Task<WebApplication> StartAsync(HealthStatus live, HealthStatus untagged) =>
        BareHost.StartAsync(
            builder => builder.Services.AddHealthChecks()
                .AddCheck("loop", () => new HealthCheckResult(live), [HealthCheckExtensions.LiveTag])
                .AddCheck("dependency", () => new HealthCheckResult(untagged)),
            Ct);

    private static async Task<(HttpStatusCode Status, string Body)> AskAsync(HttpClient client, string path)
    {
        using var response = await client.GetAsync(path, Ct);
        return (response.StatusCode, await response.Content.ReadAsStringAsync(Ct));
    }
}
