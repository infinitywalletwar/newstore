using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.TestHost;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Time.Testing;

namespace NewStore.Community.Tests;

/// <summary>
/// Community with a clock the test moves. The view flush's timer runs on it, so a pass starts only when a test advances the clock
/// by <see cref="Interval"/>, and a second host (<see cref="TwoHosts"/>) shares it, so one advance wakes both copies' passes at the
/// same moment. Each host's timer exists once the host has started: <c>ViewFlusher</c> makes it in <c>StartAsync</c>, as Catalog's
/// <c>SnapshotPass</c> does. Every statement of the app's <see cref="CommunityDbContext"/> passes <see cref="Hooks"/>.
/// <see cref="StatsAppFactory"/> runs the stats publisher on the same clock.
/// </summary>
public class ViewsAppFactory(PostgresServer postgres, KafkaServer kafka) : CommunityAppFactory(postgres, kafka)
{
    /// <summary>The default <c>Community:Views:FlushInterval</c>.</summary>
    public static readonly TimeSpan Interval = TimeSpan.FromSeconds(5);

    /// <summary>
    /// Every "now" of the app: the flush's timer, its day and <c>changed_at</c>, and a like's. It starts at noon UTC today, so the
    /// few minutes a test class moves it never cross into another day.
    /// </summary>
    public FakeTimeProvider Clock { get; } = new(new DateTimeOffset(DateTime.UtcNow.Date.AddHours(12), TimeSpan.Zero));

    /// <summary>Holds a statement, or makes the flush fail right after its commit, when a test asks.</summary>
    public FlushHooks Hooks { get; } = new();

    protected override void ConfigureWebHost(IWebHostBuilder builder)
    {
        base.ConfigureWebHost(builder);
        builder.ConfigureTestServices(services =>
        {
            services.RemoveAll<TimeProvider>();
            services.AddSingleton<TimeProvider>(Clock);
            // Composed with the app's own AddDbContext configuration (EF Core 9 and later), as Inventory's fixture does.
            services.ConfigureDbContext<CommunityDbContext>(options => options.AddInterceptors(Hooks));
        });
    }
}
