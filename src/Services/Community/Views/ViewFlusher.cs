using Microsoft.Extensions.Options;

namespace NewStore.Community.Views;

/// <summary>
/// Every <see cref="ViewOptions.FlushInterval"/>, runs one <see cref="ViewFlush"/> pass. Every copy of the service runs this loop;
/// the pass's lock lets one copy write at a time. The timer runs on the <see cref="TimeProvider"/>, so tests move it with the clock.
/// </summary>
public sealed partial class ViewFlusher(
    IServiceScopeFactory scopes,
    ViewBuffer buffer,
    ViewFlushHeartbeat heartbeat,
    ViewMetrics metrics,
    TimeProvider time,
    IOptions<ViewOptions> options,
    ILogger<ViewFlusher> logger) : BackgroundService
{
    private PeriodicTimer? _timer;

    /// <summary>
    /// Makes the timer before the host has started, so the first pass is due one interval after the start. Since .NET 10 all of
    /// <see cref="ExecuteAsync"/> runs on a background thread
    /// (https://learn.microsoft.com/dotnet/core/compatibility/extensions/10.0/backgroundservice-executeasync-task), so a timer made
    /// there would start at some later moment, and a test that moves the clock right after the start could move it too early.
    /// Catalog's <c>SnapshotPass</c> does the same.
    /// </summary>
    public override Task StartAsync(CancellationToken cancellationToken)
    {
        _timer = new PeriodicTimer(options.Value.FlushInterval, time);
        return base.StartAsync(cancellationToken);
    }

    public override void Dispose()
    {
        _timer?.Dispose();
        base.Dispose();
    }

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        var timer = _timer ?? throw new InvalidOperationException("StartAsync makes the timer before ExecuteAsync runs.");
        try
        {
            while (await timer.WaitForNextTickAsync(stoppingToken))
            {
                await TickAsync(stoppingToken);
            }
        }
        catch (OperationCanceledException)
        {
            // Shutting down.
        }
    }

    private async Task TickAsync(CancellationToken ct)
    {
        var started = time.GetTimestamp();
        try
        {
            await using var scope = scopes.CreateAsyncScope();
            var result = await ViewFlush.RunAsync(
                scope.ServiceProvider.GetRequiredService<CommunityDbContext>(), buffer, time.GetUtcNow(), ct);
            if (result.Outcome is ViewFlushOutcome.Applied or ViewFlushOutcome.AlreadyApplied)
            {
                metrics.RecordFlush(time.GetElapsedTime(started));
            }

            if (result.Outcome == ViewFlushOutcome.Applied)
            {
                Flushed(logger, result.Views, result.Videos);
            }
            else if (result.Outcome == ViewFlushOutcome.AlreadyApplied)
            {
                ClearedApplied(logger);
            }
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            // Redis or PostgreSQL down: the batch stays where it is, and the next tick tries again. It must not end the loop.
            PassFailed(logger, ex);
        }

        // After every tick, failed or not: the heartbeat says "the loop is turning". A hung pass never gets here.
        heartbeat.Beat();
    }

    [LoggerMessage(Level = LogLevel.Information, Message = "Flushed {Views} view(s) of {Videos} public video(s).")]
    private static partial void Flushed(ILogger logger, long views, int videos);

    [LoggerMessage(Level = LogLevel.Information, Message = "A batch of views was already in PostgreSQL; only its Redis key was cleared.")]
    private static partial void ClearedApplied(ILogger logger);

    [LoggerMessage(Level = LogLevel.Error, Message = "The view flush failed; it runs again on the next tick.")]
    private static partial void PassFailed(ILogger logger, Exception exception);
}
