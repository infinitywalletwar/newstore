using Microsoft.Extensions.Diagnostics.HealthChecks;
using Microsoft.Extensions.Options;

namespace NewStore.Community.Views;

/// <summary>When the view flush last finished a tick. The loop stamps it; the live check reads it.</summary>
public sealed class ViewFlushHeartbeat(TimeProvider time)
{
    // The service just started: give the loop one limit to make its first tick.
    private long _lastBeatTicks = time.GetUtcNow().UtcTicks;

    public DateTimeOffset LastBeat => new(Interlocked.Read(ref _lastBeatTicks), TimeSpan.Zero);

    public void Beat() => Interlocked.Exchange(ref _lastBeatTicks, time.GetUtcNow().UtcTicks);
}

/// <summary>
/// Liveness check "view-flush", as Inventory's "edition-snapshots" is: Unhealthy when the last tick is older than 3 flush
/// intervals + 5 s. A loop that hangs or died leaves the views in Redis, where a restart of Redis loses them, so restarting the
/// process is the cure. A failed pass (Redis or PostgreSQL down) still beats: it is the loop that must turn.
/// </summary>
public sealed class ViewFlushHealthCheck(ViewFlushHeartbeat heartbeat, TimeProvider time, IOptions<ViewOptions> options) : IHealthCheck
{
    public Task<HealthCheckResult> CheckHealthAsync(HealthCheckContext context, CancellationToken cancellationToken = default)
    {
        var limit = 3 * options.Value.FlushInterval + TimeSpan.FromSeconds(5);
        var age = time.GetUtcNow() - heartbeat.LastBeat;
        return Task.FromResult(age > limit
            ? HealthCheckResult.Unhealthy($"The view flush's last tick was {age.TotalSeconds:F0} s ago; the limit is {limit.TotalSeconds:F0} s.")
            : HealthCheckResult.Healthy());
    }
}
