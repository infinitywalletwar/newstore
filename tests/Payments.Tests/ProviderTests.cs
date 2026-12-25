using System.Text.Json;

using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;

using NewStore.Messaging;
using NewStore.Payments.Payments;
using NewStore.Payments.Provider;

using Polly.CircuitBreaker;
using Polly.RateLimiting;
using Polly.Timeout;

namespace NewStore.Payments.Tests;

/// <summary>
/// The provider client sits behind Polly's resilience pipeline. When the circuit is open, a timeout fires or the rate limiter is full, Polly throws its own
/// exceptions, which Messaging does not know. The client turns them into <see cref="TransientFailureException"/>, so a handler
/// that calls it is retried instead of dead-lettered.
/// </summary>
public class ProviderTests
{
    private sealed class ThrowingHandler(Exception exception) : HttpMessageHandler
    {
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken) =>
            throw exception;
    }

    /// <summary>Answers every request with a session, and keeps the body of the last one.</summary>
    private sealed class RecordingHandler : HttpMessageHandler
    {
        public string? LastBody { get; private set; }

        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            LastBody = await request.Content!.ReadAsStringAsync(cancellationToken);
            return FakePayStub.Json(new { id = "cs_1", url = "http://fakepay.test/checkout/cs_1", status = "open", expiresAt = DateTimeOffset.UtcNow });
        }
    }

    private sealed class FixedClientFactory(HttpClient client) : IHttpClientFactory
    {
        public HttpClient CreateClient(string name) => client;
    }

    private static FakePayProvider ProviderOver(HttpMessageHandler handler)
    {
        var client = new HttpClient(handler) { BaseAddress = new Uri("http://fakepay.test") };
        return new FakePayProvider(
            client, new FixedClientFactory(client), Options.Create(new PaymentsOptions()), TimeProvider.System, NullLogger<FakePayProvider>.Instance);
    }

    private static FakePayProvider ProviderThatThrows(Exception exception) => ProviderOver(new ThrowingHandler(exception));

    private static PaymentAttempt Attempt() => new() { Id = Guid.NewGuid(), OrderId = Guid.NewGuid(), Amount = 5m, ProviderSessionId = "cs_1" };

    public static TheoryData<Exception> PollyRejections => new()
    {
        new BrokenCircuitException("The circuit is open."),
        new TimeoutRejectedException("The attempt timed out."),
        new RateLimiterRejectedException(),
    };

    [Theory]
    [MemberData(nameof(PollyRejections))]
    public async Task Creating_a_session_turns_a_Polly_rejection_into_a_transient_failure(Exception rejection)
    {
        var provider = ProviderThatThrows(rejection);

        var thrown = await Assert.ThrowsAsync<TransientFailureException>(() =>
            provider.CreateSessionAsync(
                Attempt(), "http://shop.test/ok", "http://shop.test/no", DateTimeOffset.UtcNow.AddMinutes(31), TestContext.Current.CancellationToken));

        Assert.Same(rejection, thrown.InnerException);
        Assert.True(TransientFailures.IsTransient(thrown));
    }

    [Fact]
    public async Task Creating_a_session_sends_the_expiresAt_it_is_given()
    {
        // An end the provider would never work out itself: 47 minutes and 123 microseconds ahead. PaymentService checked this
        // instant against payBy, so the provider must send it as it is.
        var expiresAt = DateTimeOffset.UtcNow.AddMinutes(47).AddTicks(1_230);
        var handler = new RecordingHandler();

        await ProviderOver(handler).CreateSessionAsync(
            Attempt(), "http://shop.test/ok", "http://shop.test/no", expiresAt, TestContext.Current.CancellationToken);

        using var body = JsonDocument.Parse(handler.LastBody!);
        Assert.Equal(expiresAt, body.RootElement.GetProperty("expiresAt").GetDateTimeOffset());
    }

    [Theory]
    [MemberData(nameof(PollyRejections))]
    public async Task Refunding_turns_a_Polly_rejection_into_a_transient_failure(Exception rejection)
    {
        var provider = ProviderThatThrows(rejection);

        var thrown = await Assert.ThrowsAsync<TransientFailureException>(() =>
            provider.RefundAsync(Attempt(), TestContext.Current.CancellationToken));

        Assert.Same(rejection, thrown.InnerException);
    }

    [Fact]
    public void A_signed_event_of_an_unknown_type_is_refused_and_logged_as_a_warning()
    {
        var capture = new LogCapture();
        using var loggers = LoggerFactory.Create(logging => logging.AddProvider(capture));
        var options = Options.Create(new PaymentsOptions { Provider = { WebhookSecret = TestWebhooks.Secret } });
        var provider = new FakePayProvider(
            new HttpClient(), new FixedClientFactory(new HttpClient()), options, TimeProvider.System, loggers.CreateLogger<FakePayProvider>());
        var body = TestWebhooks.Body("evt_1", "checkout.session.something_new", "cs_1");
        var headers = new Microsoft.AspNetCore.Http.HeaderDictionary
        {
            ["FakePay-Signature"] = TestWebhooks.Sign(body, DateTimeOffset.UtcNow),
        };

        var read = provider.ReadWebhook(body, headers);

        Assert.Null(read);
        var warning = Assert.Single(capture.Snapshot(), l => l.Level == LogLevel.Warning);
        Assert.Contains("checkout.session.something_new", warning.Message, StringComparison.Ordinal);
    }
}
