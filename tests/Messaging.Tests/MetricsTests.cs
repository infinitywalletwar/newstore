using Microsoft.Extensions.DependencyInjection;

using NewStore.Messaging.Telemetry;
using NewStore.TestSupport;

namespace NewStore.Messaging.Tests;

public class MetricsTests(PostgresServer postgres, KafkaServer kafka)
{
    private static readonly TimeSpan s_wait = TimeSpan.FromSeconds(30);

    private static IEnumerable<(string Instrument, double Value, IReadOnlyDictionary<string, object?> Tags)> ForTopic(
        MetricRecorder recorder, string instrument, string topic) =>
        recorder.Measurements(instrument).Where(m => Equals(m.Tags.GetValueOrDefault("messaging.destination.name"), topic));

    [Fact]
    public async Task Published_event_records_its_wait_in_the_outbox()
    {
        using var recorder = new MetricRecorder("NewStore.Messaging");
        var scenario = await Scenario.CreateAsync(postgres, kafka);
        using var host = await scenario.StartHostAsync();

        await Scenario.CreateThingAsync(host, ThingCreated.New(), scenario.Topic);
        await Scenario.EventuallyAsync(
            () => Task.FromResult(ForTopic(recorder, "messaging.outbox.publish_delay", scenario.Topic).Any()), s_wait, "the relay published");

        var measurement = Assert.Single(ForTopic(recorder, "messaging.outbox.publish_delay", scenario.Topic));
        Assert.InRange(measurement.Value, 0, 30);
    }

    [Fact]
    public async Task Handled_duplicate_ignored_retried_and_dead_lettered_are_told_apart()
    {
        using var recorder = new MetricRecorder("NewStore.Messaging");
        var scenario = await Scenario.CreateAsync(postgres, kafka);
        var plan = new FlakyPlan(failuresPerMessage: 1);
        plan.FailingNames.Add("flaky");
        using var host = await scenario.StartHostAsync(
            scenario.ClientId,
            b =>
            {
                b.AddHandler<ThingCreated, OutcomeHandler>(scenario.Topic);
                b.AddIgnoredType<ThingArchived>(scenario.Topic);
            },
            o =>
            {
                o.TransientRetryPause = TimeSpan.FromMilliseconds(50);
                o.MaxTransientRetryPause = TimeSpan.FromMilliseconds(200);
                // One attempt, so the poison message ends in one dead-lettered measurement and no retried one.
                o.MaxHandlerAttempts = 1;
            },
            s => s.AddSingleton(plan));

        // "flaky" fails once (retried), then is handled; its second copy has the same id (duplicate).
        var flaky = ThingCreated.New("flaky");
        var archived = ThingArchived.New();
        var poison = ThingCreated.New("poison");
        await scenario.ProduceAsync(scenario.Topic, flaky, times: 2, key: "k");
        await kafka.PublishAsync(scenario.Topic, "k", archived, TestContext.Current.CancellationToken);
        await scenario.ProduceAsync(scenario.Topic, poison, key: "k");

        await Scenario.EventuallyAsync(
            () => Task.FromResult(ForTopic(recorder, "messaging.process.duration", scenario.Topic).Select(m => m.Tags["outcome"]).Distinct().Count() == 5),
            s_wait, "all five outcomes were recorded");

        var outcomes = ForTopic(recorder, "messaging.process.duration", scenario.Topic).Select(m => (string)m.Tags["outcome"]!).Order().ToArray();
        Assert.Equal(["dead_lettered", "duplicate", "handled", "ignored", "retried"], outcomes);
    }

    [Fact]
    public void Histograms_advise_buckets_in_seconds()
    {
        foreach (var advice in new[] { MessagingTelemetry.PublishDelay.Advice, MessagingTelemetry.ProcessDuration.Advice })
        {
            Assert.NotNull(advice);
            var buckets = advice.HistogramBucketBoundaries!;
            Assert.Equal(0.005, buckets[0]);
            Assert.Equal(60, buckets[^1]);
        }
    }
}

/// <summary>Fails transiently as the plan says, throws for "poison", and writes a row otherwise.</summary>
public sealed class OutcomeHandler(ThingsDbContext context, FlakyPlan plan) : IIntegrationEventHandler<ThingCreated>
{
    public Task HandleAsync(ThingCreated integrationEvent, CancellationToken cancellationToken)
    {
        if (plan.ShouldFail(integrationEvent))
        {
            throw new TransientFailureException("The dependency is down.");
        }

        if (integrationEvent.Name == "poison")
        {
            throw new InvalidOperationException("This message can never be handled.");
        }

        context.Things.Add(new Thing { Id = integrationEvent.ThingId, Name = integrationEvent.Name });
        return Task.CompletedTask;
    }
}
