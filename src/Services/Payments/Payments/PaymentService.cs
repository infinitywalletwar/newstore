using System.Diagnostics;

using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;

using NewStore.Payments.Provider;

namespace NewStore.Payments.Payments;

public abstract record CreatePaymentOutcome
{
    /// <summary>The order's payment, with its session. <c>Created</c> is true only for the call that inserted the attempt.</summary>
    public sealed record Ready(PaymentAttempt Attempt, bool Created) : CreatePaymentOutcome;

    /// <summary>A new session would end after the caller's <c>payBy</c>, so none was asked for.</summary>
    public sealed record HoldTooShort : CreatePaymentOutcome;
}

/// <summary>
/// Creates a payment and its provider session, so that any number of calls for one order end with one of each, and a new session
/// never ends after the caller's deadline.
/// </summary>
public sealed class PaymentService(PaymentsDbContext db, IPaymentProvider provider, IOptions<PaymentsOptions> options, TimeProvider time)
{
    /// <summary>
    /// The payment for <paramref name="orderId"/>, with a provider session. An order that already has a session gets it back whatever
    /// <paramref name="payBy"/> says. A session that would end after <paramref name="payBy"/> is refused: at once for an order with
    /// no attempt yet, and otherwise under the attempt's row lock, after looking for a session again, so a repeat that waited behind
    /// a create still at the provider gets that create's session. Throws a transient exception when the provider cannot be reached;
    /// the attempt then stays, without a session, and a repeated call finishes it with the same idempotency key.
    /// </summary>
    public async Task<CreatePaymentOutcome> CreateAsync(
        Guid orderId, decimal amount, string returnUrl, DateTimeOffset? payBy, CancellationToken ct)
    {
        // A repeat of a create gets the session the buyer needs, whatever payBy says now (ADR 0014, decision 6).
        var existing = await db.PaymentAttempts.AsNoTracking().SingleOrDefaultAsync(a => a.OrderId == orderId, ct);
        if (existing is { ProviderSessionId: not null })
        {
            return new CreatePaymentOutcome.Ready(existing, Created: false);
        }

        // An order with no attempt yet is refused before anything is written: no row, and no provider request. An attempt without a
        // session may belong to a create that is at the provider right now, holding the row lock, so that decision waits for the lock.
        var now = time.GetUtcNow();
        if (existing is null && !SessionWindow.Fits(SessionWindow.End(now, options.Value), payBy))
        {
            return new CreatePaymentOutcome.HoldTooShort();
        }

        // The Pay click's trace, kept for the provider's webhook (ADR 0026). Read as Outbox.Enqueue reads it: only a W3C id is a traceparent.
        var traceParent = Activity.Current is { IdFormat: ActivityIdFormat.W3C } current ? current.Id : null;
        // The unique index on order_id decides which of several parallel calls inserts. The others insert nothing and no error is raised
        // (ON CONFLICT DO NOTHING), then read the winner's row, so the attempt keeps the trace of the call that created it.
        var inserted = await db.Database.ExecuteSqlAsync(
            $"""
            INSERT INTO payment_attempts (id, order_id, amount, status, created_at, updated_at, trace_parent)
            VALUES ({Guid.CreateVersion7()}, {orderId}, {amount}, {nameof(PaymentStatus.Created)}, {now}, {now}, {traceParent})
            ON CONFLICT (order_id) DO NOTHING
            """,
            ct);

        var attempt = await db.PaymentAttempts.AsNoTracking().SingleAsync(a => a.OrderId == orderId, ct);
        var created = inserted == 1;
        return attempt.ProviderSessionId is null
            ? await EnsureSessionAsync(attempt.Id, returnUrl, payBy, created, ct)
            : new CreatePaymentOutcome.Ready(attempt, created);
    }

    /// <summary>
    /// Locks the attempt's row, and then looks again before calling the provider: a call that waited for the lock finds the session
    /// the first call stored and makes no request. A call that waited has also lost time, so the session's end is computed from the
    /// clock after the lock, checked against <paramref name="payBy"/> again, and that same end is sent to the provider. The cost: a pooled connection, the row lock and the transaction stay for the whole provider call. That call has its own pipeline (<see cref="FakePayProviderRegistration"/>): at most one retry, 2 s per attempt and 5 s in all by default, so the lock is released well inside the caller's 10 s attempt timeout.
    /// </summary>
    private async Task<CreatePaymentOutcome> EnsureSessionAsync(
        Guid attemptId, string returnUrl, DateTimeOffset? payBy, bool created, CancellationToken ct)
    {
        await using var transaction = await db.Database.BeginTransactionAsync(ct);
        await db.Database.ExecuteSqlAsync($"SELECT 1 FROM payment_attempts WHERE id = {attemptId} FOR UPDATE", ct);

        var attempt = await db.PaymentAttempts.AsNoTracking().SingleAsync(a => a.Id == attemptId, ct);
        if (attempt.ProviderSessionId is not null)
        {
            return new CreatePaymentOutcome.Ready(attempt, created);
        }

        var expiresAt = SessionWindow.End(time.GetUtcNow(), options.Value);
        if (!SessionWindow.Fits(expiresAt, payBy))
        {
            // The attempt stays without a session, as it does after a provider outage.
            await transaction.RollbackAsync(ct);
            return new CreatePaymentOutcome.HoldTooShort();
        }

        var session = await provider.CreateSessionAsync(attempt, successUrl: returnUrl, cancelUrl: returnUrl, expiresAt, ct);
        var now = time.GetUtcNow();
        await db.PaymentAttempts.Where(a => a.Id == attemptId).ExecuteUpdateAsync(
            set => set
                .SetProperty(a => a.ProviderSessionId, session.SessionId)
                .SetProperty(a => a.CheckoutUrl, session.CheckoutUrl)
                .SetProperty(a => a.SessionExpiresAt, session.ExpiresAt)
                .SetProperty(a => a.UpdatedAt, now),
            ct);
        await transaction.CommitAsync(ct);

        return new CreatePaymentOutcome.Ready(await db.PaymentAttempts.AsNoTracking().SingleAsync(a => a.Id == attemptId, ct), created);
    }
}
