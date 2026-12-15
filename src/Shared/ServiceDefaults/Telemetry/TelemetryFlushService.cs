using System.Diagnostics;

using Microsoft.Extensions.Hosting;

using OpenTelemetry.Logs;
using OpenTelemetry.Metrics;
using OpenTelemetry.Trace;

namespace NewStore.ServiceDefaults.Telemetry;

/// <summary>
/// Sends the telemetry that is left when the host stops, within <see cref="ServiceDefaultsExtensions.TelemetryFlushTimeout"/> for
/// the three signals together. Without it each provider flushes when the container disposes it, after the host has stopped, and
/// each waits up to its own fixed grace period ("Wait for up to 5 seconds grace period", <c>MeterProviderSdk.Dispose</c> and
/// <c>LoggerProviderSdk.Dispose</c>; <c>GracePeriodMilliseconds = 5_000</c> in <c>TracerProviderSdk</c>, OpenTelemetry .NET
/// core-1.21.0). With a collector that does not answer, that was 13.9 s on top of the host's stop, measured on the Mac.
/// </summary>
/// <remarks>
/// <c>StoppedAsync</c> runs after every hosted service's <c>StopAsync</c>, so the last lines of a consumer's stop are in the
/// flush. A provider's <c>Shutdown</c> wins once ("Only the first call will win, subsequent calls will be no-op"), so the
/// dispose that follows returns at once. A record written after this point (the host's own last lines) still reaches the
/// console, but not the collector.
/// The providers come in through the constructor, when the host starts, not from the container at stop:
/// <c>WebApplicationFactory</c> disposes the container before it stops the host, and a lookup then throws
/// <see cref="ObjectDisposedException"/> (measured in CI). A provider disposed first has flushed already.
/// </remarks>
/// <param name="tracing">The tracer provider; null where a host has none, as for the other two.</param>
/// <param name="metrics">The meter provider.</param>
/// <param name="logs">The logger provider.</param>
internal sealed class TelemetryFlushService(TracerProvider? tracing = null, MeterProvider? metrics = null, LoggerProvider? logs = null)
    : IHostedLifecycleService
{
    public Task StoppedAsync(CancellationToken cancellationToken)
    {
        // One deadline for all three, in turn: with a healthy collector each takes milliseconds; with a silent one the first
        // takes the whole bound and the others give up at once, so the sum never passes it.
        var startedAt = Stopwatch.GetTimestamp();
        tracing?.Shutdown(RemainingMilliseconds(startedAt));
        metrics?.Shutdown(RemainingMilliseconds(startedAt));
        logs?.Shutdown(RemainingMilliseconds(startedAt));
        return Task.CompletedTask;
    }

    public Task StartingAsync(CancellationToken cancellationToken) => Task.CompletedTask;

    public Task StartAsync(CancellationToken cancellationToken) => Task.CompletedTask;

    public Task StartedAsync(CancellationToken cancellationToken) => Task.CompletedTask;

    public Task StoppingAsync(CancellationToken cancellationToken) => Task.CompletedTask;

    public Task StopAsync(CancellationToken cancellationToken) => Task.CompletedTask;

    private static int RemainingMilliseconds(long startedAt) =>
        (int)Math.Max(0, (ServiceDefaultsExtensions.TelemetryFlushTimeout - Stopwatch.GetElapsedTime(startedAt)).TotalMilliseconds);
}
