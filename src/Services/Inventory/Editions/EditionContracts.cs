using System.ComponentModel;

namespace NewStore.Inventory;

/// <summary>There is no creator here: <see cref="Edition.CreatorId"/> is the token's subject.</summary>
public sealed record CreateEditionRequest(Guid VideoId, string? Format, decimal Price, int Copies);

public sealed record UpdateEditionRequest(decimal? Price, int? Copies);

public sealed record EditionResponse(
    Guid Id, Guid VideoId, Guid CreatorId, string Format, decimal Price, int CopiesTotal, int CopiesLeft, int CopiesSold,
    DateTimeOffset? LockedAt, DateTimeOffset? EndedAt)
{
    public static EditionResponse From(Edition e) =>
        new(e.Id, e.VideoId, e.CreatorId, e.Format.ToString(), e.Price, e.CopiesTotal, e.CopiesLeft, e.CopiesAssigned, e.LockedAt, e.EndedAt);
}

public sealed record CopyResponse(int Number, Guid OwnerId, DateTimeOffset AssignedAt);

/// <summary>One edition in <c>GET /me/editions</c>, with the figures only its creator sees.</summary>
public sealed record MyEditionResponse(
    Guid Id,
    Guid VideoId,
    string Format,
    decimal Price,
    int CopiesTotal,
    [property: Description(
        "Copies nobody holds: a buyer can reserve one now. 0 once the sale has ended, because ending it withdraws the unsold copies.")]
    int CopiesLeft,
    [property: Description(
        "Copies reserved and not paid for yet (reservations Pending or Held). Each becomes sold when it is confirmed, or is given "
        + "back when its reservation expires or is released; after the sale has ended a copy given back is withdrawn.")]
    int CopiesHeld,
    [property: Description(
        "Copies sold: reservations confirmed after the buyer's payment succeeded, each with its own copy number. A reservation "
        + "is not a sale, and a sold copy is never given back.")]
    int CopiesSold,
    [property: Description(
        "copiesSold × price, worked out by Inventory. The price is fixed from the first reservation and a completed order is "
        + "never refunded, so it matches the sum of the edition's completed orders once Orders has recorded each sale; what "
        + "was paid is Orders' data, not Inventory's.")]
    decimal Revenue,
    [property: Description(
        "OnSale; SoldOut when no copy is left (a held copy can still come back); SaleEnded once the creator ended the sale.")]
    string State,
    [property: Description(
        "True while PATCH /editions/{id} can change the price and the copies: no copy was ever reserved and the sale has not ended (E-2).")]
    bool CanChange,
    DateTimeOffset CreatedAt,
    [property: Description("When the first copy was reserved. From then on the price and the copies are fixed.")]
    DateTimeOffset? LockedAt,
    [property: Description("When the creator ended the sale.")]
    DateTimeOffset? EndedAt)
{
    public static MyEditionResponse From(Edition e, int copiesHeld) => new(
        e.Id, e.VideoId, e.Format.ToString(), e.Price, e.CopiesTotal, e.CopiesLeft, copiesHeld, e.CopiesAssigned,
        Revenue: e.CopiesAssigned * e.Price,
        State: e.EndedAt is not null ? "SaleEnded" : e.CopiesLeft == 0 ? "SoldOut" : "OnSale",
        // The same condition as the WHERE of the PATCH's UPDATE in EditionEndpoints.UpdateAsync.
        CanChange: e.LockedAt is null && e.EndedAt is null,
        e.CreatedAt, e.LockedAt, e.EndedAt);
}

public sealed record MyEditionsTotals(
    [property: Description("The sum of copiesSold over the editions in this answer.")] int CopiesSold,
    [property: Description("The sum of revenue over the editions in this answer.")] decimal Revenue);

public sealed record MyEditionsResponse(IReadOnlyList<MyEditionResponse> Editions, MyEditionsTotals Totals);
