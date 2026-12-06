using System.Diagnostics;
using System.Net.Http.Json;
using System.Security.Cryptography;

using Microsoft.EntityFrameworkCore;

using NewStore.Contracts.Payments;
using NewStore.Messaging.Outbox;
using NewStore.Payments.Payments;

namespace NewStore.Payments.Tests;

/// <summary>
/// The Pay click's trace survives the buyer's visit to the provider's page: the attempt keeps the trace of the request that created
/// it, and the provider's webhook continues that trace with a <c>payment callback</c> span (ADR 0026).
/// </summary>
[Collection("payments")]
public class CallbackTraceTests(PaymentsFixture fixture)
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    /// <summary>The span id the caller sends. The attempt must store the server's own span, which is a child of this one.</summary>
    private const string CallerSpanId = "00f067aa0ba902b7";

    /// <summary>
    /// Trace T, the Pay click's. It carries the factory's prefix, because the factory keeps only spans with it. The rest is new in
    /// every test: all test classes share one app, so a fixed T would let one test find another test's span.
    /// </summary>
    private string NewPayTraceId() => fixture.TraceIdPrefix + Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(12));

    /// <summary>
    /// Trace W, the provider's webhook, where a test reads it only from a link or an outbox row: no prefix needed. The fallback tests
    /// look for spans in W, so they use <see cref="NewPayTraceId"/> for it instead.
    /// </summary>
    private static string NewWebhookTraceId() => Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(16));

    private static string TraceParent(string traceId) => $"00-{traceId}-{CallerSpanId}-01";

    private static string SpanIdOf(string traceParent) => traceParent.Split('-')[2];

    /// <summary>Orders' create call, sent inside trace <paramref name="traceId"/>: the attempt and its provider session.</summary>
    private async Task<PaymentAttempt> CreateInTraceAsync(Guid orderId, string traceId, HttpStatusCode expected = HttpStatusCode.Created)
    {
        using var client = fixture.CreateOrdersClient();
        client.DefaultRequestHeaders.Remove("traceparent");
        client.DefaultRequestHeaders.Add("traceparent", TraceParent(traceId));

        var response = await client.PostAsJsonAsync(
            "/payments", new { orderId, amount = 9.99m, returnUrl = "http://shop.test/orders" }, Ct);

        Assert.Equal(expected, response.StatusCode);
        return await fixture.QueryAsync(db => db.PaymentAttempts.AsNoTracking().SingleAsync(a => a.OrderId == orderId, Ct));
    }

    /// <summary>An attempt written straight to the table, as one from before this change, or with a damaged value.</summary>
    private async Task<PaymentAttempt> InsertAttemptAsync(string? traceParent)
    {
        var now = DateTimeOffset.UtcNow;
        var attempt = new PaymentAttempt
        {
            Id = Guid.CreateVersion7(),
            OrderId = Guid.NewGuid(),
            Amount = 9.99m,
            Status = PaymentStatus.Created,
            ProviderSessionId = $"cs_{Guid.NewGuid():N}",
            CheckoutUrl = "http://fakepay.test/checkout",
            SessionExpiresAt = now.AddMinutes(30),
            CreatedAt = now,
            UpdatedAt = now,
            TraceParent = traceParent,
        };
        await fixture.QueryAsync(db =>
        {
            db.PaymentAttempts.Add(attempt);
            return db.SaveChangesAsync(Ct);
        });
        return attempt;
    }

    private async Task<HttpResponseMessage> DeliverAsync(
        PaymentAttempt attempt, string type, string webhookTraceId, string? eventId = null)
    {
        using var client = fixture.CreateClient();
        return await TestWebhooks.PostAsync(
            client, eventId ?? $"evt_{Guid.NewGuid():N}", type, attempt.ProviderSessionId!, traceParent: TraceParent(webhookTraceId));
    }

    private Task<OutboxMessage> OutboxRowAsync<TEvent>(Guid orderId) =>
        fixture.QueryAsync(db => db.Set<OutboxMessage>()
            .SingleAsync(m => m.Type == typeof(TEvent).FullName && m.Key == orderId.ToString(), Ct));

    private int CallbackSpans(string traceId) =>
        fixture.ExportedSpans.Snapshot().Count(s => s.OperationName == "payment callback" && s.TraceId.ToHexString() == traceId);

    [Fact]
    public async Task Payment_attempt_remembers_the_trace_of_the_request_that_created_it()
    {
        var payTrace = NewPayTraceId();

        var attempt = await CreateInTraceAsync(Guid.NewGuid(), payTrace);

        Assert.NotNull(attempt.TraceParent);
        Assert.StartsWith($"00-{payTrace}-", attempt.TraceParent, StringComparison.Ordinal);
        // The server's request span, a child of the caller's span, not the caller's span itself.
        Assert.NotEqual(CallerSpanId, SpanIdOf(attempt.TraceParent));
    }

    [Fact]
    public async Task Second_create_for_the_same_order_keeps_the_first_trace()
    {
        var orderId = Guid.NewGuid();
        var first = await CreateInTraceAsync(orderId, NewPayTraceId());

        var second = await CreateInTraceAsync(orderId, NewPayTraceId(), HttpStatusCode.OK);

        Assert.NotNull(first.TraceParent);
        Assert.Equal(first.TraceParent, second.TraceParent);
    }

    [Fact]
    public async Task Callback_span_continues_the_pay_trace_and_links_to_the_webhook()
    {
        var payTrace = NewPayTraceId();
        var webhookTrace = NewWebhookTraceId();
        var attempt = await CreateInTraceAsync(Guid.NewGuid(), payTrace);

        var response = await DeliverAsync(attempt, TestWebhooks.Completed, webhookTrace);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var span = await fixture.WaitForSpanAsync(s => s.OperationName == "payment callback" && s.TraceId.ToHexString() == payTrace);
        Assert.Equal(SpanIdOf(attempt.TraceParent!), span.ParentSpanId.ToHexString());
        var link = Assert.Single(span.Links);
        Assert.Equal(webhookTrace, link.Context.TraceId.ToHexString());
        Assert.Equal(attempt.OrderId.ToString(), span.GetTagItem("order.id"));
        Assert.Equal(attempt.Id.ToString(), span.GetTagItem("payment.id"));
        Assert.Equal(ActivityKind.Internal, span.Kind);
    }

    [Fact]
    public async Task PaymentSucceeded_in_the_outbox_carries_the_pay_trace()
    {
        var payTrace = NewPayTraceId();
        var attempt = await CreateInTraceAsync(Guid.NewGuid(), payTrace);

        await DeliverAsync(attempt, TestWebhooks.Completed, NewWebhookTraceId());

        var row = await OutboxRowAsync<PaymentSucceeded>(attempt.OrderId);
        Assert.StartsWith($"00-{payTrace}-", row.TraceParent, StringComparison.Ordinal);
    }

    [Fact]
    public async Task Duplicate_webhook_starts_no_callback_span()
    {
        var payTrace = NewPayTraceId();
        var attempt = await CreateInTraceAsync(Guid.NewGuid(), payTrace);
        var eventId = $"evt_{Guid.NewGuid():N}";

        await DeliverAsync(attempt, TestWebhooks.Completed, NewWebhookTraceId(), eventId);
        await fixture.WaitForSpanAsync(s => s.OperationName == "payment callback" && s.TraceId.ToHexString() == payTrace);
        var again = await DeliverAsync(attempt, TestWebhooks.Completed, NewWebhookTraceId(), eventId);

        // The in-memory exporter exports each span as it ends, and the callback span ends before the response is written, so a
        // second span would already be here.
        Assert.Equal(HttpStatusCode.OK, again.StatusCode);
        Assert.Equal(1, CallbackSpans(payTrace));
        Assert.Equal(1, await fixture.CountOutboxAsync<PaymentSucceeded>(attempt.OrderId));
    }

    [Fact]
    public async Task Attempt_without_a_stored_trace_keeps_the_webhooks_own_trace()
    {
        var attempt = await InsertAttemptAsync(traceParent: null);

        await AssertTheWebhookStaysInItsOwnTraceAsync(attempt);
    }

    [Fact]
    public async Task Unparseable_stored_trace_is_ignored()
    {
        var attempt = await InsertAttemptAsync(traceParent: "not-a-trace");

        await AssertTheWebhookStaysInItsOwnTraceAsync(attempt);
    }

    /// <summary>
    /// The fallback for an attempt without a usable stored trace: the webhook succeeds, no <c>payment callback</c> span starts, and
    /// the outbox row is in the webhook's own trace W. Here W carries the factory's prefix, so the factory collects W's spans: a
    /// callback span started by mistake under the webhook's request (the default parent of <c>StartActivity</c>) would be seen.
    /// </summary>
    private async Task AssertTheWebhookStaysInItsOwnTraceAsync(PaymentAttempt attempt)
    {
        var webhookTrace = NewPayTraceId();

        var response = await DeliverAsync(attempt, TestWebhooks.Completed, webhookTrace);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal(PaymentStatus.Succeeded, (await fixture.GetAttemptAsync(attempt.Id)).Status);
        var row = await OutboxRowAsync<PaymentSucceeded>(attempt.OrderId);
        Assert.StartsWith($"00-{webhookTrace}-", row.TraceParent, StringComparison.Ordinal);

        // The webhook's own request span is collected, so W is a trace the factory sees. It ends after the response, later than a
        // callback span would, so once it is here a callback span would be too.
        await fixture.WaitForSpanAsync(s => s.Kind == ActivityKind.Server && s.TraceId.ToHexString() == webhookTrace);
        Assert.DoesNotContain(
            fixture.ExportedSpans.Snapshot(),
            s => s.OperationName == "payment callback"
                && (s.TraceId.ToHexString() == webhookTrace || s.GetTagItem("order.id") as string == attempt.OrderId.ToString()));
    }

    [Fact]
    public async Task Expired_session_callback_also_continues_the_pay_trace()
    {
        var payTrace = NewPayTraceId();
        var attempt = await CreateInTraceAsync(Guid.NewGuid(), payTrace);

        await DeliverAsync(attempt, TestWebhooks.Expired, NewWebhookTraceId());

        var row = await OutboxRowAsync<PaymentFailed>(attempt.OrderId);
        Assert.StartsWith($"00-{payTrace}-", row.TraceParent, StringComparison.Ordinal);
    }
}
