using System.Globalization;
using System.Net.Http.Json;
using System.Text.Json;

using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Storage;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;

using NewStore.Payments.Payments;

namespace NewStore.Payments.Tests;

/// <summary>
/// A session ends no later than <c>payBy</c>, the instant the caller's hold ends (ADR 0014, amendment of 2026-12). These tests run on
/// real time: with the shipped options a session ends 30 min 30 s after it is asked for, so each <c>payBy</c> is a minute or more
/// from that edge, and a slow run cannot move a case to the other side of it. The tests of the row lock hold that lock themselves
/// and move the app's clock instead of waiting (<see cref="CreateWhileTheRowIsLockedAsync"/>).
/// </summary>
[Collection("payments")]
public class PayByTests(PaymentsFixture fixture)
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private PaymentsOptions AppOptions => fixture.Services.GetRequiredService<IOptions<PaymentsOptions>>().Value;

    [Fact]
    public async Task A_create_whose_session_would_outlive_payBy_is_409_and_asks_for_no_session()
    {
        var orderId = Guid.NewGuid();
        using var client = fixture.CreateOrdersClient();

        var response = await CreateAsync(client, orderId, DateTimeOffset.UtcNow.AddMinutes(29));

        await AssertHoldTooShortAsync(response);
        // At most the attempt row, which a create inserts before it takes the lock and decides, and never a session.
        var attempts = await AttemptsAsync(orderId);
        Assert.True(attempts.Count <= 1, $"The order has {attempts.Count} attempts.");
        Assert.All(attempts, a => Assert.Null(a.ProviderSessionId));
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
        await LeaveAnAttemptWithoutASessionAsync(client, orderId);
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
    public async Task A_create_that_waits_for_the_row_lock_while_its_window_closes_is_409_and_asks_for_no_session()
    {
        var orderId = Guid.NewGuid();
        using var client = fixture.CreateOrdersClient();
        await LeaveAnAttemptWithoutASessionAsync(client, orderId);
        var requestsSoFar = fixture.Provider.SessionRequestsFor(orderId).Count;

        var response = await CreateWhileTheRowIsLockedAsync(
            client, orderId, PayByThatFitsForAMinute(), moveClockBy: TimeSpan.FromMinutes(2));

        await AssertHoldTooShortAsync(response);
        var kept = await fixture.QueryAsync(db => db.PaymentAttempts.AsNoTracking().SingleAsync(a => a.OrderId == orderId, Ct));
        Assert.Null(kept.ProviderSessionId);
        Assert.Equal(requestsSoFar, fixture.Provider.SessionRequestsFor(orderId).Count);
    }

    [Fact]
    public async Task A_create_that_waits_for_the_row_lock_while_another_call_stores_a_session_gets_that_session()
    {
        var orderId = Guid.NewGuid();
        using var client = fixture.CreateOrdersClient();
        await LeaveAnAttemptWithoutASessionAsync(client, orderId);
        var requestsSoFar = fixture.Provider.SessionRequestsFor(orderId).Count;

        // The lock's holder stores a session, as a create that got the provider's answer does. The waiter's own window has closed
        // by then, so only the look under the lock, before the check, can give it this session.
        var response = await CreateWhileTheRowIsLockedAsync(
            client, orderId, PayByThatFitsForAMinute(), moveClockBy: TimeSpan.FromMinutes(2), whileLocked: StoreASession(orderId));

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var payment = (await response.Content.ReadFromJsonAsync<PaymentResponse>(Ct))!;
        Assert.Equal(StoredCheckoutUrl(orderId), payment.CheckoutUrl);
        Assert.Equal(requestsSoFar, fixture.Provider.SessionRequestsFor(orderId).Count);
    }

    [Fact]
    public async Task A_repeat_that_no_longer_fits_waits_for_a_create_at_the_provider_and_gets_its_session()
    {
        // A create is at the provider: the attempt exists without a session, and that create holds its row lock. A repeat arrives
        // when a new session would no longer fit. It must not be refused before the lock: the create ahead of it is about to
        // store a session, and the buyer may already hold its URL.
        var orderId = Guid.NewGuid();
        using var client = fixture.CreateOrdersClient();
        await LeaveAnAttemptWithoutASessionAsync(client, orderId);
        var requestsSoFar = fixture.Provider.SessionRequestsFor(orderId).Count;

        var response = await CreateWhileTheRowIsLockedAsync(client, orderId, PayByThatNoLongerFits(), whileLocked: StoreASession(orderId));

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var payment = (await response.Content.ReadFromJsonAsync<PaymentResponse>(Ct))!;
        Assert.Equal(StoredCheckoutUrl(orderId), payment.CheckoutUrl);
        Assert.Equal(requestsSoFar, fixture.Provider.SessionRequestsFor(orderId).Count);
    }

    [Fact]
    public async Task A_repeat_that_no_longer_fits_behind_a_create_that_stored_nothing_is_409_and_asks_for_no_session()
    {
        // The same start, but the create ahead of it fails at the provider and stores nothing: under the lock the repeat finds no
        // session, checks its own window, and is refused.
        var orderId = Guid.NewGuid();
        using var client = fixture.CreateOrdersClient();
        await LeaveAnAttemptWithoutASessionAsync(client, orderId);
        var requestsSoFar = fixture.Provider.SessionRequestsFor(orderId).Count;

        var response = await CreateWhileTheRowIsLockedAsync(client, orderId, PayByThatNoLongerFits());

        await AssertHoldTooShortAsync(response);
        var kept = await fixture.QueryAsync(db => db.PaymentAttempts.AsNoTracking().SingleAsync(a => a.OrderId == orderId, Ct));
        Assert.Null(kept.ProviderSessionId);
        Assert.Equal(requestsSoFar, fixture.Provider.SessionRequestsFor(orderId).Count);
    }

    [Fact]
    public async Task Two_creates_that_both_read_no_attempt_and_no_longer_fit_are_both_refused_and_leave_one_attempt()
    {
        // Both creates make their first read before either has inserted the attempt: the test's own insert, not yet committed, is
        // invisible to those reads and makes both inserts wait. Neither may be refused before it has inserted and taken the lock.
        var orderId = Guid.NewGuid();
        using var client = fixture.CreateOrdersClient();
        var payBy = PayByThatNoLongerFits();
        await using var blocker = await Blocker.InsertTheAttemptAsync(fixture, orderId);

        Task<HttpResponseMessage>[] creates = [CreateAsync(client, orderId, payBy), CreateAsync(client, orderId, payBy)];
        await blocker.WaitUntilWaitingAtTheInsertAsync(creates);
        await blocker.RollbackAsync();
        var responses = await Task.WhenAll(creates);

        foreach (var response in responses)
        {
            await AssertHoldTooShortAsync(response);
        }

        var attempt = Assert.Single(await AttemptsAsync(orderId));
        Assert.Null(attempt.ProviderSessionId);
        Assert.Empty(fixture.Provider.SessionRequestsFor(orderId));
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

    /// <summary>A create that meets a provider outage: the attempt stays, without a session (ADR 0014, decision 6).</summary>
    private async Task LeaveAnAttemptWithoutASessionAsync(HttpClient client, Guid orderId)
    {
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
    }

    /// <summary>
    /// Sends a create for an order whose attempt has no session while the test holds the attempt's row lock, as another create
    /// that is calling the provider would, and returns its answer. The create must reach the lock and wait there; it fails the test
    /// if it answers first. While it waits, the app's clock moves by <paramref name="moveClockBy"/>, then
    /// <paramref name="whileLocked"/> runs in the lock's transaction, which commits, and the create goes on. No step waits a fixed
    /// time: PostgreSQL says when the create is waiting.
    /// </summary>
    private async Task<HttpResponseMessage> CreateWhileTheRowIsLockedAsync(
        HttpClient client, Guid orderId, DateTimeOffset payBy, TimeSpan moveClockBy = default, Func<PaymentsDbContext, Task>? whileLocked = null)
    {
        await using var rowLock = await Blocker.TakeTheRowLockAsync(fixture, orderId);
        try
        {
            var create = CreateAsync(client, orderId, payBy);
            await rowLock.WaitUntilWaitingForTheRowLockAsync(create);
            fixture.Clock.Advance(moveClockBy);
            if (whileLocked is not null)
            {
                await whileLocked(rowLock.Db);
            }

            await rowLock.CommitAsync();
            return await create;
        }
        finally
        {
            fixture.Clock.Reset();
        }
    }

    /// <summary>A minute past the end of a session asked for now: a new session fits, with a minute to spare.</summary>
    private DateTimeOffset PayByThatFitsForAMinute() => SessionWindow.End(fixture.Clock.GetUtcNow(), AppOptions) + TimeSpan.FromMinutes(1);

    /// <summary>A minute before the end of a session asked for now: a new session no longer fits, and every moment makes it worse.</summary>
    private DateTimeOffset PayByThatNoLongerFits() => SessionWindow.End(fixture.Clock.GetUtcNow(), AppOptions) - TimeSpan.FromMinutes(1);

    /// <summary>
    /// Writes a session into the order's attempt, as a create that got the provider's answer does. The session id is the order's
    /// own, because <c>provider_session_id</c> is unique across the shared database.
    /// </summary>
    private static Func<PaymentsDbContext, Task> StoreASession(Guid orderId) => db => db.Database.ExecuteSqlAsync(
        $"""
        UPDATE payment_attempts
        SET provider_session_id = {"cs_stored_" + orderId}, checkout_url = {StoredCheckoutUrl(orderId)},
            session_expires_at = now() + interval '30 minutes'
        WHERE order_id = {orderId}
        """,
        Ct);

    private static string StoredCheckoutUrl(Guid orderId) => $"http://fakepay.test/checkout/cs_stored_{orderId}";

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

    private Task<List<PaymentAttempt>> AttemptsAsync(Guid orderId) =>
        fixture.QueryAsync(db => db.PaymentAttempts.AsNoTracking().Where(a => a.OrderId == orderId).ToListAsync(Ct));

    private static async Task AssertHoldTooShortAsync(HttpResponseMessage response)
    {
        Assert.Equal(HttpStatusCode.Conflict, response.StatusCode);
        Assert.Equal("application/problem+json", response.Content.Headers.ContentType?.MediaType);
        var problem = await response.Content.ReadFromJsonAsync<JsonElement>(Ct);
        Assert.Equal("urn:newstore:problem:hold-too-short", problem.GetProperty("type").GetString());
        Assert.Equal("The hold ends before a payment session would.", problem.GetProperty("title").GetString());
    }

    /// <summary>
    /// A .NET tick is a tenth of a microsecond (<see cref="TimeSpan.TicksPerMicrosecond"/>), and PostgreSQL keeps microseconds, so a
    /// stored time can lose the last digit.
    /// </summary>
    private static void AssertSameMicrosecond(DateTimeOffset expected, DateTimeOffset actual) =>
        Assert.True((actual - expected).Duration() < TimeSpan.FromMicroseconds(1), $"Expected {expected:O}, got {actual:O}.");

    /// <summary>
    /// A transaction the test keeps open so that the app's statements wait for it, until it is committed, rolled back or disposed:
    /// either the attempt's row lock, as a create that is calling the provider holds it, or the order's attempt inserted and not yet
    /// committed, so that every create's insert waits.
    /// </summary>
    private sealed class Blocker(AsyncServiceScope scope, IDbContextTransaction transaction, PaymentsDbContext db) : IAsyncDisposable
    {
        public PaymentsDbContext Db => db;

        public static Task<Blocker> TakeTheRowLockAsync(PaymentsFixture fixture, Guid orderId) => StartAsync(
            fixture, db => db.Database.ExecuteSqlAsync($"SELECT 1 FROM payment_attempts WHERE order_id = {orderId} FOR UPDATE", Ct));

        /// <summary>
        /// Inserts the order's attempt without committing it. A create's first read cannot see that row, and its insert waits for this
        /// transaction: PostgreSQL makes a would-be inserter wait for an uncommitted conflicting insert (ADR 0014, decision 5).
        /// </summary>
        public static Task<Blocker> InsertTheAttemptAsync(PaymentsFixture fixture, Guid orderId) => StartAsync(
            fixture, db => db.Database.ExecuteSqlAsync(
                $"""
                INSERT INTO payment_attempts (id, order_id, amount, status, created_at, updated_at)
                VALUES ({Guid.CreateVersion7()}, {orderId}, 9.99, 'Created', now(), now())
                """,
                Ct));

        private static async Task<Blocker> StartAsync(PaymentsFixture fixture, Func<PaymentsDbContext, Task> statement)
        {
            var scope = fixture.Services.CreateAsyncScope();
            var db = scope.ServiceProvider.GetRequiredService<PaymentsDbContext>();
            var transaction = await db.Database.BeginTransactionAsync(Ct);
            await statement(db);
            return new Blocker(scope, transaction, db);
        }

        /// <summary>Returns once <paramref name="create"/> waits for this transaction in the <c>SELECT … FOR UPDATE</c> after its insert.</summary>
        public Task WaitUntilWaitingForTheRowLockAsync(Task<HttpResponseMessage> create) =>
            WaitUntilWaitingAsync("FOR UPDATE", "the row lock", [create]);

        /// <summary>Returns once every one of <paramref name="creates"/> waits for this transaction in its insert.</summary>
        public Task WaitUntilWaitingAtTheInsertAsync(params Task<HttpResponseMessage>[] creates) =>
            WaitUntilWaitingAsync("INSERT INTO payment_attempts", "its insert", creates);

        /// <summary>
        /// Returns once every one of <paramref name="creates"/> waits for this transaction in a statement that contains
        /// <paramref name="statement"/>, and fails the test if one answers first. <c>pg_blocking_pids(pid)</c> lists the sessions
        /// that block <c>pid</c>. PostgreSQL shows the sessions' queries as it first saw them in a transaction, and this one stays
        /// open, so each look starts with <c>pg_stat_clear_snapshot()</c>.
        /// </summary>
        private async Task WaitUntilWaitingAsync(string statement, string what, Task<HttpResponseMessage>[] creates)
        {
            var deadline = DateTime.UtcNow + TimeSpan.FromSeconds(30);
            while (DateTime.UtcNow < deadline)
            {
                if (creates.FirstOrDefault(c => c.IsCompleted) is { } answered)
                {
                    Assert.Fail($"The create answered {(await answered).StatusCode} without waiting for {what}.");
                }

                await db.Database.ExecuteSqlRawAsync("SELECT pg_stat_clear_snapshot()", Ct);
                var waiting = await db.Database.SqlQuery<int>(
                    $"""
                    SELECT count(*)::int AS "Value" FROM pg_stat_activity
                    WHERE pg_backend_pid() = ANY (pg_blocking_pids(pid)) AND query LIKE {"%" + statement + "%"}
                    """).SingleAsync(Ct);
                if (waiting >= creates.Length)
                {
                    return;
                }

                await Task.Delay(20, Ct);
            }

            await db.Database.ExecuteSqlRawAsync("SELECT pg_stat_clear_snapshot()", Ct);
            var sessions = await db.Database.SqlQueryRaw<string>(
                """
                SELECT format('pid %s, %s, waits on %s, blocked by %s: %s', pid, state, coalesce(wait_event_type, '-'),
                              pg_blocking_pids(pid), left(query, 90)) AS "Value"
                FROM pg_stat_activity WHERE datname = current_database()
                """).ToListAsync(Ct);
            var self = await db.Database.SqlQueryRaw<int>("SELECT pg_backend_pid() AS \"Value\"").SingleAsync(Ct);
            Assert.Fail($"Not every create waited for {what} within 30 s. This session is pid {self}; the database's sessions:\n{string.Join('\n', sessions)}");
        }

        public Task CommitAsync() => transaction.CommitAsync(Ct);

        public Task RollbackAsync() => transaction.RollbackAsync(Ct);

        public async ValueTask DisposeAsync()
        {
            await transaction.DisposeAsync();
            await scope.DisposeAsync();
        }
    }
}
