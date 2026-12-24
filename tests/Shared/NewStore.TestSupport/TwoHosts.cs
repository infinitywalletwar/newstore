using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.DependencyInjection;

namespace NewStore.TestSupport;

/// <summary>
/// Runs a service as two copies, as a cluster does with two pods: the second host is built the way the first one is (its
/// <c>Settings</c>, so the same database, Kafka and consumer group, and the fixture's fakes), so both loops run on one database.
/// </summary>
public static class TwoHosts
{
    /// <summary>
    /// Starts a second host of <paramref name="first"/>'s service and returns it; the caller disposes it. <c>WithWebHostBuilder</c>
    /// makes a factory that applies the first one's <c>ConfigureWebHost</c> again, so the two hosts share the fixture's clock, log
    /// capture and stubs: one clock advance wakes both copies of a loop together, which is the contention a test wants.
    /// <para>
    /// That holds for a loop whose timer exists when this returns. Every hosted service's <c>StartAsync</c> has run by then, but since
    /// .NET 10 all of a <c>BackgroundService</c>'s <c>ExecuteAsync</c> runs on a background thread
    /// (https://learn.microsoft.com/dotnet/core/compatibility/extensions/10.0/backgroundservice-executeasync-task), so a timer made
    /// there may not exist yet, and an advance before it exists never reaches it. The loops that two-host tests wake with a single
    /// advance (Inventory's and Media's expiry sweepers) make their timer in <c>StartAsync</c>; for any other loop, such as Inventory's
    /// snapshot publisher, a test moves the clock again on every poll until the effect shows.
    /// </para>
    /// </summary>
    public static WebApplicationFactory<TProgram> StartSecondHost<TProgram>(this NewStoreAppFactory<TProgram> first)
        where TProgram : class
    {
        ArgumentNullException.ThrowIfNull(first);

        _ = first.Services; // the first host runs before the second, so it has migrated the database
        var second = first.WithWebHostBuilder(_ => { });
        _ = second.Services; // starts it now: every StartAsync has run when this returns, though a loop's ExecuteAsync may not have begun
        return second;
    }
}
