using Microsoft.Extensions.Diagnostics.HealthChecks;

namespace NewStore.Community.Tests;

public class HealthEndpointTests(CommunityAppFactory factory, KafkaServer kafka) : IClassFixture<CommunityAppFactory>
{
    // Nothing listens on port 1, so the connection is refused at once.
    private const string RefusedDatabase =
        "Host=127.0.0.1;Port=1;Database=community;Username=community;Password=community;Timeout=2";

    [Fact]
    public async Task Health_live_and_ready_answer_200()
    {
        var ct = TestContext.Current.CancellationToken;
        using var client = factory.CreateClient();

        var live = await client.GetAsync("/health/live", ct);

        Assert.Equal(HttpStatusCode.OK, live.StatusCode);
        Assert.Equal("Healthy", await live.Content.ReadAsStringAsync(ct));
        // Waits instead of asking once: a check that has not passed since the start reads Unhealthy (#294).
        await client.WaitForReadinessAsync(HealthStatus.Healthy);
    }

    [Fact]
    public async Task Ready_is_unhealthy_without_the_database()
    {
        var ct = TestContext.Current.CancellationToken;
        // Kafka and the fixture's Redis are real, so the database is the only dependency left broken.
        await using var app = new NewStoreAppFactory<Program>
        {
            Settings =
            {
                ["ConnectionStrings:Community"] = RefusedDatabase,
                ["ConnectionStrings:Redis"] = factory.Settings["ConnectionStrings:Redis"],
            },
        }.UseKafka(kafka);
        using var client = app.CreateClient();
        // Readiness is also Unhealthy until the topics check has passed once (#294). Wait for it, so the 503 below is the database's.
        await app.Services.WaitForCheckAsync("topics", HealthStatus.Healthy);

        var response = await client.GetAsync("/health/ready", ct);

        Assert.Equal(HttpStatusCode.ServiceUnavailable, response.StatusCode);
        Assert.Equal("Unhealthy", await response.Content.ReadAsStringAsync(ct));
    }

    [Fact]
    public async Task OpenApi_document_is_served()
    {
        var ct = TestContext.Current.CancellationToken;
        using var client = factory.CreateClient();

        var response = await client.GetAsync("/openapi/v1.json", ct);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal("application/json", response.Content.Headers.ContentType?.MediaType);
    }
}
