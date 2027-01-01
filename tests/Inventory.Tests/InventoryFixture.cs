using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.TestHost;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Http.Resilience;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Time.Testing;

using Npgsql;

namespace NewStore.Inventory.Tests;

/// <summary>
/// Inventory on its own database, with a clock the test moves. A class fixture: each test class gets
/// one app, one database and one <see cref="Clock"/>. Subclasses choose the reserve strategy.
/// </summary>
public abstract class InventoryFixture(PostgresServer postgres, KafkaServer kafka, ReserveStrategy strategy)
    : NewStoreAppFactory<Program>, IAsyncLifetime
{
    /// <summary>
    /// Every "now" of the service, including the sweeper's timer. It starts a few 100 ns ticks past a whole microsecond: PostgreSQL
    /// keeps microseconds, so a service that stores or returns an unrounded time answers differently before and after a round trip.
    /// </summary>
    public FakeTimeProvider Clock { get; } = new(WholeMicrosecond(DateTimeOffset.UtcNow).AddTicks(3));

    private static DateTimeOffset WholeMicrosecond(DateTimeOffset value) =>
        new(value.UtcTicks - (value.UtcTicks % 10), TimeSpan.Zero);

    /// <summary>Catalog, as a table of video owners (<see cref="FakeCatalog"/>). It records the calls Inventory makes.</summary>
    public StubHttpHandler Catalog { get; } = FakeCatalog.Create();

    /// <summary>Every log record the app writes, whatever the configured log levels.</summary>
    public LogCapture Logs { get; } = new();

    /// <summary>Every statement the app's <see cref="InventoryDbContext"/> sends, with the trace of the request that sent it.</summary>
    public StatementCapture Statements { get; } = new();

    /// <summary>Fails the next reserve statements with a deadlock, so a test can check the resend.</summary>
    public DeadlockInjector Deadlocks { get; } = new();

    /// <summary>Holds back the app's next reserve statement after arming until a test releases it (see <see cref="ResendGate"/>).</summary>
    public ResendGate Gate { get; } = new();

    /// <summary>How often the background sweeper ticks on <see cref="Clock"/>. A subclass sets a long one to keep the sweeper out.</summary>
    protected virtual string SweepInterval => "00:00:01";

    /// <summary>
    /// PostgreSQL startup options (<c>-c name=value</c>) for every connection the app opens and every connection a test builds
    /// from <c>Settings</c>. Empty by default.
    /// </summary>
    protected virtual string? ConnectionOptions => null;

    public async ValueTask InitializeAsync()
    {
        var connectionString = await postgres.CreateDatabaseAsync("inventory", TestContext.Current.CancellationToken);
        Settings["ConnectionStrings:Inventory"] = ConnectionOptions is null
            ? connectionString
            : new NpgsqlConnectionStringBuilder(connectionString) { Options = ConnectionOptions }.ConnectionString;
        Settings["Messaging:BootstrapServers"] = kafka.BootstrapServers;
        // Inventory calls Catalog as client "inventory"; the stub below answers, so the address and the secret are never used.
        Settings["Services:Catalog"] = "http://catalog.test";
        Settings["Auth:ClientId"] = "inventory";
        Settings["Auth:ClientSecret"] = "inventory";
        Settings["Auth:TokenEndpoint"] = "http://keycloak.test/token";
        Settings["Inventory:ReserveStrategy"] = strategy.ToString();
        Settings["Inventory:ExpirySweepInterval"] = SweepInterval;
        MigrateBeforeStart<InventoryDbContext>();
        _ = Services; // starts the app now, as before: a test must not start it inside its own trace
    }

    protected override void ConfigureWebHost(IWebHostBuilder builder)
    {
        base.ConfigureWebHost(builder);
        builder.ConfigureTestServices(services =>
        {
            services.RemoveAll<TimeProvider>();
            services.AddSingleton<TimeProvider>(Clock);
            services.AddLogging(logging => logging.AddProvider(Logs));
            services.UseStubHandler<CatalogClient>(Catalog);
            // The standard pipeline waits seconds between retries; a test that makes Catalog fail does not need to.
            services.ConfigureAll<HttpStandardResilienceOptions>(o =>
            {
                o.Retry.Delay = TimeSpan.Zero;
                o.Retry.UseJitter = false;
            });

            // Composed with the app's own AddDbContext configuration (EF Core 9 and later).
            services.ConfigureDbContext<InventoryDbContext>(options => options.AddInterceptors(Statements, Deadlocks, Gate));
        });
    }
}

public sealed class ConditionalUpdateFixture(PostgresServer postgres, KafkaServer kafka)
    : InventoryFixture(postgres, kafka, ReserveStrategy.ConditionalUpdate);

public sealed class ConcurrencyTokenFixture(PostgresServer postgres, KafkaServer kafka)
    : InventoryFixture(postgres, kafka, ReserveStrategy.ConcurrencyToken);

/// <summary>
/// The background sweeper ticks every 30 days on the fake clock, so it never runs inside a test: only the code under test
/// (hold, confirm) can expire a reservation, and a test that wants a sweep calls it. The class that moves the clock furthest,
/// LateConfirmTests, moves it about 37 hours; a day was too short for it. A <see cref="PeriodicTimer"/> on a time provider
/// takes a period below <see cref="uint.MaxValue"/> milliseconds (about 49 days).
/// </summary>
public sealed class NoSweepFixture(PostgresServer postgres, KafkaServer kafka)
    : InventoryFixture(postgres, kafka, ReserveStrategy.ConditionalUpdate)
{
    protected override string SweepInterval => "30.00:00:00";
}

/// <summary>
/// <see cref="NoSweepFixture"/> for <see cref="ReserveDeadlockTests"/> only: the app's connections check for a deadlock after
/// <see cref="RetryDeadlockTimeout"/> instead of PostgreSQL's 1 s, so no other test class runs with that setting.
/// </summary>
public sealed class ReserveDeadlockFixture(PostgresServer postgres, KafkaServer kafka)
    : InventoryFixture(postgres, kafka, ReserveStrategy.ConditionalUpdate)
{
    /// <summary>
    /// How long a backend of the app waits on a lock before it looks for a deadlock. The retry's one check must run after the
    /// test's sweep has started waiting too: the sweep has this long, counted from when the retry started waiting, to reach its UPDATE.
    /// </summary>
    public static readonly TimeSpan RetryDeadlockTimeout = TimeSpan.FromSeconds(5);

    protected override string SweepInterval => "1.00:00:00";

    protected override string? ConnectionOptions => $"-c deadlock_timeout={(int)RetryDeadlockTimeout.TotalMilliseconds}";
}
