using Microsoft.Extensions.Diagnostics.HealthChecks;
using Microsoft.Extensions.Options;

namespace NewStore.Community.Stats;

/// <summary>
/// When the stats loop last finished a tick, and whether a pass is running now. The loop writes both; the live check reads them.
/// </summary>
public sealed class StatsPublisherHeartbeat(TimeProvider time)
{
    // The service just started: give the loop one limit to make its first tick.
    private long _lastBeatTicks = time.GetUtcNow().UtcTicks;
    private int _passRunning;

    public DateTimeOffset LastBeat => new(Interlocked.Read(ref _lastBeatTicks), TimeSpan.Zero);

    public bool PassRunning => Volatile.Read(ref _passRunning) == 1;

    public void PassStarted() => Volatile.Write(ref _passRunning, 1);

    /// <summary>After every tick, failed or not: the loop is turning, and no pass runs until the next one.</summary>
    public void Beat()
    {
        Interlocked.Exchange(ref _lastBeatTicks, time.GetUtcNow().UtcTicks);
        Volatile.Write(ref _passRunning, 0);
    }
}

/// <summary>
/// Liveness check "stats-publisher", as the view flush's "view-flush" is: Unhealthy when no pass is running and the last tick
/// ended more than 3 publish intervals + 5 s ago, which means the loop has stopped. A loop that stopped publishes nothing on this
/// copy, and with one copy Catalog's counts stop moving until a restart. A pass that waits for PostgreSQL is running, so a slow
/// database keeps the check Healthy; its statements end at Npgsql's command timeout (30 s in the tests' log), the pass fails, and
/// the loop beats again. The pass never waits for Kafka: it writes the outbox, and the relay has its own check.
/// </summary>
public sealed class StatsPublisherHealthCheck(StatsPublisherHeartbeat heartbeat, TimeProvider time, IOptions<StatsOptions> options)
    : IHealthCheck
{
    public Task<HealthCheckResult> CheckHealthAsync(HealthCheckContext context, CancellationToken cancellationToken = default)
    {
        if (heartbeat.PassRunning)
        {
            return Task.FromResult(HealthCheckResult.Healthy("A stats pass is running."));
        }

        var limit = (3 * options.Value.PublishInterval) + TimeSpan.FromSeconds(5);
        var age = time.GetUtcNow() - heartbeat.LastBeat;
        return Task.FromResult(age > limit
            ? HealthCheckResult.Unhealthy($"The stats loop's last tick was {age.TotalSeconds:F0} s ago; the limit is {limit.TotalSeconds:F0} s.")
            : HealthCheckResult.Healthy());
    }
}
