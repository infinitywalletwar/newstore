using System.Text.Json;

using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.TestHost;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Time.Testing;

using NewStore.Catalog.Seed;
using NewStore.Catalog.Snapshots;
using NewStore.Contracts.Catalog;
using NewStore.Messaging;
using NewStore.Messaging.Outbox;
using NewStore.ServiceDefaults;
using NewStore.ServiceDefaults.Data;

namespace NewStore.Catalog.Tests;

/// <summary>
/// Catalog on its own empty database with a clock the test moves. The snapshot pass's timer runs on it, so a pass starts only
/// when a test advances the clock by <see cref="Interval"/>, and a second host (<see cref="TwoHosts"/>) shares it, so one advance
/// wakes both copies' passes at the same moment. Each host's timer exists once the host has started: <c>SnapshotPass</c> makes it
/// in <c>StartAsync</c>, because since .NET 10 all of <c>ExecuteAsync</c> runs on a background thread
/// (https://learn.microsoft.com/dotnet/core/compatibility/extensions/10.0/backgroundservice-executeasync-task).
/// </summary>
public sealed class SnapshotPassAppFactory(PostgresServer postgres, KafkaServer kafka) : NewStoreAppFactory<Program>, IAsyncLifetime
{
    /// <summary>The default <c>Catalog:SnapshotPassInterval</c>.</summary>
    public static readonly TimeSpan Interval = TimeSpan.FromSeconds(10);

    public FakeTimeProvider Clock { get; } = new(DateTimeOffset.UtcNow);

    /// <summary>Every log record of every host of this factory.</summary>
    public LogCapture Logs { get; } = new();

    public async ValueTask InitializeAsync()
    {
        Settings["ConnectionStrings:Catalog"] = await postgres.CreateDatabaseAsync("catalog", TestContext.Current.CancellationToken);
        this.UseKafka(kafka);
        MigrateBeforeStart<CatalogDbContext>();
        _ = Services;
    }

    protected override void ConfigureWebHost(IWebHostBuilder builder)
    {
        base.ConfigureWebHost(builder);
        builder.ConfigureTestServices(services =>
        {
            services.RemoveAll<TimeProvider>();
            services.AddSingleton<TimeProvider>(Clock);
            services.AddLogging(logging => logging.AddProvider(Logs));
        });
    }
}

/// <summary>
/// The pass that sends every row whose snapshot is behind (ADR 0042): the rows from before the snapshots, the seed's, and a row
/// reset for a replay. Rows are inserted with SQL that leaves out the new columns, so they hold the migration's defaults
/// (version 1, snapshot_version 0), as an existing row does after the migration.
/// </summary>
public sealed class SnapshotPassTests(SnapshotPassAppFactory factory, PostgresServer postgres)
    : IClassFixture<SnapshotPassAppFactory>, IAsyncLifetime
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    /// <summary>Sends whatever an earlier test left behind, so a pass in this test counts only this test's rows.</summary>
    public async ValueTask InitializeAsync()
    {
        while (await PassOnceAsync() == SnapshotPass.BatchSize)
        {
            // A full batch: more rows may be waiting.
        }
    }

    public ValueTask DisposeAsync() => ValueTask.CompletedTask;

    [Fact]
    public async Task Existing_rows_are_published_once()
    {
        var rows = await InsertAsync(factory, videos: 50, channels: 5);

        await TickUntilSentAsync(factory, rows);

        await AssertSentOnceAsync(factory, rows);
    }

    [Fact]
    public async Task Two_hosts_publish_each_existing_row_once()
    {
        await using var second = factory.StartSecondHost();
        Assert.Same(factory.Clock, second.Services.GetRequiredService<TimeProvider>());
        var errorsBefore = PassErrors();

        for (var run = 0; run < 10; run++)
        {
            var rows = await InsertAsync(factory, videos: 50, channels: 5);

            // Both copies' passes wake on each advance, run 0's too (both timers exist once StartSecondHost has returned);
            // the advisory lock lets one of them send.
            await TickUntilSentAsync(factory, rows);

            await AssertSentOnceAsync(factory, rows);
        }

        Assert.Equal(errorsBefore, PassErrors());
    }

    [Fact]
    public async Task A_row_that_is_up_to_date_is_left_alone()
    {
        var rows = await InsertAsync(factory, videos: 3, channels: 1);
        await TickUntilSentAsync(factory, rows);

        Assert.Equal(0, await PassOnceAsync());

        await AssertSentOnceAsync(factory, rows);
    }

    [Fact]
    public async Task Resetting_snapshot_version_sends_the_row_again_with_the_same_version()
    {
        var rows = await InsertAsync(factory, videos: 1, channels: 1);
        await TickUntilSentAsync(factory, rows);

        // The replay of ADR 0042, for these two rows.
        await using (var scope = factory.Services.CreateAsyncScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<CatalogDbContext>();
            await db.Database.ExecuteSqlAsync($"UPDATE videos SET snapshot_version = 0 WHERE id = ANY({rows.Videos})", Ct);
            await db.Database.ExecuteSqlAsync($"UPDATE channels SET snapshot_version = 0 WHERE id = ANY({rows.Channels})", Ct);
        }

        await TickUntilSentAsync(factory, rows);

        var videos = await SnapshotsAsync<VideoSnapshot>(factory, rows.Videos[0]);
        Assert.Equal([1L, 1L], videos.Select(s => s.Version));
        Assert.Equal(videos[0] with { EventId = default, OccurredAt = default }, videos[1] with { EventId = default, OccurredAt = default });
        var channels = await SnapshotsAsync<ChannelSnapshot>(factory, rows.Channels[0]);
        Assert.Equal([1L, 1L], channels.Select(s => s.Version));
        Assert.Equal((1L, 1L), await VersionsAsync(factory, rows));
    }

    [Fact]
    public async Task The_seeded_catalog_is_published()
    {
        // The migrate job, as Compose runs it: "migrate seed" on a host that never starts, so no pass runs there.
        var connectionString = await postgres.CreateDatabaseAsync("catalog", Ct);
        var builder = WebApplication.CreateBuilder(new WebApplicationOptions { EnvironmentName = "Testing" });
        builder.Configuration["ConnectionStrings:Catalog"] = connectionString;
        builder.AddServiceDefaults();
        builder.AddPostgresDatabase<CatalogDbContext>("Catalog");
        builder.Services.AddSingleton(TimeProvider.System);
        builder.Services.AddScoped<IDatabaseSeeder<CatalogDbContext>, CatalogSeeder>();
        await using (var job = builder.Build())
        {
            Assert.Equal(0, await job.RunDatabaseCommandsAsync<CatalogDbContext>(["migrate", "seed"]));
        }

        // Then the service starts on that database, and its pass runs on the next tick.
        await using var seeded = factory.WithWebHostBuilder(b => b.UseSetting("ConnectionStrings:Catalog", connectionString));
        Rows rows;
        await using (var scope = seeded.Services.CreateAsyncScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<CatalogDbContext>();
            rows = new Rows(
                await db.Videos.Select(v => v.Id).ToArrayAsync(Ct),
                await db.Channels.Select(c => c.Id).ToArrayAsync(Ct));
        }

        Assert.Equal((48, 6), (rows.Videos.Length, rows.Channels.Length));

        await TickUntilSentAsync(seeded, rows);

        await AssertSentOnceAsync(seeded, rows);
    }

    private sealed record Rows(Guid[] Videos, Guid[] Channels);

    /// <summary>Inserts channels and their videos with SQL that names none of the snapshot columns, so the defaults fill them.</summary>
    private static async Task<Rows> InsertAsync(WebApplicationFactory<Program> app, int videos, int channels)
    {
        var channelIds = Enumerable.Range(0, channels).Select(_ => Guid.CreateVersion7()).ToArray();
        var videoIds = Enumerable.Range(0, videos).Select(_ => Guid.CreateVersion7()).ToArray();
        // Video i belongs to channel i % channels.
        var owners = Enumerable.Range(0, videos).Select(i => channelIds[i % channels]).ToArray();

        await using var scope = app.Services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<CatalogDbContext>();
        await db.Database.ExecuteSqlAsync(
            $"""
            INSERT INTO channels (id, creator_id, name, slug, description, created_at)
            SELECT id, gen_random_uuid(), 'Old channel', 'old-' || replace(id::text, '-', ''), '', now()
            FROM unnest({channelIds}) AS id;
            INSERT INTO videos (id, channel_id, title, description, duration_seconds, status, created_at)
            SELECT v.id, v.channel_id, 'Old video', '', 60, 'Draft', now()
            FROM unnest({videoIds}, {owners}) AS v(id, channel_id);
            """,
            Ct);
        return new Rows(videoIds, channelIds);
    }

    /// <summary>
    /// One pass, called the way the loop calls it, and how many rows it sent. A loop's pass may still be running from the last
    /// ticks (a tick that comes while a pass runs is kept for the next wait, as PeriodicTimer coalesces ticks), so when the lock
    /// is taken this tries again until it gets it.
    /// </summary>
    private async Task<int> PassOnceAsync()
    {
        var deadline = DateTime.UtcNow.AddSeconds(30);
        while (DateTime.UtcNow < deadline)
        {
            await using var scope = factory.Services.CreateAsyncScope();
            if (await SnapshotPass.PublishBatchAsync(
                    scope.ServiceProvider.GetRequiredService<CatalogDbContext>(),
                    scope.ServiceProvider.GetRequiredService<IOutbox>(),
                    factory.Clock.GetUtcNow(),
                    Ct) is { } sent)
            {
                return sent;
            }

            await Task.Delay(TimeSpan.FromMilliseconds(50), Ct);
        }

        Assert.Fail("Another pass held the lock for 30 s.");
        return 0;
    }

    /// <summary>
    /// Moves the shared clock one interval, then looks whether every row's snapshot_version has reached its version (the pass's
    /// transaction has committed), and again until it has. A tick per poll, not one before the wait: a host that has not made its
    /// timer by the first move still gets a tick (since .NET 10 all of ExecuteAsync runs on a background thread,
    /// https://learn.microsoft.com/dotnet/core/compatibility/extensions/10.0/backgroundservice-executeasync-task), and more passes
    /// only make "exactly one snapshot" a stronger claim.
    /// </summary>
    private async Task TickUntilSentAsync(WebApplicationFactory<Program> app, Rows rows)
    {
        var deadline = DateTime.UtcNow.AddSeconds(30);
        while (DateTime.UtcNow < deadline)
        {
            factory.Clock.Advance(SnapshotPassAppFactory.Interval);
            await using var scope = app.Services.CreateAsyncScope();
            var db = scope.ServiceProvider.GetRequiredService<CatalogDbContext>();
            var behind = await db.Videos.CountAsync(v => rows.Videos.Contains(v.Id) && v.SnapshotVersion < v.Version, Ct)
                + await db.Channels.CountAsync(c => rows.Channels.Contains(c.Id) && c.SnapshotVersion < c.Version, Ct);
            if (behind == 0)
            {
                return;
            }

            await Task.Delay(TimeSpan.FromMilliseconds(100), Ct);
        }

        Assert.Fail("The pass did not send every row within 30 s.");
    }

    /// <summary>Each row has exactly one snapshot in the outbox, with version 1, and is marked sent.</summary>
    private static async Task AssertSentOnceAsync(WebApplicationFactory<Program> app, Rows rows)
    {
        foreach (var id in rows.Videos)
        {
            var snapshot = Assert.Single(await SnapshotsAsync<VideoSnapshot>(app, id));
            Assert.Equal((id, 1L), (snapshot.VideoId, snapshot.Version));
        }

        foreach (var id in rows.Channels)
        {
            var snapshot = Assert.Single(await SnapshotsAsync<ChannelSnapshot>(app, id));
            Assert.Equal((id, 1L), (snapshot.ChannelId, snapshot.Version));
        }

        Assert.Equal((1L, 1L), await VersionsAsync(app, rows));
    }

    private static async Task<List<TEvent>> SnapshotsAsync<TEvent>(WebApplicationFactory<Program> app, Guid key)
        where TEvent : IIntegrationEvent
    {
        await using var scope = app.Services.CreateAsyncScope();
        var payloads = await scope.ServiceProvider.GetRequiredService<CatalogDbContext>().Set<OutboxMessage>()
            .Where(m => m.Topic == CatalogEvents.Topic && m.Key == key.ToString() && m.Type == typeof(TEvent).FullName)
            .OrderBy(m => m.Id)
            .Select(m => m.Payload)
            .ToListAsync(Ct);
        return [.. payloads.Select(p => JsonSerializer.Deserialize<TEvent>(p)!)];
    }

    /// <summary>The largest version and the smallest snapshot_version of the rows: (1, 1) when every row is at 1 and sent.</summary>
    private static async Task<(long Version, long SnapshotVersion)> VersionsAsync(WebApplicationFactory<Program> app, Rows rows)
    {
        await using var scope = app.Services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<CatalogDbContext>();
        var videos = await db.Videos.Where(v => rows.Videos.Contains(v.Id)).Select(v => new { v.Version, v.SnapshotVersion }).ToListAsync(Ct);
        var channels = await db.Channels.Where(c => rows.Channels.Contains(c.Id)).Select(c => new { c.Version, c.SnapshotVersion }).ToListAsync(Ct);
        var all = videos.Concat(channels).ToList();
        return (all.Max(r => r.Version), all.Min(r => r.SnapshotVersion));
    }

    private int PassErrors() =>
        factory.Logs.Snapshot().Count(l => l.Category == typeof(SnapshotPass).FullName && l.Level >= LogLevel.Error);
}
