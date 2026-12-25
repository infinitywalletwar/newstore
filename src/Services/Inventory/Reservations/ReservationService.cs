using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;

using NewStore.Contracts.Inventory;
using NewStore.Messaging;

namespace NewStore.Inventory;

public abstract record ConfirmOutcome
{
    /// <summary>
    /// Confirmed now, or by an earlier call: the number is the same. <c>Retaken</c>: the sweep had expired the held reservation,
    /// and this call took a copy back from the shelf for it.
    /// </summary>
    public sealed record Confirmed(Reservation Reservation, int CopyNumber, bool Retaken = false) : ConfirmOutcome;
    public sealed record NotFound : ConfirmOutcome;
    public sealed record Expired : ConfirmOutcome;
    public sealed record Released : ConfirmOutcome;
}

public abstract record HoldOutcome
{
    /// <summary>Held now, or already Held or Confirmed: the reservation unchanged.</summary>
    public sealed record Ok(Reservation Reservation) : HoldOutcome;
    public sealed record NotFound : HoldOutcome;
    public sealed record Expired : HoldOutcome;
    public sealed record Released : HoldOutcome;
}

public abstract record ReleaseOutcome
{
    /// <summary>Released now, or earlier (releasing is idempotent).</summary>
    public sealed record Done : ReleaseOutcome;
    public sealed record NotFound : ReleaseOutcome;
    public sealed record AlreadyConfirmed : ReleaseOutcome;
}

/// <summary>Hold, confirm, release and sweep: everything that happens to a reservation after it was made.</summary>
public sealed class ReservationService(
    InventoryDbContext db, TimeProvider time, IOutbox outbox, IOptions<InventoryOptions> options, InventoryMetrics metrics)
{
    /// <summary>
    /// The buyer is paying: a Pending reservation that is still in time becomes Held, and keeps its copy for
    /// <see cref="InventoryOptions.HoldTtl"/> from now. The deadline moves once: holding again changes nothing, so a retried
    /// hold cannot stretch it. A Pending reservation past its ten minutes is expired here, as confirm does it.
    /// </summary>
    public async Task<HoldOutcome> HoldAsync(Guid reservationId, CancellationToken ct)
    {
        await using var transaction = await db.Database.BeginTransactionAsync(ct);

        var reservation = await LockAsync(reservationId, ct);
        if (reservation is null)
        {
            return new HoldOutcome.NotFound();
        }

        switch (reservation.Status)
        {
            case ReservationStatus.Held or ReservationStatus.Confirmed:
                return new HoldOutcome.Ok(reservation);
            case ReservationStatus.Released:
                return new HoldOutcome.Released();
            case ReservationStatus.Expired:
                return new HoldOutcome.Expired();
        }

        var now = time.GetUtcNowToMicrosecond();
        if (reservation.ExpiresAt <= now)
        {
            reservation.Status = ReservationStatus.Expired;
            await ReturnCopyAsync(reservation.EditionId, ct);
            await db.SaveChangesAsync(ct);
            await transaction.CommitAsync(ct);
            return new HoldOutcome.Expired();
        }

        reservation.Status = ReservationStatus.Held;
        reservation.HeldAt = now;
        reservation.ExpiresAt = now + options.Value.HoldTtl;
        await db.SaveChangesAsync(ct);
        await transaction.CommitAsync(ct);
        return new HoldOutcome.Ok(reservation);
    }

    /// <summary>
    /// The buyer paid: the reservation gets the next copy number. A reservation that was never held and is past its ten
    /// minutes is expired, because the buyer never started paying. A held one past its deadline is late, not lost (ADR 0013,
    /// "Amendment, 2026-12"): if the sweep has not reached it, it still has its copy and is confirmed; if the sweep expired it,
    /// a copy is taken back from the shelf when one is there (<see cref="RetakeCopyAsync"/>), and otherwise the answer is
    /// Expired and Orders refunds.
    /// </summary>
    public async Task<ConfirmOutcome> ConfirmAsync(Guid reservationId, CancellationToken ct)
    {
        // Measured once the confirm has its outcome: an attempt that throws (a 500, which Orders sends again) records nothing.
        var (outcome, lateness) = await ConfirmLockedAsync(reservationId, ct);
        metrics.RecordConfirm(outcome, lateness);
        return outcome;
    }

    /// <returns>
    /// The outcome, and how long after <see cref="Reservation.ExpiresAt"/> the confirm of a held reservation arrived: null when
    /// it was in time, never held, or already confirmed.
    /// </returns>
    private async Task<(ConfirmOutcome Outcome, TimeSpan? Lateness)> ConfirmLockedAsync(Guid reservationId, CancellationToken ct)
    {
        await using var transaction = await db.Database.BeginTransactionAsync(ct);

        // Two confirms of one reservation run one after the other: the second waits here for the first to commit.
        var reservation = await LockAsync(reservationId, ct);
        if (reservation is null)
        {
            return (new ConfirmOutcome.NotFound(), null);
        }

        switch (reservation.Status)
        {
            case ReservationStatus.Confirmed:
                var number = await db.Copies
                    .Where(c => c.ReservationId == reservationId)
                    .Select(c => c.Number)
                    .SingleAsync(ct);
                return (new ConfirmOutcome.Confirmed(reservation, number), null);
            case ReservationStatus.Released:
                return (new ConfirmOutcome.Released(), null);
            case ReservationStatus.Expired when reservation.HeldAt is null:
                // It ran out before the buyer started paying: no payment can be in flight for it.
                return (new ConfirmOutcome.Expired(), null);
        }

        var now = time.GetUtcNowToMicrosecond();
        var late = reservation.ExpiresAt <= now;
        if (late && reservation.Status == ReservationStatus.Pending)
        {
            // Too late to start paying, and the sweeper has not got here yet: do its work for this one reservation.
            reservation.Status = ReservationStatus.Expired;
            await ReturnCopyAsync(reservation.EditionId, ct);
            await db.SaveChangesAsync(ct);
            await transaction.CommitAsync(ct);
            return (new ConfirmOutcome.Expired(), null);
        }

        // A late one here was held (a late Pending one returned above): the buyer started paying in time, so how late the confirm
        // arrived is measured, whatever its outcome.
        TimeSpan? lateness = late ? now - reservation.ExpiresAt : null;

        // Held, in time or late: the reservation still has its copy. Expired after a hold: the sweep gave the copy back to the
        // shelf, so take one back first. Zero rows: none is left (another buyer has it, or the sale ended and withdrew the rest).
        // Nothing was written, and Orders refunds.
        var retaken = reservation.Status == ReservationStatus.Expired;
        if (retaken && await RetakeCopyAsync(reservation.EditionId, ct) == 0)
        {
            return (new ConfirmOutcome.Expired(), lateness);
        }

        // The number comes from a counter on the edition row, not from count(*) + 1. The UPDATE locks the
        // row until this transaction ends, so numbers follow commit order, and a rolled-back confirm
        // rolls the counter back too: no gaps. RETURNING makes it one statement. The query is not
        // composed with LINQ (no SingleAsync). When a LINQ operator follows, EF treats the SQL as a subquery
        // and composes over it ("Composing with LINQ" and "Querying scalar types" in
        // https://learn.microsoft.com/ef/core/querying/sql-queries). PostgreSQL allows a data-modifying
        // statement only at the top level or in a WITH attached to it
        // (https://www.postgresql.org/docs/current/queries-with.html#QUERIES-WITH-MODIFYING),
        // so an UPDATE inside a subquery is not valid. ToListAsync adds no operator; we take the single row ourselves.
        var assigned = await db.Database
            .SqlQuery<int>($"""
                UPDATE editions SET copies_assigned = copies_assigned + 1
                WHERE id = {reservation.EditionId}
                RETURNING copies_assigned AS "Value"
                """)
            .ToListAsync(ct);

        db.Copies.Add(new Copy
        {
            Id = Guid.CreateVersion7(),
            EditionId = reservation.EditionId,
            Number = assigned.Single(),
            OwnerId = reservation.BuyerId,
            ReservationId = reservation.Id,
            AssignedAt = now,
        });
        reservation.Status = ReservationStatus.Confirmed;

        // In this transaction, so the event exists if and only if the copy was assigned. A repeated confirm returned above
        // (Confirmed) and publishes nothing.
        var edition = await db.Editions.AsNoTracking()
            .Where(e => e.Id == reservation.EditionId)
            .Select(e => new { e.VideoId, e.Format })
            .SingleAsync(ct);
        outbox.Enqueue(
            new CopyAssigned
            {
                EventId = Guid.CreateVersion7(now),
                OccurredAt = now,
                ReservationId = reservation.Id,
                EditionId = reservation.EditionId,
                VideoId = edition.VideoId,
                Format = edition.Format.ToString(),
                OwnerId = reservation.BuyerId,
                CopyNumber = assigned.Single(),
            },
            CopyAssigned.Topic,
            reservation.EditionId.ToString());
        try
        {
            await db.SaveChangesAsync(ct);
        }
        catch (DbUpdateException ex) when (retaken && ReserveSupport.IsReservationConflict(ex))
        {
            // Confirmed puts the row back under the unique index on (edition, buyer), and the buyer already has a live
            // reservation or a copy of this edition: the retake yields to it (C-1, one copy per buyer). Rolling back returns
            // the copy taken back and the counter with it.
            await transaction.RollbackAsync(ct);
            db.ChangeTracker.Clear();
            return (new ConfirmOutcome.Expired(), lateness);
        }

        await transaction.CommitAsync(ct);
        return (new ConfirmOutcome.Confirmed(reservation, assigned.Single(), retaken), lateness);
    }

    public async Task<ReleaseOutcome> ReleaseAsync(Guid reservationId, CancellationToken ct)
    {
        await using var transaction = await db.Database.BeginTransactionAsync(ct);

        var reservation = await LockAsync(reservationId, ct);
        if (reservation is null)
        {
            return new ReleaseOutcome.NotFound();
        }

        switch (reservation.Status)
        {
            case ReservationStatus.Confirmed:
                return new ReleaseOutcome.AlreadyConfirmed();
            case ReservationStatus.Pending or ReservationStatus.Held:
                reservation.Status = ReservationStatus.Released;
                await ReturnCopyAsync(reservation.EditionId, ct);
                await db.SaveChangesAsync(ct);
                await transaction.CommitAsync(ct);
                break;
        }

        return new ReleaseOutcome.Done();
    }

    // Lock order, for every path in this class that touches both tables: the reservation row first, the edition row second.
    // Reserve is the exception: it takes the edition row, then the reservation indexes. That can deadlock with the sweep in
    // two cases: a buyer reserves the edition again, with a new id or with the id of the very reservation the sweep is expiring.
    // PostgreSQL aborts one transaction, and ConditionalUpdateStrategy resends the reserve statement once on 40P01
    // (ADR 0013, "Amendment, 2026-11", "Lock order").
    // - HoldAsync, ConfirmAsync and ReleaseAsync: LockAsync (SELECT ... FOR UPDATE on the reservation), then
    //   ReturnCopyAsync (the expiry branches of hold and confirm, and release), or RetakeCopyAsync (a late confirm) and the
    //   counter UPDATE on the edition, then the reservation row's UPDATE.
    //   One cycle with the sweep is new with the retake (ADR 0013, "Amendment, 2026-12"): the buyer reserved the edition again,
    //   and the sweep is expiring that second reservation while the first one's late confirm retakes a copy. The sweep has
    //   updated the second row and waits for the edition row; the confirm holds the edition row, and its UPDATE to Confirmed
    //   waits in the (edition, buyer) index for the sweep's uncommitted row ("the would-be inserter must wait",
    //   https://www.postgresql.org/docs/current/index-unique-checks.html). PostgreSQL aborts one of them with 40P01. An aborted
    //   sweep runs again on its next tick, and the confirm yields (409, a refund); an aborted confirm is a 500, which Orders'
    //   client turns into a transient failure, so the handler runs again and meets the settled state (the copy, if one is on the
    //   shelf). No retry here. LateConfirmTests replays both endings (explicit tests). That is the one new cycle with
    //   ConditionalUpdate, the default; ConcurrencyToken's statement order inside SaveChanges is not checked (ADR 0013), so
    //   whether a same-buyer reserve with that strategy adds a second cycle is not known.
    // - SweepAsync: the data-modifying WITH updates the reservations, and the outer UPDATE editions reads
    //   `expired` through a GROUP BY, planned as a HashAggregate. For that node the executor fills the hash
    //   table from all of `expired` before it retrieves the first group: ExecAgg calls agg_fill_hash_table, then
    //   agg_retrieve_hash_table (nodeAgg.c, REL_18_STABLE, https://github.com/postgres/postgres/blob/REL_18_STABLE/src/backend/executor/nodeAgg.c). So no edition row is locked
    //   before the last reservation row is. The plan is in ADR 0007, "Lock order".
    // PostgreSQL documents: "The sub-statements in WITH are executed concurrently with each other and with
    // the main query. Therefore, when using data-modifying statements in WITH, the order in which the
    // specified updates actually happen is unpredictable."
    // (https://www.postgresql.org/docs/current/queries-with.html#QUERIES-WITH-MODIFYING).
    // That sentence is why this comment exists. That is the executor's behaviour for the plan chosen, not a documented SQL guarantee;
    // LockOrderTests (50 expired confirms against 5 sweeps, 20 rounds) and LateConfirmTests (50 late confirms of held
    // reservations against 5 sweeps, 20 rounds) are the evidence, and show no deadlock.
    /// <summary>
    /// Expires every Pending or Held reservation due at <paramref name="now"/> and gives the copies back, in one
    /// statement: atomic, and safe with several instances sweeping (the second finds nothing left to update).
    /// Editions whose sale has ended get nothing back (<c>ended_at IS NULL</c> in the CASE); the returned count is
    /// still the number of reservations that expired. Returns how many reservations expired.
    /// </summary>
    public async Task<int> SweepAsync(DateTimeOffset now, CancellationToken ct)
    {
        // RETURNING one row per edition lets us count; the plain UPDATE would only report editions touched.
        var perEdition = await db.Database
            .SqlQuery<int>($"""
                WITH expired AS (
                    UPDATE reservations SET status = 'Expired'
                    WHERE status IN ('Pending', 'Held') AND expires_at <= {now}
                    RETURNING edition_id)
                UPDATE editions e SET copies_left = e.copies_left + CASE WHEN e.ended_at IS NULL THEN x.n ELSE 0 END
                FROM (SELECT edition_id, count(*) AS n FROM expired GROUP BY edition_id) x
                WHERE e.id = x.edition_id
                RETURNING x.n::int AS "Value"
                """)
            .ToListAsync(ct);
        return perEdition.Sum();
    }

    /// <summary>
    /// Loads the reservation and holds its row lock until the transaction ends. Not composed with LINQ,
    /// for the same reason as the counter query in <see cref="ConfirmLockedAsync"/>.
    /// </summary>
    private async Task<Reservation?> LockAsync(Guid id, CancellationToken ct)
    {
        var rows = await db.Reservations
            .FromSql($"SELECT * FROM reservations WHERE id = {id} FOR UPDATE")
            .ToListAsync(ct);
        return rows.SingleOrDefault();
    }

    // Atomic in SQL, so it never trips the edition's concurrency token or loses a concurrent reserve's decrement.
    // On an ended edition the copy stays withdrawn: the sale is over, so it does not go back on the shelf.
    private Task<int> ReturnCopyAsync(Guid editionId, CancellationToken ct) =>
        db.Editions
            .Where(e => e.Id == editionId)
            .ExecuteUpdateAsync(set => set.SetProperty(e => e.CopiesLeft, e => e.EndedAt == null ? e.CopiesLeft + 1 : e.CopiesLeft), ct);

    /// <summary>
    /// Takes a copy back from the shelf for a held reservation the sweep expired: the conditional update reserve uses, in
    /// confirm's transaction. One row: the edition row stays locked until the transaction ends. Zero rows: none is left or the
    /// sale ended. A concurrent reserve or retake of the edition waits for the row, then re-checks <c>copies_left &gt; 0</c> on
    /// the version it waited for, so the count cannot pass zero (ADR 0013, S2).
    /// </summary>
    private Task<int> RetakeCopyAsync(Guid editionId, CancellationToken ct) =>
        db.Database.ExecuteSqlAsync($"""
            UPDATE editions SET copies_left = copies_left - 1
            WHERE id = {editionId} AND copies_left > 0 AND ended_at IS NULL
            """, ct);
}
