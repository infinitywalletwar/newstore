using System.Text.Json;

using Confluent.Kafka;

using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Diagnostics.HealthChecks;
using Microsoft.Extensions.Logging;

using NewStore.Contracts.Inventory;

namespace NewStore.Inventory.Tests;

/// <summary>
/// Two Inventory hosts on one database and one Kafka, as two pods are (Phase 5, Review Focus 4). Their loops share the fixture's
/// fake clock, so one <c>Advance</c> wakes both copies of a loop at the same moment. The tests assert the outcome (what is in
/// the database, what is on the topic), never which host did the work.
/// </summary>
public sealed class TwoHostTests(ConditionalUpdateFixture fixture, KafkaServer kafka) : IClassFixture<ConditionalUpdateFixture>
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public async Task Two_hosts_release_an_expired_reservation_once()
    {
        await using var second = fixture.StartSecondHost();
        // A second host of its own that runs on the fixture's clock: one Advance wakes both sweepers.
        Assert.NotSame(fixture.Services, second.Services);
        Assert.Same(fixture.Clock, second.Services.GetRequiredService<TimeProvider>());
        var errorsBefore = ErrorCount();
        using var client = fixture.CreateClient();
        var edition = await client.CreateEditionAsync(copies: 40);
        var reservations = new List<ReservationDto>();
        for (var i = 0; i < 20; i++)
        {
            reservations.Add(await client.ReserveOkAsync(edition.Id));
        }

        Assert.Equal(20, (await client.GetEditionAsync(edition.Id)).CopiesLeft);

        // Both hosts' sweepers tick on this one advance.
        fixture.Clock.Advance(TimeSpan.FromMinutes(11));

        await EventuallyAsync(async () => (await client.GetEditionAsync(edition.Id)).CopiesLeft == 40, "the copies are back");

        // More ticks of both sweepers must change nothing: a copy returned twice would show as more than 40.
        for (var i = 0; i < 5; i++)
        {
            fixture.Clock.Advance(TimeSpan.FromSeconds(5));
            await Task.Delay(200, Ct);
        }

        Assert.Equal(40, (await client.GetEditionAsync(edition.Id)).CopiesLeft);
        foreach (var reservation in reservations)
        {
            Assert.Equal("Expired", (await client.GetReservationAsync(reservation.Id)).Status);
        }

        Assert.Equal(errorsBefore, ErrorCount());
    }

    [Fact]
    public async Task Two_hosts_publish_snapshots_that_leave_one_final_state()
    {
        await using var second = fixture.StartSecondHost();
        // The topic creator makes inventory.editions in the background (#294), and Consume throws on a topic that does not exist yet.
        // This comes before errorsBefore, because the health check service logs each Unhealthy answer of the wait at Error.
        await fixture.Services.WaitForCheckAsync("topics", HealthStatus.Healthy);
        var errorsBefore = ErrorCount();
        using var client = fixture.CreateClient();
        var edition = await client.CreateEditionAsync(copies: 10);
        var key = edition.Id.ToString();

        using var consumer = new ConsumerBuilder<string, string>(new ConsumerConfig
        {
            BootstrapServers = kafka.BootstrapServers,
            GroupId = $"two-host-snapshot-{Guid.NewGuid():N}",
            AutoOffsetReset = AutoOffsetReset.Earliest,
            EnableAutoCommit = false,
        }).Build();
        consumer.Subscribe(EditionSnapshot.Topic);
        var seen = new List<EditionSnapshot>();

        // First state, then a change, then each state must reach the topic. One step of the clock runs each loop of both hosts once.
        await WaitForSnapshotAsync(consumer, seen, key, s => s.CopiesLeft == 10);
        await client.ReserveOkAsync(edition.Id);
        await client.ReserveOkAsync(edition.Id);
        await WaitForSnapshotAsync(consumer, seen, key, s => s.CopiesLeft == 8);

        // Let both publishers and relays run more: a copy that published a second time would add a version, not change the end.
        for (var i = 0; i < 5; i++)
        {
            fixture.Clock.Advance(TimeSpan.FromSeconds(2));
            Drain(consumer, seen, key, TimeSpan.FromMilliseconds(300));
        }

        // What a consumer ends on: Catalog keeps the highest version (its upsert has WHERE version < excluded.version), so a late
        // message from the other relay cannot change it. Kafka's physically last message need not be that one: two relays may
        // publish version 2 before version 1.
        var final = seen.MaxBy(s => s.Version)!;
        var current = await client.GetEditionAsync(edition.Id);
        Assert.Equal(current.CopiesLeft, final.CopiesLeft);
        Assert.Equal(current.Price, final.Price);
        Assert.Equal(current.CopiesTotal, final.CopiesTotal);
        // Versions are never repeated for one edition: the advisory lock lets one pass run at a time.
        Assert.Equal(seen.Count, seen.Select(s => s.Version).Distinct().Count());
        Assert.Equal(errorsBefore, ErrorCount());
    }

    /// <summary>
    /// Errors logged so far by any host. A test takes it after the second host started and compares at the end: EF logs an error
    /// when the first migration looks for a history table that does not exist yet, and that one is not the loops'.
    /// </summary>
    private int ErrorCount() => fixture.Logs.Snapshot().Count(l => l.Level >= LogLevel.Error);

    private async Task WaitForSnapshotAsync(
        IConsumer<string, string> consumer, List<EditionSnapshot> seen, string key, Func<EditionSnapshot, bool> match)
    {
        var deadline = DateTime.UtcNow.AddSeconds(30);
        while (DateTime.UtcNow < deadline)
        {
            fixture.Clock.Advance(TimeSpan.FromSeconds(2));
            Drain(consumer, seen, key, TimeSpan.FromMilliseconds(300));
            if (seen.Any(match))
            {
                return;
            }
        }

        Assert.Fail("No matching snapshot reached the topic within 30 s.");
    }

    private static void Drain(IConsumer<string, string> consumer, List<EditionSnapshot> seen, string key, TimeSpan wait)
    {
        while (consumer.Consume(wait) is { } result)
        {
            if (result.Message.Key == key)
            {
                seen.Add(JsonSerializer.Deserialize<EditionSnapshot>(result.Message.Value)!);
            }
        }
    }

    private static async Task EventuallyAsync(Func<Task<bool>> condition, string what)
    {
        var deadline = DateTime.UtcNow.AddSeconds(30);
        while (DateTime.UtcNow < deadline)
        {
            if (await condition())
            {
                return;
            }

            await Task.Delay(100, Ct);
        }

        Assert.Fail($"Not within 30 s: {what}.");
    }
}
