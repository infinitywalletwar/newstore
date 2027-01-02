using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.TestHost;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Diagnostics.HealthChecks;
using Microsoft.Extensions.Logging;

using NewStore.Contracts.Catalog;
using NewStore.Messaging.Inbox;

using Testcontainers.Redis;

namespace NewStore.Community.Tests;

/// <summary>
/// Community on its own database, migrated before the host starts, with the assembly's Kafka and a Redis container of its own.
/// A class fixture: each test class that asks for it gets one app, one database and one Redis. A test that stops Redis makes a
/// factory of its own, so that it stops only the container it started. <see cref="ViewsAppFactory"/> adds a clock the test moves,
/// and <see cref="StatsAppFactory"/> the stats publisher.
/// </summary>
public class CommunityAppFactory(PostgresServer postgres, KafkaServer kafka) : NewStoreAppFactory<Program>, IAsyncLifetime
{
    /// <summary>This app's own Redis. The tag tests/Catalog.Tests/RedisCatalogAppFactory.cs passes.</summary>
    public RedisContainer Redis { get; } = new RedisBuilder("redis:8.10.3").Build();

    /// <summary>
    /// Every log record the app writes at the levels its configuration lets through: <c>Logging:LogLevel</c> in appsettings.json
    /// (Information, and Warning for <c>Microsoft.AspNetCore</c>) names no provider, so it applies to this one too.
    /// </summary>
    public LogCapture Logs { get; } = new();

    public virtual async ValueTask InitializeAsync()
    {
        var ct = TestContext.Current.CancellationToken;
        Settings["ConnectionStrings:Community"] = await postgres.CreateDatabaseAsync("community", ct);
        await Redis.StartAsync(ct);
        Settings["ConnectionStrings:Redis"] = Redis.GetConnectionString();
        this.UseKafka(kafka);
        // The stats publisher clears changed_at, which the writers' tests read right after a write, so here its pass is due only
        // after 30 days, which no test reaches. StatsAppFactory runs it as configured.
        Settings[StatsPublishIntervalKey] = "30.00:00:00";
        MigrateBeforeStart<CommunityDbContext>();
    }

    /// <summary><c>Community:Stats:PublishInterval</c>.</summary>
    protected const string StatsPublishIntervalKey = "Community:Stats:PublishInterval";

    /// <summary>
    /// A new video in Community's copy, as Catalog's snapshot of it reads: public, with comments on and a creator of its own, unless
    /// the test says otherwise. Returned once the app has stored it (<see cref="SnapshotAsync"/>).
    /// </summary>
    public async Task<Guid> VideoAsync(
        string status = "Published", string visibility = "Public", bool commentsEnabled = true, Guid? creatorId = null)
    {
        var snapshot = new VideoSnapshot
        {
            EventId = Guid.NewGuid(),
            OccurredAt = DateTimeOffset.UtcNow,
            VideoId = Guid.NewGuid(),
            ChannelId = Guid.NewGuid(),
            CreatorId = creatorId ?? Guid.NewGuid(),
            Title = "A video",
            DurationSeconds = 60,
            Status = status,
            Visibility = visibility,
            CommentsEnabled = commentsEnabled,
            PublishedAt = status == "Published" ? DateTimeOffset.UtcNow : null,
            Version = 1,
        };
        await SnapshotAsync(snapshot);
        return snapshot.VideoId;
    }

    /// <summary>Produces a video's snapshot to the assembly's Kafka and returns once the app's inbox holds it, so the row is written.</summary>
    public async Task SnapshotAsync(VideoSnapshot snapshot)
    {
        var ct = TestContext.Current.CancellationToken;
        // Starts the app and waits until it has made its topics, so the broker does not create the topic itself.
        await Services.WaitForCheckAsync("topics", HealthStatus.Healthy);
        await kafka.PublishAsync(CatalogEvents.Topic, snapshot.VideoId.ToString(), snapshot, ct);

        var deadline = DateTime.UtcNow.AddSeconds(30);
        while (!await QueryAsync(db => db.Set<InboxMessage>().AnyAsync(m => m.MessageId == snapshot.EventId, ct)))
        {
            Assert.True(DateTime.UtcNow < deadline, $"Video {snapshot.VideoId} was not handled within 30 seconds.");
            await Task.Delay(TimeSpan.FromMilliseconds(100), ct);
        }
    }

    /// <summary>Runs <paramref name="query"/> on a context of its own, as a reader outside the app would.</summary>
    public async Task<T> QueryAsync<T>(Func<CommunityDbContext, Task<T>> query)
    {
        await using var scope = Services.CreateAsyncScope();
        return await query(scope.ServiceProvider.GetRequiredService<CommunityDbContext>());
    }

    protected override void ConfigureWebHost(IWebHostBuilder builder)
    {
        base.ConfigureWebHost(builder);
        builder.ConfigureTestServices(services => services.AddLogging(logging => logging.AddProvider(Logs)));
    }

    public override async ValueTask DisposeAsync()
    {
        await base.DisposeAsync();
        await Redis.DisposeAsync();
        // CA1816: the class is open to ViewsAppFactory now.
        GC.SuppressFinalize(this);
    }
}
