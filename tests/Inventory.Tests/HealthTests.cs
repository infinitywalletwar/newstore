using Microsoft.Extensions.Diagnostics.HealthChecks;

namespace NewStore.Inventory.Tests;

public class HealthTests(ConditionalUpdateFixture fixture) : IClassFixture<ConditionalUpdateFixture>
{
    [Fact]
    public async Task Ready_is_healthy_with_the_database()
    {
        using var client = fixture.CreateClient();

        // Waits, because the topics check is Unhealthy until the topic creator has made the topics in the background (#294).
        await client.WaitForReadinessAsync(HealthStatus.Healthy);
    }
}
