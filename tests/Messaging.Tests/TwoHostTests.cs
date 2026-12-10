using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;

using NewStore.Messaging.Inbox;
using NewStore.Messaging.Outbox;

namespace NewStore.Messaging.Tests;

/// <summary>
/// Two copies of a service's messaging on one database, as two pods are (Phase 5, Review Focus 4). Both run
/// <c>MessagingCleanupService</c> and the relay; the test asserts the outcome, never which host did the work.
/// </summary>
public class TwoHostTests(PostgresServer postgres, KafkaServer kafka)
{
    [Fact]
    public async Task Two_hosts_clean_up_without_an_error()
    {
        var ct = TestContext.Current.CancellationToken;
        var scenario = await Scenario.CreateAsync(postgres, kafka, createTopic: false);
        var logs = new LogCapture();
        // MessagingHost logs from Warning up; this test needs the Information line a cleanup pass writes to know the capture sees the services.
        void Capture(IServiceCollection services) => services.AddLogging(b => b.SetMinimumLevel(LogLevel.Information).AddProvider(logs));
        // The same client id and the same database: two pods of one service. A short interval, so the two cleanups overlap often.
        using var first = await scenario.StartHostAsync(options: Fast, services: Capture);
        using var second = await scenario.StartHostAsync(options: Fast, services: Capture);

        // Old rows arrive in rounds while both cleanups run, so a pass of one meets a pass of the other on the same rows.
        var longAgo = DateTimeOffset.UtcNow.AddDays(-30);
        for (var round = 0; round < 5; round++)
        {
            await using var seed = scenario.OpenContext();
            for (var i = 0; i < 400; i++)
            {
                seed.Add(new OutboxMessage
                {
                    Id = Guid.CreateVersion7(),
                    Topic = "things",
                    Key = "k",
                    Type = "t",
                    Payload = "{}",
                    OccurredAt = longAgo,
                    PublishedAt = longAgo,
                });
                seed.Add(new InboxMessage { Consumer = "things", MessageId = Guid.CreateVersion7(), HandledAt = longAgo });
            }

            await seed.SaveChangesAsync(ct);
            await Task.Delay(30, ct);
        }

        await using var probe = scenario.OpenContext();
        await Scenario.EventuallyAsync(
            async () => !await probe.Set<OutboxMessage>().AnyAsync(ct) && !await probe.Set<InboxMessage>().AnyAsync(ct),
            TimeSpan.FromSeconds(30),
            "every old outbox and inbox row is gone");

        // The capture is wired: the cleanup services did log, so "no error" is a statement about them.
        Assert.Contains(logs.Snapshot(), l => l.Category.Contains("MessagingCleanupService", StringComparison.Ordinal));
        Assert.DoesNotContain(logs.Snapshot(), l => l.Level >= LogLevel.Error);
    }

    private static void Fast(MessagingOptions o) => o.CleanupInterval = TimeSpan.FromMilliseconds(50);
}
