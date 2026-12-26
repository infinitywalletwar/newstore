namespace NewStore.Inventory;

/// <summary>
/// <c>Pending</c>: just reserved, ten minutes to start paying. <c>Held</c>: the buyer is paying, so the copy is kept for
/// <see cref="InventoryOptions.HoldTtl"/>. <c>Confirmed</c> and <c>Released</c> are final. <c>Expired</c> is final for a
/// reservation that was never held; one that was held becomes <c>Confirmed</c> when its confirm arrives late and a copy is
/// still on the shelf (ADR 0013, "Amendment, 2026-12").
/// </summary>
public enum ReservationStatus { Pending, Held, Confirmed, Expired, Released }

/// <summary>A buyer's hold on one copy of an edition, until <see cref="ExpiresAt"/>.</summary>
public sealed class Reservation
{
    /// <summary>Chosen by the caller (Orders), so a reserve whose answer was lost can be sent again (ADR 0013).</summary>
    public Guid Id { get; init; }
    public Guid EditionId { get; init; }
    public Guid BuyerId { get; init; }
    public ReservationStatus Status { get; set; }
    public DateTimeOffset ReservedAt { get; init; }

    /// <summary>
    /// When the hold began, or null while the reservation was never held. Set means the buyer started paying in time, so a
    /// payment may still be on its way after <see cref="ExpiresAt"/>, and its confirm may take a copy back.
    /// </summary>
    public DateTimeOffset? HeldAt { get; set; }

    /// <summary>
    /// <see cref="ReservedAt"/> + <see cref="InventoryOptions.ReservationTtl"/> while Pending; <see cref="HeldAt"/> +
    /// <see cref="InventoryOptions.HoldTtl"/> once Held. It moves once, at the hold, and never again. Until then the copy is
    /// the buyer's for sure; after it, the sweep returns the copy to the shelf, and a held reservation's late confirm gets one
    /// only if one is still there.
    /// </summary>
    public DateTimeOffset ExpiresAt { get; set; }
}
