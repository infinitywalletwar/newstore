using System.Diagnostics;
using System.Net;

using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Hosting.Server;
using Microsoft.AspNetCore.Hosting.Server.Features;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Diagnostics.HealthChecks;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;

using NewStore.Messaging.Kafka;
using NewStore.ServiceDefaults;

namespace NewStore.Messaging.Tests;

/// <summary>
/// A service whose Kafka cannot be reached (#240). The test needs no container: the address is a closed port. Before the fix,
/// <c>TopicCreator</c> held the host's start for about 5 minutes, and the cluster's startup probe (60 s) restarted the pod first.
/// </summary>
public class UnreachableKafkaTests
{
    // The startup probe allows 60 s (deploy/helm/newstore-service). A live answer must come far inside it.
    private static readonly TimeSpan s_liveBudget = TimeSpan.FromSeconds(10);

    // 3 x RelayInterval (1 s) + ProduceTimeout (5 s): the outbox-relay live check's window.
    private static readonly TimeSpan s_heartbeatWindow = TimeSpan.FromSeconds(8);

    // Where nothing listens, so connecting fails at once ("connection refused") and no test waits for a DNS or TCP timeout.
    private const string ClosedPort = "127.0.0.1:1";

    [Fact(Timeout = 60_000)]
    public async Task A_host_whose_kafka_is_unreachable_answers_live_at_once_and_is_not_ready()
    {
        var ct = TestContext.Current.CancellationToken;
        var builder = WebApplication.CreateBuilder();
        builder.WebHost.UseUrls("http://127.0.0.1:0");
        builder.Logging.SetMinimumLevel(LogLevel.None);
        builder.Configuration["Messaging:BootstrapServers"] = ClosedPort;
        builder.AddServiceDefaults();
        builder.Services.AddDbContext<ThingsDbContext>(o => o.UseNpgsql("Host=127.0.0.1;Port=1;Timeout=1"));
        builder.AddMessaging<ThingsDbContext>(m => m.AddTopic("things", 3));
        await using var app = builder.Build();
        app.MapDefaultEndpoints();

        var started = Stopwatch.StartNew();
        await app.StartAsync(ct);
        try
        {
            using var client = new HttpClient
            {
                BaseAddress = new Uri(app.Services.GetRequiredService<IServer>().Features.Get<IServerAddressesFeature>()!.Addresses.First()),
            };

            var live = await client.GetAsync("/health/live", ct);
            var elapsed = started.Elapsed;
            var ready = await client.GetAsync("/health/ready", ct);

            Assert.Equal(HttpStatusCode.OK, live.StatusCode);
            Assert.True(elapsed < s_liveBudget, $"The host took {elapsed.TotalSeconds:F1} s to answer /health/live.");
            Assert.Equal(HttpStatusCode.ServiceUnavailable, ready.StatusCode);

            // The outbox relay's live check turns Unhealthy 8 s after its last stamp (3 x RelayInterval + ProduceTimeout). While
            // the topics are missing the relay only waits, so liveness stays 200 only if the waiting loop stamps. Probe for
            // longer than that window, as the kubelet's liveness probe would.
            var until = DateTime.UtcNow + s_heartbeatWindow + TimeSpan.FromSeconds(3);
            while (DateTime.UtcNow < until)
            {
                await Task.Delay(TimeSpan.FromSeconds(1), ct);
                var again = await client.GetAsync("/health/live", ct);
                Assert.True(again.StatusCode == HttpStatusCode.OK, $"/health/live was {(int)again.StatusCode} {started.Elapsed.TotalSeconds:F0} s after the start.");
            }


            // The readiness endpoint says only "Unhealthy", so ask the health check service which check is the reason.
            var report = await app.Services.GetRequiredService<HealthCheckService>().CheckHealthAsync(cancellationToken: ct);
            Assert.Equal(HealthStatus.Unhealthy, report.Entries["topics"].Status);
            Assert.Equal(HealthStatus.Healthy, report.Entries["self"].Status);
        }
        finally
        {
            await app.StopAsync(CancellationToken.None);
        }
    }

    [Fact(Timeout = 60_000)]
    public async Task Stopping_the_topic_creator_is_prompt_while_kafka_is_unreachable()
    {
        var ct = TestContext.Current.CancellationToken;
        var registry = new MessagingRegistry();
        registry.AddTopic("things", 1);
        var options = Options.Create(new MessagingOptions { BootstrapServers = ClosedPort, ClientId = "test" });
        var state = new TopicsState();
        using var creator = new TopicCreator(registry, options, state, NullLogger<TopicCreator>.Instance);

        // StartAsync returns at once: the work is in the background.
        var startedAt = Stopwatch.StartNew();
        await creator.StartAsync(ct);
        Assert.True(startedAt.Elapsed < TimeSpan.FromSeconds(2), "StartAsync waited for Kafka.");

        // Let one attempt begin, then stop in the middle of it.
        await Task.Delay(TimeSpan.FromSeconds(1), ct);
        var stoppedAt = Stopwatch.StartNew();
        await creator.StopAsync(CancellationToken.None);

        Assert.True(stoppedAt.Elapsed < TimeSpan.FromSeconds(3), $"Stopping took {stoppedAt.Elapsed.TotalSeconds:F1} s.");
        Assert.False(state.IsReady);
    }

    [Fact]
    public async Task A_service_without_topics_is_ready_at_once()
    {
        var options = Options.Create(new MessagingOptions { BootstrapServers = ClosedPort, ClientId = "test" });
        var state = new TopicsState();
        using var creator = new TopicCreator(new MessagingRegistry(), options, state, NullLogger<TopicCreator>.Instance);

        await creator.StartAsync(TestContext.Current.CancellationToken);

        await state.Ready.WaitAsync(TimeSpan.FromSeconds(5), TestContext.Current.CancellationToken);
        Assert.True(state.IsReady);
        await creator.StopAsync(CancellationToken.None);
    }
}
