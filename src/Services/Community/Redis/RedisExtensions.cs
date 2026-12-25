using Microsoft.Extensions.Diagnostics.HealthChecks;
using Microsoft.Extensions.Options;

using StackExchange.Redis;

namespace NewStore.Community.Redis;

public static class RedisExtensions
{
    private const int RedisTimeoutMilliseconds = 1000;
    private const int ProbeBudgetSeconds = 3;

    /// <summary>
    /// Registers Community's one Redis connection, as the gateway registers its own, and a readiness check that reports Degraded,
    /// never Unhealthy, when Redis does not answer: Community stays ready without it. A missing <c>ConnectionStrings:Redis</c> stops
    /// the host's start; the gateway throws here instead, but it has no one-shot command, and "migrate" builds this host without
    /// starting it and needs no Redis (ADR 0005).
    /// </summary>
    public static IHostApplicationBuilder AddCommunityRedis(this IHostApplicationBuilder builder)
    {
        builder.Services.AddOptions<RedisSettings>()
            .Configure<IConfiguration>((settings, configuration) => settings.ConnectionString = configuration.GetConnectionString("Redis"))
            .Validate(settings => !string.IsNullOrWhiteSpace(settings.ConnectionString), "ConnectionStrings:Redis is not set.")
            .ValidateOnStart();

        // One connection, made on first use. A factory registration, so the container disposes it.
        builder.Services.AddSingleton<IConnectionMultiplexer>(services =>
        {
            // Do not fail startup when Redis is down, and give up on a command after a second.
            var options = ConfigurationOptions.Parse(services.GetRequiredService<IOptions<RedisSettings>>().Value.ConnectionString!);
            options.AbortOnConnectFail = false;
            options.ConnectTimeout = RedisTimeoutMilliseconds;
            options.SyncTimeout = RedisTimeoutMilliseconds;
            options.AsyncTimeout = RedisTimeoutMilliseconds;
            return ConnectionMultiplexer.Connect(options);
        });

        builder.Services.AddHealthChecks().AddCheck<RedisHealthCheck>(
            "redis", HealthStatus.Degraded, tags: null, timeout: TimeSpan.FromSeconds(ProbeBudgetSeconds));
        return builder;
    }
}

/// <summary><c>ConnectionStrings:Redis</c>, checked when the host starts.</summary>
internal sealed class RedisSettings
{
    public string? ConnectionString { get; set; }
}

/// <summary>Readiness check: does Redis answer PING?</summary>
internal sealed class RedisHealthCheck(IConnectionMultiplexer redis) : IHealthCheck
{
    public async Task<HealthCheckResult> CheckHealthAsync(HealthCheckContext context, CancellationToken cancellationToken = default)
    {
        try
        {
            var latency = await redis.GetDatabase().PingAsync().WaitAsync(cancellationToken);
            return HealthCheckResult.Healthy($"PING took {latency.TotalMilliseconds:F0} ms.");
        }
        catch (Exception ex) when (ex is RedisException or TimeoutException)
        {
            // The registration's failureStatus turns this into Degraded.
            return new HealthCheckResult(context.Registration.FailureStatus, "Redis does not answer PING.", ex);
        }
    }
}
