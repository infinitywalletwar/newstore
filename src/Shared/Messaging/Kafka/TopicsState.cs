using Microsoft.Extensions.Diagnostics.HealthChecks;

namespace NewStore.Messaging.Kafka;

/// <summary>
/// Whether the service's topics exist. <see cref="TopicCreator"/> sets it once, and it never goes back: after the first
/// success a later Kafka outage does not make the service unready (the same latch as the warm-up).
/// </summary>
internal sealed class TopicsState
{
    private readonly TaskCompletionSource _ready = new(TaskCreationOptions.RunContinuationsAsynchronously);

    private volatile string _lastError = "The topics have not been created yet.";

    public bool IsReady => _ready.Task.IsCompletedSuccessfully;

    /// <summary>Completes when the topics exist. The consumers wait for it before they subscribe.</summary>
    public Task Ready => _ready.Task;

    public string LastError => _lastError;

    public void MarkReady() => _ready.TrySetResult();

    public void MarkFailed(string error) => _lastError = error;
}

/// <summary>
/// Readiness: Unhealthy until the topics exist, so a pod that cannot reach Kafka starts and reports "not ready" instead of
/// being restarted. It is not tagged "live", so liveness never depends on Kafka. It only reads a flag, so a probe never waits.
/// </summary>
internal sealed class TopicsHealthCheck(TopicsState state) : IHealthCheck
{
    public Task<HealthCheckResult> CheckHealthAsync(HealthCheckContext context, CancellationToken cancellationToken = default) =>
        Task.FromResult(state.IsReady
            ? HealthCheckResult.Healthy("The topics exist.")
            : HealthCheckResult.Unhealthy($"The topics do not exist yet: {state.LastError}"));
}
