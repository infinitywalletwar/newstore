using System.Globalization;
using System.Net.Http.Json;
using System.Text.Json;

using Microsoft.EntityFrameworkCore;

using NewStore.Payments.Payments;

namespace NewStore.Payments.Tests;

/// <summary>
/// A session ends no later than <c>payBy</c>, the instant the caller's hold ends (ADR 0014, amendment of 2026-12). These tests run on
/// real time: with the shipped options a session ends 30 min 30 s after it is asked for, so each <c>payBy</c> is a minute or more
/// from that edge, and a slow run cannot move a case to the other side of it.
/// </summary>
[Collection("payments")]
public class PayByTests(PaymentsFixture fixture)
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public async Task A_create_whose_session_would_outlive_payBy_is_409_and_makes_nothing()
    {
        var orderId = Guid.NewGuid();
        using var client = fixture.CreateOrdersClient();

        var response = await CreateAsync(client, orderId, DateTimeOffset.UtcNow.AddMinutes(29));

        await AssertHoldTooShortAsync(response);
        Assert.Equal(0, await CountAttemptsAsync(orderId));
        Assert.Empty(fixture.Provider.SessionRequestsFor(orderId));
    }

    [Fact]
    public async Task A_create_whose_session_fits_ends_at_or_before_payBy()
    {
        var orderId = Guid.NewGuid();
        var before = DateTimeOffset.UtcNow;
        var payBy = before.AddMinutes(32);
        using var client = fixture.CreateOrdersClient();

        var response = await CreateAsync(client, orderId, payBy);

        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
        // At least FakePay's minimum of 30 minutes (SessionEndpoints.cs), and no later than the caller's deadline.
        var sent = await SentExpiryAsync(orderId);
        Assert.InRange(sent, before.AddMinutes(30), payBy);
        var payment = (await response.Content.ReadFromJsonAsync<PaymentResponse>(Ct))!;
        AssertSameMicrosecond(sent, payment.SessionExpiresAt!.Value);
    }

    /// <summary>
    /// The first two rows are the brief's. A comparison of clock readings (<see cref="DateTimeOffset.DateTime"/>, or the text) gets
    /// them right by luck: east of UTC the reading of a payBy that fits is hours later, west of UTC the reading of one that does not
    /// is hours earlier. The last two rows swap the offsets, so such a comparison answers both of them wrongly.
    /// </summary>
    [Theory]
    [InlineData("+05:00", 32, HttpStatusCode.Created)]
    [InlineData("-08:00", 29, HttpStatusCode.Conflict)]
    [InlineData("-08:00", 32, HttpStatusCode.Created)]
    [InlineData("+05:00", 29, HttpStatusCode.Conflict)]
    public async Task The_session_end_is_compared_with_payBy_as_an_instant(string offset, int minutesAhead, HttpStatusCode expected)
    {
        var orderId = Guid.NewGuid();
        var payBy = DateTimeOffset.UtcNow.AddMinutes(minutesAhead)
            .ToOffset(TimeSpan.Parse(offset.TrimStart('+'), CultureInfo.InvariantCulture));
        // The premise: the request carries payBy written in that offset, as another service's clock would write it.
        Assert.EndsWith($"{offset}\"", JsonSerializer.Serialize(payBy, JsonSerializerOptions.Web), StringComparison.Ordinal);
        using var client = fixture.CreateOrdersClient();

        var response = await CreateAsync(client, orderId, payBy);

        if (expected == HttpStatusCode.Conflict)
        {
            await AssertHoldTooShortAsync(response);
            Assert.Empty(fixture.Provider.SessionRequestsFor(orderId));
        }
        else
        {
            Assert.Equal(HttpStatusCode.Created, response.StatusCode);
            Assert.True(await SentExpiryAsync(orderId) <= payBy);
        }
    }

    [Fact]
    public async Task A_repeat_for_an_order_that_has_a_session_returns_it_whatever_payBy_says()
    {
        var orderId = Guid.NewGuid();
        var first = await fixture.CreatePaymentAsync(orderId);
        using var client = fixture.CreateOrdersClient();

        // One minute is far too short for a new session, but the order has one, and the buyer needs its URL (ADR 0014, decision 6).
        var again = await CreateAsync(client, orderId, DateTimeOffset.UtcNow.AddMinutes(1));

        Assert.Equal(HttpStatusCode.OK, again.StatusCode);
        var payment = (await again.Content.ReadFromJsonAsync<PaymentResponse>(Ct))!;
        Assert.Equal(first.Id, payment.Id);
        Assert.Equal(first.CheckoutUrl, payment.CheckoutUrl);
        Assert.Single(fixture.Provider.SessionRequestsFor(orderId));
    }

    [Fact]
    public async Task A_slow_provider_does_not_move_the_session_past_payBy()
    {
        // The stub's default answer sleeps 150 ms (FakePayStub). The end is fixed before the call, so the value sent fits payBy,
        // and the value stored is that same value: an end worked out again after the answer would be later than the one sent.
        var orderId = Guid.NewGuid();
        var payBy = DateTimeOffset.UtcNow.AddMinutes(32);
        using var client = fixture.CreateOrdersClient();

        var response = await CreateAsync(client, orderId, payBy);

        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
        var sent = await SentExpiryAsync(orderId);
        Assert.True(sent <= payBy, $"Sent {sent:O}, payBy {payBy:O}.");
        var payment = (await response.Content.ReadFromJsonAsync<PaymentResponse>(Ct))!;
        var stored = await fixture.GetAttemptAsync(payment.Id);
        AssertSameMicrosecond(sent, stored.SessionExpiresAt!.Value);
    }

    [Fact]
    public async Task Ten_parallel_creates_with_payBy_make_one_session()
    {
        var orderId = Guid.NewGuid();
        var payBy = DateTimeOffset.UtcNow.AddMinutes(32);
        using var client = fixture.CreateOrdersClient();

        var responses = await Task.WhenAll(Enumerable.Range(0, 10).Select(_ => CreateAsync(client, orderId, payBy)));

        Assert.Equal(1, responses.Count(r => r.StatusCode == HttpStatusCode.Created));
        Assert.Equal(9, responses.Count(r => r.StatusCode == HttpStatusCode.OK));
        var payments = await Task.WhenAll(responses.Select(r => r.Content.ReadFromJsonAsync<PaymentResponse>(Ct)));
        Assert.Single(payments.Select(p => p!.Id).Distinct());
        Assert.Equal(1, await CountAttemptsAsync(orderId));
        Assert.Single(fixture.Provider.SessionRequestsFor(orderId));
    }

    [Fact]
    public async Task A_refusal_after_a_provider_outage_leaves_the_attempt_without_a_session()
    {
        // Finding P2's first step: the first create finds the provider down, so the attempt stays without a session.
        var orderId = Guid.NewGuid();
        using var client = fixture.CreateOrdersClient();
        var original = fixture.Provider.CreateSession;
        fixture.Provider.CreateSession = _ => new HttpResponseMessage(HttpStatusCode.ServiceUnavailable);
        try
        {
            var down = await CreateAsync(client, orderId, DateTimeOffset.UtcNow.AddMinutes(32));
            Assert.Equal(HttpStatusCode.ServiceUnavailable, down.StatusCode);
        }
        finally
        {
            fixture.Provider.CreateSession = original;
        }

        var requestsSoFar = fixture.Provider.SessionRequestsFor(orderId).Count;

        // The buyer comes back when less of the hold is left than a session would take.
        var late = await CreateAsync(client, orderId, DateTimeOffset.UtcNow.AddMinutes(29));

        await AssertHoldTooShortAsync(late);
        var kept = await fixture.QueryAsync(db => db.PaymentAttempts.AsNoTracking().SingleAsync(a => a.OrderId == orderId, Ct));
        Assert.Equal(PaymentStatus.Created, kept.Status);
        Assert.Null(kept.ProviderSessionId);
        Assert.Equal(requestsSoFar, fixture.Provider.SessionRequestsFor(orderId).Count);
    }

    [Fact]
    public void The_session_window_ends_30_min_30_s_after_now_and_fits_a_payBy_at_its_end()
    {
        var now = new DateTimeOffset(2026, 12, 25, 12, 0, 0, TimeSpan.Zero);

        var end = SessionWindow.End(now, new PaymentsOptions());

        Assert.Equal(new DateTimeOffset(2026, 12, 25, 12, 30, 30, TimeSpan.Zero), end);
        Assert.True(SessionWindow.Fits(end, payBy: end));
        Assert.True(SessionWindow.Fits(end, payBy: null));
        Assert.False(SessionWindow.Fits(end, payBy: end - TimeSpan.FromTicks(1)));
    }

    private static Task<HttpResponseMessage> CreateAsync(HttpClient client, Guid orderId, DateTimeOffset payBy) =>
        client.PostAsJsonAsync("/payments", new { orderId, amount = 9.99m, returnUrl = "http://shop.test/orders", payBy }, Ct);

    /// <summary>The <c>expiresAt</c> that Payments sent in the order's one session request.</summary>
    private async Task<DateTimeOffset> SentExpiryAsync(Guid orderId)
    {
        var request = Assert.Single(fixture.Provider.SessionRequestsFor(orderId));
        using var body = JsonDocument.Parse(await request.Content!.ReadAsStringAsync(Ct));
        return body.RootElement.GetProperty("expiresAt").GetDateTimeOffset();
    }

    private Task<int> CountAttemptsAsync(Guid orderId) =>
        fixture.QueryAsync(db => db.PaymentAttempts.CountAsync(a => a.OrderId == orderId, Ct));

    private static async Task AssertHoldTooShortAsync(HttpResponseMessage response)
    {
        Assert.Equal(HttpStatusCode.Conflict, response.StatusCode);
        Assert.Equal("application/problem+json", response.Content.Headers.ContentType?.MediaType);
        var problem = await response.Content.ReadFromJsonAsync<JsonElement>(Ct);
        Assert.Equal("urn:newstore:problem:hold-too-short", problem.GetProperty("type").GetString());
        Assert.Equal("The hold ends before a payment session would.", problem.GetProperty("title").GetString());
    }

    /// <summary>A .NET tick is a tenth of a microsecond, and PostgreSQL keeps microseconds, so a stored time can lose the last digit.</summary>
    private static void AssertSameMicrosecond(DateTimeOffset expected, DateTimeOffset actual) =>
        Assert.True((actual - expected).Duration() < TimeSpan.FromMicroseconds(1), $"Expected {expected:O}, got {actual:O}.");
}
