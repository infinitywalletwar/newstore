using System.Diagnostics;
using System.Net;

using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Diagnostics.HealthChecks;

namespace NewStore.TestSupport;

/// <summary>
/// Waits for readiness instead of asking once. A service's readiness changes on its own after the host has started: the
/// <c>topics</c> check is Unhealthy until <c>TopicCreator</c>, which runs in the background, has made the topics (#294), and a
/// warm-up is Unhealthy until it has worked once. A test that asks <c>/health/ready</c> once, straight after the start, can ask
/// before that.
/// <para>
/// Both waits fail the test once their limit has passed, with the last answer they got; a question still open at the limit is cut
/// off there. The health check service logs every Unhealthy answer at Error, so a test that counts an app's errors takes its count
/// after the wait.
/// </para>
/// </summary>
public static class Readiness
{
    /// <summary>How long a wait lasts unless the test names another limit, which must be positive.</summary>
    public static readonly TimeSpan DefaultLimit = TimeSpan.FromSeconds(30);

    private static readonly TimeSpan s_pause = TimeSpan.FromMilliseconds(100);

    /// <summary>
    /// Asks <c>GET /health/ready</c> until it answers 200 with <paramref name="expected"/> as its body (the default writer writes the
    /// status's name, and maps Healthy and Degraded to 200), and fails the test with the last answer once <paramref name="limit"/>
    /// has passed. Unhealthy is refused: every check that has not started yet says Unhealthy, so a wait for it would pass for the
    /// wrong reason. A test about an unhealthy dependency waits for the other checks with <see cref="WaitForCheckAsync"/> and then
    /// asks once.
    /// </summary>
    public static Task WaitForReadinessAsync(this HttpClient client, HealthStatus expected, TimeSpan? limit = null)
    {
        ArgumentNullException.ThrowIfNull(client);
        ArgumentOutOfRangeException.ThrowIfEqual(expected, HealthStatus.Unhealthy);

        return WaitAsync(
            async ct =>
            {
                using var response = await client.GetAsync(new Uri("/health/ready", UriKind.Relative), ct);
                return (response.StatusCode, Body: await response.Content.ReadAsStringAsync(ct));
            },
            answer => answer.StatusCode == HttpStatusCode.OK && answer.Body == expected.ToString(),
            answer => $"{(int)answer.StatusCode} {answer.Body}",
            $"/health/ready did not answer 200 {expected}",
            limit);
    }

    /// <summary>
    /// Runs the health check named <paramref name="name"/>, and only that one, through the app's <see cref="HealthCheckService"/>
    /// until it reports <paramref name="expected"/>, and fails the test with its last result once <paramref name="limit"/> has passed.
    /// </summary>
    public static Task WaitForCheckAsync(this IServiceProvider services, string name, HealthStatus expected, TimeSpan? limit = null)
    {
        ArgumentNullException.ThrowIfNull(services);
        var health = services.GetRequiredService<HealthCheckService>();

        return WaitAsync(
            async ct =>
            {
                var report = await health.CheckHealthAsync(registration => registration.Name == name, ct);
                if (!report.Entries.TryGetValue(name, out var entry))
                {
                    Assert.Fail($"No health check is named {name}.");
                }

                return entry;
            },
            entry => entry.Status == expected,
            entry => $"{entry.Status} ({entry.Description})",
            $"The health check {name} did not report {expected}",
            limit);
    }

    /// <summary>
    /// Asks until an answer is the expected one. Each question gets what is left of the limit, so one that never answers still ends
    /// the wait at the limit, with the last answer that did come.
    /// </summary>
    private static async Task WaitAsync<T>(
        Func<CancellationToken, Task<T>> ask, Func<T, bool> isExpected, Func<T, string> describe, string failure, TimeSpan? limit)
    {
        var ct = TestContext.Current.CancellationToken;
        var budget = limit ?? DefaultLimit;
        ArgumentOutOfRangeException.ThrowIfLessThanOrEqual(budget, TimeSpan.Zero, nameof(limit));
        var within = $"{failure} within {budget.TotalSeconds:0.#} s";
        var waited = Stopwatch.StartNew();
        var answered = false;
        T last = default!;
        while (true)
        {
            var left = budget - waited.Elapsed;
            if (answered && left <= TimeSpan.Zero)
            {
                Assert.Fail($"{within}; the last answer was {describe(last)}.");
            }

            using var question = CancellationTokenSource.CreateLinkedTokenSource(ct);
            question.CancelAfter(left > TimeSpan.Zero ? left : TimeSpan.Zero);
            try
            {
                // WaitAsync ends the wait at the limit even if what is asked does not honour the token.
                last = await ask(question.Token).WaitAsync(question.Token);
                answered = true;
            }
            catch (OperationCanceledException) when (question.IsCancellationRequested && !ct.IsCancellationRequested)
            {
                // Only the wait's own limit ends up here. Any other cancellation (the test's, HttpClient's own timeout) propagates
                // as what it is.
                Assert.Fail(answered
                    ? $"{within}; the question still open at the limit got no answer, and the last answer was {describe(last)}."
                    : $"{within}; no question got an answer in that time.");
            }

            if (isExpected(last))
            {
                return;
            }

            left = budget - waited.Elapsed;
            if (left > TimeSpan.Zero)
            {
                await Task.Delay(left < s_pause ? left : s_pause, ct);
            }
        }
    }
}
