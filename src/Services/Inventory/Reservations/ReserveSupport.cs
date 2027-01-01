using Microsoft.EntityFrameworkCore;

using Npgsql;

namespace NewStore.Inventory;

/// <summary>
/// What both reserve strategies share. The caller chooses the reservation id, so a reserve is safe to send again, and a
/// parallel request with the same id may win while this one runs (ADR 0013). ConcurrencyToken looks the id up before it
/// takes a copy (<see cref="FindByIdAsync"/>) and again on every way it fails (<see cref="ExistingOrAsync"/>,
/// <see cref="SoldOutOrHoldingAsync"/>, <see cref="ResolveConflictAsync"/>). ConditionalUpdate looks it up only when its one
/// statement took no copy or broke a unique constraint, so a buyer who simply loses sends no lookup of its own (ADR 0013,
/// "Amendment, 2026-11").
/// </summary>
internal static class ReserveSupport
{
    /// <summary>
    /// True when the insert broke a unique constraint of <c>reservations</c>: the primary key (the id was taken) or the
    /// partial unique index on (edition, buyer) (the buyer already holds a copy). A unique violation on another table is not ours.
    /// </summary>
    public static bool IsReservationConflict(DbUpdateException ex) =>
        ex.InnerException is PostgresException postgres && IsReservationConflict(postgres);

    /// <inheritdoc cref="IsReservationConflict(DbUpdateException)"/>
    public static bool IsReservationConflict(PostgresException ex) =>
        ex is { SqlState: PostgresErrorCodes.UniqueViolation, TableName: "reservations" };

    public static Reservation NewPending(
        Guid reservationId, Guid editionId, Guid buyerId, TimeProvider time, InventoryOptions options)
    {
        var now = time.GetUtcNowToMicrosecond();
        return new Reservation
        {
            Id = reservationId,
            EditionId = editionId,
            BuyerId = buyerId,
            Status = ReservationStatus.Pending,
            ReservedAt = now,
            ExpiresAt = now + options.ReservationTtl,
        };
    }

    /// <summary>
    /// Null when nobody used the id; otherwise the answer <see cref="ForKnownId"/> gives.
    /// </summary>
    public static async Task<ReserveOutcome?> FindByIdAsync(
        InventoryDbContext db, Guid reservationId, Guid editionId, Guid buyerId, CancellationToken ct)
    {
        var existing = await db.Reservations.AsNoTracking().FirstOrDefaultAsync(r => r.Id == reservationId, ct);
        return existing is null ? null : ForKnownId(existing, editionId, buyerId);
    }

    /// <summary>
    /// The answer to a reserve whose id already has a reservation: <see cref="ReserveOutcome.Existing"/> when it belongs to
    /// this edition and buyer (the request was sent again, or a parallel one with this id won); <see cref="ReserveOutcome.IdTaken"/>
    /// when it belongs to another.
    /// </summary>
    public static ReserveOutcome ForKnownId(Reservation existing, Guid editionId, Guid buyerId) =>
        existing.EditionId == editionId && existing.BuyerId == buyerId
            ? new ReserveOutcome.Existing(existing)
            : new ReserveOutcome.IdTaken();

    /// <summary>
    /// A reserve failed to take a copy (sold out, sale ended, no such edition), and the failure may be the result of this very
    /// id: a retry that overlapped the original waited for it, and then found the last copy gone. The lookup is a new statement,
    /// and under Read Committed each statement starts with a new snapshot of what has committed, so it sees the original's
    /// reservation. Found: <see cref="ForKnownId"/>. Not found: <paramref name="failure"/>.
    /// </summary>
    public static async Task<ReserveOutcome> ExistingOrAsync(
        InventoryDbContext db, Guid reservationId, Guid editionId, Guid buyerId, ReserveOutcome failure, CancellationToken ct) =>
        await FindByIdAsync(db, reservationId, editionId, buyerId, ct) ?? failure;

    /// <summary>
    /// The buyer's reservations of the edition that the one-per-buyer index covers, so at most one row. The statuses are the
    /// index's filter, <c>status IN ('Pending', 'Held', 'Confirmed')</c> (<see cref="InventoryDbContext"/>), written into the
    /// query so that EF sends that very list as literals and keeps the SQL cached: PostgreSQL uses a partial index only when the
    /// query's condition implies the index's at planning time. A collection in a variable would go out as a parameter, and
    /// <c>EF.Constant</c> makes EF build the SQL again on every call (ADR 0013, amendment of 2026-12-26). WhyNoCopyPlanTests
    /// compares the list with the model's filter. No deadline is read: an overdue Pending or Held reservation the sweep has not
    /// reached is still in the index, and still refuses a second one.
    /// </summary>
    public static IQueryable<Reservation> Holdings(InventoryDbContext db, Guid editionId, Guid buyerId) =>
        db.Reservations.AsNoTracking().Where(r => r.EditionId == editionId && r.BuyerId == buyerId
            && new[] { ReservationStatus.Pending, ReservationStatus.Held, ReservationStatus.Confirmed }.Contains(r.Status));

    /// <summary>
    /// A reserve found no copy left. The reservation under this id answers first, as in <see cref="ExistingOrAsync"/>. Then a
    /// reservation the buyer holds (<see cref="Holdings"/>) is <see cref="ReserveOutcome.AlreadyHolding"/>, the answer the
    /// buyer gets while a copy is left; otherwise <see cref="ReserveOutcome.SoldOut"/>. One statement, as the id's lookup alone
    /// was: at most two rows, the id's and the buyer's.
    /// </summary>
    public static async Task<ReserveOutcome> SoldOutOrHoldingAsync(
        InventoryDbContext db, Guid reservationId, Guid editionId, Guid buyerId, CancellationToken ct)
    {
        var found = await db.Reservations.AsNoTracking()
            .Where(r => r.Id == reservationId)
            .Concat(Holdings(db, editionId, buyerId))
            .ToListAsync(ct);
        if (found.Find(r => r.Id == reservationId) is { } existing)
        {
            return ForKnownId(existing, editionId, buyerId);
        }

        return found.Count > 0 ? new ReserveOutcome.AlreadyHolding() : new ReserveOutcome.SoldOut();
    }

    /// <summary>
    /// After a unique violation on <c>reservations</c> and the rollback: the same lookup. A reservation now exists under the id,
    /// so the violation was the id's (the parallel request with this id won, or the id is taken). No reservation under the id
    /// means the violation was the (edition, buyer) index: the buyer already holds a copy.
    /// </summary>
    public static async Task<ReserveOutcome> ResolveConflictAsync(
        InventoryDbContext db, Guid reservationId, Guid editionId, Guid buyerId, CancellationToken ct)
    {
        db.ChangeTracker.Clear();
        return await FindByIdAsync(db, reservationId, editionId, buyerId, ct) ?? new ReserveOutcome.AlreadyHolding();
    }
}
