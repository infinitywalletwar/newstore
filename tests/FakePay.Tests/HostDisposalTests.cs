using System.Diagnostics;

using Microsoft.AspNetCore.TestHost;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;

using OpenTelemetry;
using OpenTelemetry.Trace;

namespace NewStore.FakePay.Tests;

/// <summary>
/// A test host is stopped twice at once. <c>WebApplicationFactory.DisposeAsync</c> stops it and then disposes it; its stop wakes the
/// generated Program's <c>app.Run()</c> on the entry point's thread, which stops the host again (<c>WaitForShutdownAsync</c>) and then
/// disposes it (<c>RunAsync</c>). Both stops reach the telemetry flush. In CI run 52012047403 the Program's stop was still inside the
/// tracer provider's shutdown when the factory's dispose reached the provider, and the dispose threw "Collection was modified"
/// (<c>CheckoutPageTests</c>, at a closing brace). FakePay's tests need no container, so the test lives here; every service's
/// test host stops the same way.
/// </summary>
public class HostDisposalTests
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public async Task The_factory_disposes_the_host_only_after_the_programs_stop_has_flushed_the_tracer()
    {
        var slowShutdown = new SlowShutdown();
        await using var fakePay = new FakePayApp();
        var app = fakePay.WithWebHostBuilder(builder => builder.ConfigureTestServices(services =>
            services.ConfigureOpenTelemetryTracerProvider(tracing => tracing
                .AddInstrumentation(() => slowShutdown)
                .AddProcessor(slowShutdown.Processor))));

        // What the factory's stop does first: StopApplication wakes the Program's app.Run(), whose own stop then wins the
        // tracer's shutdown. It is held inside it, as a busy runner can hold a thread. The wait is bounded, so a setup in
        // which the shutdown never reaches this instrumentation fails instead of hanging.
        app.Services.GetRequiredService<IHostApplicationLifetime>().StopApplication();
        await slowShutdown.Started.WaitAsync(TimeSpan.FromSeconds(10), Ct);

        // Then what every test's closing brace does: the factory's own stop, then the dispose.
        await app.DisposeAsync();

        Assert.False(slowShutdown.DisposedDuringShutdown, "The host was disposed while the other stop was still flushing the tracer.");
    }

    /// <summary>
    /// An instrumentation that makes the tracer provider's shutdown slow. The provider disposes every instrumentation twice: in its
    /// shutdown and in its own <c>Dispose</c>, each a loop over one list that ends by clearing it (<c>OnShutdown</c> and
    /// <c>Dispose</c> in <c>TracerProviderSdk</c>, OpenTelemetry .NET core-1.21.0). The shutdown's call waits until the
    /// provider's <c>Dispose</c> calls too; that call then waits, inside the dispose's loop, until the shutdown has cleared the list,
    /// which <see cref="Processor"/> reports: the shutdown shuts the processors down right after the clear.
    /// </summary>
    private sealed class SlowShutdown : IDisposable
    {
        // A stop and dispose that nothing holds reach the provider within milliseconds (3 to 15 ms on the Mac, five runs); when
        // the dispose waits for the flush instead, the shutdown goes on after this, so a green run always takes it. A dispose that
        // arrives later than this finds the list cleared and the test passes with or without the fix: a slow runner can only
        // hide a regression, never fail a good run. Do not shorten it to make the test faster.
        private static readonly TimeSpan s_hold = TimeSpan.FromSeconds(1);

        private readonly TaskCompletionSource _started = new(TaskCreationOptions.RunContinuationsAsynchronously);
        private readonly TaskCompletionSource _disposeArrived = new(TaskCreationOptions.RunContinuationsAsynchronously);
        private readonly TaskCompletionSource _listCleared = new(TaskCreationOptions.RunContinuationsAsynchronously);
        private int _calls;

        public SlowShutdown() => Processor = new ClearedSignal(_listCleared);

        /// <summary>Completes when the shutdown has reached this instrumentation.</summary>
        public Task Started => _started.Task;

        /// <summary>True when the provider's <c>Dispose</c> reached this instrumentation before the shutdown had cleared the list.</summary>
        public bool DisposedDuringShutdown { get; private set; }

        public BaseProcessor<Activity> Processor { get; }

        // The provider calls this synchronously, so it blocks its caller's thread on purpose: that thread is the one held.
        public void Dispose()
        {
            if (Interlocked.Increment(ref _calls) == 1)
            {
                // The shutdown's loop: hold it until the dispose arrives.
                _started.SetResult();
                _disposeArrived.Task.Wait(s_hold);
            }
            else if (!_listCleared.Task.IsCompleted)
            {
                // The dispose's loop, with the shutdown still in its own: let the shutdown clear the list under it.
                DisposedDuringShutdown = true;
                _disposeArrived.SetResult();
                _listCleared.Task.Wait(s_hold);
            }
        }

        private sealed class ClearedSignal(TaskCompletionSource listCleared) : BaseProcessor<Activity>
        {
            protected override bool OnShutdown(int timeoutMilliseconds)
            {
                listCleared.SetResult();
                return true;
            }
        }
    }
}
