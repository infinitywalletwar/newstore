using Testcontainers.Redis;

namespace NewStore.Community.Tests;

/// <summary>
/// Community on its own database, migrated before the host starts, with the assembly's Kafka and a Redis container of its own.
/// A class fixture: each test class that asks for it gets one app, one database and one Redis.
/// </summary>
public sealed class CommunityAppFactory(PostgresServer postgres, KafkaServer kafka) : NewStoreAppFactory<Program>, IAsyncLifetime
{
    // The tag tests/Catalog.Tests/RedisCatalogAppFactory.cs passes.
    private readonly RedisContainer _redis = new RedisBuilder("redis:8.10.3").Build();

    public async ValueTask InitializeAsync()
    {
        var ct = TestContext.Current.CancellationToken;
        Settings["ConnectionStrings:Community"] = await postgres.CreateDatabaseAsync("community", ct);
        await _redis.StartAsync(ct);
        Settings["ConnectionStrings:Redis"] = _redis.GetConnectionString();
        this.UseKafka(kafka);
        MigrateBeforeStart<CommunityDbContext>();
    }

    public override async ValueTask DisposeAsync()
    {
        await base.DisposeAsync();
        await _redis.DisposeAsync();
    }
}
