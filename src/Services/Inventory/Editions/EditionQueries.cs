using Microsoft.EntityFrameworkCore;

namespace NewStore.Inventory;

/// <summary>An edition and how many of its reservations hold a copy now (Pending or Held).</summary>
public sealed record CreatorEditionRow(Edition Edition, int CopiesHeld);

public static class EditionQueries
{
    /// <summary>
    /// The editions <paramref name="creatorId"/> created, only those of <paramref name="videoId"/> when given, newest first. One
    /// statement: the held count is a subquery per edition. Public so a test can read the statement's plan.
    /// </summary>
    public static IQueryable<CreatorEditionRow> OfCreator(InventoryDbContext db, Guid creatorId, Guid? videoId)
    {
        var editions = db.Editions.AsNoTracking().Where(e => e.CreatorId == creatorId);
        if (videoId is { } video)
        {
            editions = editions.Where(e => e.VideoId == video);
        }

        // Id breaks a tie: two editions created in the same microsecond still come back in the same order every time.
        return editions
            .OrderByDescending(e => e.CreatedAt)
            .ThenByDescending(e => e.Id)
            .Select(e => new CreatorEditionRow(
                e,
                db.Reservations.Count(r =>
                    r.EditionId == e.Id && (r.Status == ReservationStatus.Pending || r.Status == ReservationStatus.Held))));
    }
}
