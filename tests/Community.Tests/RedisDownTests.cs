using Microsoft.Extensions.Diagnostics.HealthChecks;

namespace NewStore.Community.Tests;

public class RedisDownTests(PostgresServer postgres, KafkaServer kafka)
{
    [Fact]
    public async Task Redis_down_leaves_the_service_ready()
    {
        var ct = TestContext.Current.CancellationToken;
        await using var app = new NewStoreAppFactory<Program>
        {
            Settings =
            {
                ["ConnectionStrings:Community"] = await postgres.CreateDatabaseAsync("redis_down", ct),
                // Nothing listens on port 1, so every connection to Redis is refused at once.
                ["ConnectionStrings:Redis"] = "127.0.0.1:1",
            },
        }.UseKafka(kafka);
        app.MigrateBeforeStart<CommunityDbContext>();
        using var client = app.CreateClient();

        // The check is named, and it reports Degraded, not Unhealthy.
        await app.Services.WaitForCheckAsync("redis", HealthStatus.Degraded);
        // So readiness answers 200, and its body says Degraded: every other check passes. It waits, because a check that has not
        // passed since the start reads Unhealthy (#294).
        await client.WaitForReadinessAsync(HealthStatus.Degraded);
    }
}
