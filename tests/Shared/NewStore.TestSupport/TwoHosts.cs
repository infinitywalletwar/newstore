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
    /// capture and stubs: one clock advance wakes both copies' loops together, which is the contention a test wants.
    /// </summary>
    public static WebApplicationFactory<TProgram> StartSecondHost<TProgram>(this NewStoreAppFactory<TProgram> first)
        where TProgram : class
    {
        ArgumentNullException.ThrowIfNull(first);

        _ = first.Services; // the first host runs before the second, so it has migrated the database
        var second = first.WithWebHostBuilder(_ => { });
        _ = second.Services; // starts it now: its hosted services (the loops) are running when this returns
        return second;
    }
}
