using System.Diagnostics;

using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Hosting.Server;
using Microsoft.AspNetCore.Hosting.Server.Features;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Diagnostics.HealthChecks;
using Microsoft.Extensions.Logging;

using NewStore.ServiceDefaults;

using Xunit.Sdk;

namespace NewStore.Messaging.Tests;

/// <summary>
/// The shared readiness waits (<see cref="Readiness"/>), against a bare host with the services' own <c>/health/ready</c>
/// (<c>MapDefaultEndpoints</c>) and a check whose answers the test scripts: it answers each status in its list once, then the last
/// one forever. A script that changes on the third question shows the wait asked again instead of trusting the first answer.
/// </summary>
public sealed class ReadinessWaitTests
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Theory]
    [InlineData(HealthStatus.Unhealthy, HealthStatus.Healthy)]   // 503 Unhealthy, then 200 Healthy
    [InlineData(HealthStatus.Healthy, HealthStatus.Degraded)]    // a 200 alone is not enough: the body must say Degraded
    public async Task Readiness_wait_asks_until_the_expected_status(HealthStatus before, HealthStatus after)
    {
        var script = new ScriptedCheck(before, before, after);
        await using var app = await StartAsync(script);
        using var client = ClientFor(app);

        await client.WaitForReadinessAsync(after);

        Assert.Equal(3, script.Calls);
    }

    [Fact]
    public async Task Readiness_wait_fails_with_the_last_answer_after_its_limit()
    {
        await using var app = await StartAsync(new ScriptedCheck(HealthStatus.Unhealthy));
        using var client = ClientFor(app);

        var failure = await Assert.ThrowsAnyAsync<XunitException>(
            () => client.WaitForReadinessAsync(HealthStatus.Healthy, TimeSpan.FromSeconds(3)));

        // True however many questions fit in the limit: only the first answer has to come within it, and it is the same every time.
        // That the wait asks again is shown by the tests that count calls.
        Assert.Contains("/health/ready did not answer 200 Healthy within 3 s", failure.Message, StringComparison.Ordinal);
        Assert.Contains("the last answer was 503 Unhealthy", failure.Message, StringComparison.Ordinal);
    }

    [Fact]
    public async Task Readiness_wait_ends_at_its_limit_when_a_question_hangs()
    {
        var script = new ScriptedCheck(HealthStatus.Unhealthy, ScriptedCheck.Hangs);
        await using var app = await StartAsync(script);
        using var client = ClientFor(app);
        var waited = Stopwatch.StartNew();

        var failure = await Assert.ThrowsAnyAsync<XunitException>(
            () => client.WaitForReadinessAsync(HealthStatus.Healthy, TimeSpan.FromSeconds(3)));

        Assert.Contains("/health/ready did not answer 200 Healthy within 3 s", failure.Message, StringComparison.Ordinal);
        Assert.Contains(
            "the question still open at the limit got no answer, and the last answer was 503 Unhealthy", failure.Message, StringComparison.Ordinal);
        Assert.Equal(2, script.Calls);
        // Far from HttpClient's own 100 s timeout, which is where a hung question would end without the wait's limit.
        Assert.True(waited.Elapsed < TimeSpan.FromSeconds(20), $"The wait took {waited.Elapsed}.");
    }

    [Fact]
    public async Task Readiness_wait_reports_a_cancellation_that_is_not_its_limit_as_what_it_is()
    {
        await using var app = await StartAsync(new ScriptedCheck(ScriptedCheck.Hangs));
        using var client = ClientFor(app);
        client.Timeout = TimeSpan.FromSeconds(1);   // the client gives up long before the wait's limit

        var error = await Assert.ThrowsAsync<TaskCanceledException>(
            () => client.WaitForReadinessAsync(HealthStatus.Healthy, TimeSpan.FromSeconds(10)));

        Assert.Contains("HttpClient.Timeout", error.Message, StringComparison.Ordinal);
    }

    [Fact]
    public async Task Readiness_wait_refuses_to_wait_for_unhealthy()
    {
        await using var app = await StartAsync(new ScriptedCheck(HealthStatus.Unhealthy));
        using var client = ClientFor(app);

        // Unhealthy is what every check says before it has started, so a wait for it would pass for the wrong reason.
        await Assert.ThrowsAsync<ArgumentOutOfRangeException>(() => client.WaitForReadinessAsync(HealthStatus.Unhealthy));
    }

    [Fact]
    public async Task Check_wait_asks_one_check_until_it_reports_the_expected_status()
    {
        var script = new ScriptedCheck(HealthStatus.Unhealthy, HealthStatus.Unhealthy, HealthStatus.Healthy);
        var broken = new ScriptedCheck(HealthStatus.Unhealthy);
        await using var app = await StartAsync(script, broken);

        await app.Services.WaitForCheckAsync(ScriptedCheck.Name, HealthStatus.Healthy);

        Assert.Equal(3, script.Calls);
        // Only the named check runs, so another check that stays Unhealthy neither holds the wait up nor is asked.
        Assert.Equal(0, broken.Calls);
    }

    [Fact]
    public async Task Check_wait_fails_with_the_last_result_after_its_limit()
    {
        await using var app = await StartAsync(new ScriptedCheck(HealthStatus.Unhealthy));

        var failure = await Assert.ThrowsAnyAsync<XunitException>(
            () => app.Services.WaitForCheckAsync(ScriptedCheck.Name, HealthStatus.Healthy, TimeSpan.FromSeconds(3)));

        Assert.Contains($"The health check {ScriptedCheck.Name} did not report Healthy within 3 s", failure.Message, StringComparison.Ordinal);
        Assert.Contains("the last answer was Unhealthy (scripted)", failure.Message, StringComparison.Ordinal);
    }

    [Fact]
    public async Task Check_wait_fails_at_once_for_a_check_that_does_not_exist()
    {
        await using var app = await StartAsync(new ScriptedCheck(HealthStatus.Healthy));

        var failure = await Assert.ThrowsAnyAsync<XunitException>(() => app.Services.WaitForCheckAsync("no-such-check", HealthStatus.Healthy));

        Assert.Contains("No health check is named no-such-check", failure.Message, StringComparison.Ordinal);
    }

    private static async Task<WebApplication> StartAsync(ScriptedCheck check, ScriptedCheck? other = null)
    {
        var builder = WebApplication.CreateBuilder();
        builder.WebHost.UseUrls("http://127.0.0.1:0");
        builder.Logging.SetMinimumLevel(LogLevel.None);
        builder.AddServiceDefaults();
        var health = builder.Services.AddHealthChecks().AddCheck(ScriptedCheck.Name, check);
        if (other is not null)
        {
            health.AddCheck("other", other);
        }

        var app = builder.Build();
        app.MapDefaultEndpoints();
        await app.StartAsync(Ct);
        return app;
    }

    private static HttpClient ClientFor(WebApplication app) => new()
    {
        BaseAddress = new Uri(app.Services.GetRequiredService<IServer>().Features.Get<IServerAddressesFeature>()!.Addresses.First()),
    };

    /// <summary>
    /// Answers its statuses in order, one per call, then repeats the last; counts the calls. <see cref="Hangs"/> in the list is a call
    /// that never answers: it ends only when its request is cancelled.
    /// </summary>
    private sealed class ScriptedCheck(params HealthStatus?[] answers) : IHealthCheck
    {
        public const string Name = "scripted";

        public static HealthStatus? Hangs => null;

        private int _calls;

        public int Calls => Volatile.Read(ref _calls);

        public async Task<HealthCheckResult> CheckHealthAsync(HealthCheckContext context, CancellationToken cancellationToken = default)
        {
            var call = Interlocked.Increment(ref _calls);
            if (answers[Math.Min(call, answers.Length) - 1] is not { } status)
            {
                await Task.Delay(Timeout.InfiniteTimeSpan, cancellationToken);
                throw new UnreachableException("An endless delay ended without being cancelled.");
            }

            return new HealthCheckResult(status, "scripted");
        }
    }
}
