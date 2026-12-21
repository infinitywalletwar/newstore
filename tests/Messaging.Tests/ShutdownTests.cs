using System.Diagnostics;
using System.Diagnostics.Metrics;
using System.Net;
using System.Net.Sockets;
using System.Text.Json;

using Confluent.Kafka;
using Confluent.Kafka.Admin;

using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;

using NewStore.Messaging.Outbox;
using NewStore.ServiceDefaults;

using OpenTelemetry;
using OpenTelemetry.Exporter;
using OpenTelemetry.Trace;

namespace NewStore.Messaging.Tests;

/// <summary>
/// What a pod does on SIGTERM, as far as the host's numbers, telemetry and messaging go (Phase 5, topic "probes and graceful
/// shutdown"). <c>StopAsync</c> is what the host runs when <c>ConsoleLifetime</c> gets the signal, so these tests stop a host the
/// same way.
/// </summary>
public class ShutdownTests(PostgresServer postgres, KafkaServer kafka)
{
    private static readonly TimeSpan s_wait = TimeSpan.FromSeconds(30);

    private static readonly Action<ILogger, Exception?> s_logOneLine =
        LoggerMessage.Define(LogLevel.Information, new EventId(1), "One line for the collector.");

    [Fact]
    public void Service_defaults_write_the_shutdown_timeout_down()
    {
        // The chart's grace period (45 s) is the preStop sleep (5 s) plus this value plus room: the two numbers belong together.
        var builder = Host.CreateEmptyApplicationBuilder(new HostApplicationBuilderSettings());
        // Something else set it first (an operator's configuration, a library): the defaults must still win, so a pod's numbers hold.
        builder.Services.Configure<HostOptions>(o => o.ShutdownTimeout = TimeSpan.FromSeconds(1));
        builder.AddServiceDefaults();
        using var host = builder.Build();

        var hostOptions = host.Services.GetRequiredService<IOptions<HostOptions>>().Value;

        Assert.Equal(ServiceDefaultsExtensions.ShutdownTimeout, hostOptions.ShutdownTimeout);
        Assert.Equal(TimeSpan.FromSeconds(30), ServiceDefaultsExtensions.ShutdownTimeout);
    }

    [Fact]
    public async Task A_host_stops_within_the_flush_bound_when_the_collector_does_not_answer()
    {
        var ct = TestContext.Current.CancellationToken;
        // A collector that never answers, as a hung one or a black-holed address does: the kernel completes the connection (the
        // listener's backlog), nobody reads, so an export waits for its own timeout: OtlpExporterOptions.TimeoutMilliseconds,
        // OTEL_EXPORTER_OTLP_TIMEOUT, "?? 10000" when unset (https://github.com/open-telemetry/opentelemetry-dotnet/blob/core-1.21.0/src/OpenTelemetry.Exporter.OpenTelemetryProtocol/OtlpExporterOptions.cs).
        var collector = new TcpListener(IPAddress.Loopback, 0);
        collector.Start();
        try
        {
            var builder = Host.CreateApplicationBuilder();
            builder.Configuration["OTEL_EXPORTER_OTLP_ENDPOINT"] = $"http://127.0.0.1:{((IPEndPoint)collector.LocalEndpoint).Port}";
            builder.AddServiceDefaults();
            using var host = builder.Build();
            await host.StartAsync(ct);

            // One record of each signal, so each of the three providers has something to send when the host stops.
            using (var source = new ActivitySource("NewStore.ShutdownTest"))
            {
                source.StartActivity("work")?.Dispose();
            }

            using var meter = new Meter("NewStore.ShutdownTest");
            meter.CreateCounter<long>("shutdown_test.things").Add(1);
            s_logOneLine(host.Services.GetRequiredService<ILogger<ShutdownTests>>(), null);

            // What a pod does after SIGTERM: the host stops, then Program's end disposes it, and the process exits.
            var stopwatch = Stopwatch.StartNew();
            await host.StopAsync(ct);
            host.Dispose();
            stopwatch.Stop();

            TestContext.Current.TestOutputHelper?.WriteLine($"The host stopped and was disposed in {stopwatch.Elapsed.TotalSeconds:F1} s.");
            // Before the bound the three providers flushed on dispose, each waiting up to its own 5 s: 13.9 s on the Mac.
            Assert.True(
                stopwatch.Elapsed < ServiceDefaultsExtensions.TelemetryFlushTimeout + TimeSpan.FromSeconds(2),
                $"The host took {stopwatch.Elapsed.TotalSeconds:F1} s to stop with a silent collector.");
        }
        finally
        {
            collector.Stop();
        }
    }

    [Fact]
    public async Task The_last_span_reaches_a_healthy_exporter_when_the_host_stops()
    {
        var ct = TestContext.Current.CancellationToken;
        var exported = new List<Activity>();
        var name = $"last-{Guid.NewGuid():N}";
        var builder = Host.CreateApplicationBuilder();
        builder.AddServiceDefaults();
        // A batch processor whose next scheduled export is a minute away: only the flush when the host stops sends the span in
        // time.
        builder.Services.AddOpenTelemetry().WithTracing(tracing => tracing.AddProcessor(
            new BatchActivityExportProcessor(new InMemoryExporter<Activity>(exported), scheduledDelayMilliseconds: 60_000)));
        using var host = builder.Build();
        await host.StartAsync(ct);

        using (var source = new ActivitySource("NewStore.ShutdownTest"))
        {
            source.StartActivity(name)?.Dispose();
        }

        await host.StopAsync(ct);

        // Before the container disposes the provider: the bounded flush at the end of the stop has sent it.
        Assert.Contains(exported, activity => activity.DisplayName == name);
    }

    [Fact]
    public async Task Stopping_a_consumer_leaves_the_group_at_once()
    {
        var ct = TestContext.Current.CancellationToken;
        var scenario = await Scenario.CreateAsync(postgres, kafka);
        var host = await scenario.StartHostAsync(
            scenario.ClientId,
            b => b.AddHandler<ThingCreated, CreateThingHandler>(scenario.Topic),
            services: s => s.AddSingleton(new HandlerProbe()));
        using var admin = new AdminClientBuilder(new AdminClientConfig { BootstrapServers = scenario.BootstrapServers }).Build();
        try
        {
            // The host starts before the topics exist (#240), so the group may not exist yet: describing it fails until the
            // consumer has joined.
            await Scenario.EventuallyAsync(
                async () =>
                {
                    try
                    {
                        return await MemberCountAsync(admin, scenario.ClientId) == 1;
                    }
                    catch (DescribeConsumerGroupsException ex) when (ex.Results.ConsumerGroupDescriptions.All(
                        d => d.Error.Code is ErrorCode.NotCoordinatorForGroup or ErrorCode.GroupIdNotFound
                            or ErrorCode.GroupLoadInProgress or ErrorCode.GroupCoordinatorNotAvailable))
                    {
                        // Measured against the test broker: a group that does not exist yet answers NotCoordinatorForGroup. The two Coordinator codes
                        // are the answers while the broker is still setting up its group coordinator (not measured).
                        // Any other error code is a real failure and is rethrown.
                        return false;
                    }
                },
                s_wait,
                "the consumer has joined its group");
        }
        finally
        {
            // The session timeout is 45 s (librdkafka's default, "session.timeout.ms", not changed here): a member that only vanished
            // would stay that long. Close() "alerts the group coordinator that the consumer is exiting the group", so it leaves at once.
            await host.StopAsync(ct);
            host.Dispose();
        }

        await Scenario.EventuallyAsync(
            async () => await MemberCountAsync(admin, scenario.ClientId) == 0, TimeSpan.FromSeconds(5), "the group has no member");
    }

    [Fact]
    public async Task Stopping_the_relay_leaves_unsent_rows_for_another_relay()
    {
        var ct = TestContext.Current.CancellationToken;
        const int Rows = 600;
        var scenario = await Scenario.CreateAsync(postgres, kafka);
        var ids = new List<Guid>();
        await using (var seed = scenario.OpenContext())
        {
            for (var i = 0; i < Rows; i++)
            {
                var created = ThingCreated.New($"thing-{i}");
                ids.Add(created.EventId);
                seed.Add(new OutboxMessage
                {
                    Id = created.EventId,
                    Topic = scenario.Topic,
                    Key = created.ThingId.ToString(),
                    Type = typeof(ThingCreated).FullName!,
                    Payload = JsonSerializer.Serialize(created),
                    OccurredAt = created.OccurredAt,
                });
            }

            await seed.SaveChangesAsync(ct);
        }

        // One row per batch, so a stop finds the relay with most of the table still unsent.
        using var first = await scenario.StartHostAsync("relay-a", options: o => o.RelayBatchSize = 1);
        await using var probe = scenario.OpenContext();
        await Scenario.EventuallyAsync(
            async () => await probe.Set<OutboxMessage>().AsNoTracking().AnyAsync(m => m.PublishedAt != null, ct),
            s_wait,
            "the first relay has published a row");

        await first.StopAsync(ct);

        var leftBehind = await probe.Set<OutboxMessage>().AsNoTracking().CountAsync(m => m.PublishedAt == null, ct);
        Assert.InRange(leftBehind, 1, Rows - 1);

        // A second relay, as another pod, takes what is left.
        using var second = await scenario.StartHostAsync("relay-b", options: o => o.RelayBatchSize = 50);
        await Scenario.EventuallyAsync(
            async () => !await probe.Set<OutboxMessage>().AsNoTracking().AnyAsync(m => m.PublishedAt == null, ct),
            s_wait,
            "the second relay has published every row");

        // Every message reached the topic. A message may be there twice (a stop between Kafka's acknowledgement and the commit is
        // a duplicate, which the consumer's inbox absorbs), so the test counts duplicates and does not limit them.
        var (distinct, total) = await ReadTopicAsync(scenario, ids, s_wait);
        var summary = $"{Rows} rows, {distinct} distinct message ids on the topic, {total - distinct} duplicate(s).";
        TestContext.Current.TestOutputHelper?.WriteLine(summary);
        Assert.Equal(Rows, distinct);
    }

    private static async Task<int> MemberCountAsync(IAdminClient admin, string group)
    {
        var result = await admin.DescribeConsumerGroupsAsync([group], new DescribeConsumerGroupsOptions { RequestTimeout = TimeSpan.FromSeconds(5) });
        return result.ConsumerGroupDescriptions.Single().Members.Count;
    }

    /// <summary>Reads the topic until every id was seen or the time ran out, then a little more, to count duplicates.</summary>
    private static async Task<(int Distinct, int Total)> ReadTopicAsync(Scenario scenario, List<Guid> expected, TimeSpan timeout)
    {
        using var consumer = new ConsumerBuilder<string, string>(new ConsumerConfig
        {
            BootstrapServers = scenario.BootstrapServers,
            GroupId = $"shutdown-reader-{Guid.NewGuid():N}",
            AutoOffsetReset = AutoOffsetReset.Earliest,
            EnableAutoCommit = false,
        }).Build();
        consumer.Subscribe(scenario.Topic);

        var want = expected.ToHashSet();
        var seen = new HashSet<Guid>();
        var total = 0;
        var deadline = DateTime.UtcNow + timeout;
        var allSeenAt = (DateTime?)null;
        while (DateTime.UtcNow < deadline && (allSeenAt is null || DateTime.UtcNow < allSeenAt + TimeSpan.FromSeconds(2)))
        {
            var result = consumer.Consume(TimeSpan.FromMilliseconds(200));
            if (result is null)
            {
                await Task.Yield();
                continue;
            }

            total++;
            var id = Guid.Parse(Scenario.Header(result, "message-id"));
            if (want.Contains(id))
            {
                seen.Add(id);
            }

            if (seen.Count == want.Count)
            {
                allSeenAt ??= DateTime.UtcNow;
            }
        }

        return (seen.Count, total);
    }
}
