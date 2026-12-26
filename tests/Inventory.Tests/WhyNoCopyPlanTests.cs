using System.Text;

using Microsoft.EntityFrameworkCore;

namespace NewStore.Inventory.Tests;

/// <summary>
/// The plan PostgreSQL chooses for <see cref="ConditionalUpdateStrategy.WhyNoCopyQuery"/>, the read every losing reserve sends
/// after its statement took no copy (990 of them in the last-copy load test). A table of a few rows is always read whole, so the
/// test fills one first and runs <c>ANALYZE</c>, as <see cref="MyEditionsPlanTests"/> does.
/// </summary>
public sealed class WhyNoCopyPlanTests(PostgresServer postgres)
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public async Task The_holder_check_uses_the_buyers_index()
    {
        var connectionString = await postgres.CreateDatabaseAsync("inventory_no_copy_plan", Ct);
        await using var db = new InventoryDbContext(new DbContextOptionsBuilder<InventoryDbContext>()
            .UseNpgsql(connectionString)
            .UseSnakeCaseNamingConvention()
            .Options);
        await db.Database.MigrateAsync(Ct);

        // 2,000 sold-out editions of 10 copies. Each has 8 Confirmed reservations, 1 Held, 1 Pending and 5 Expired: 30,000 rows.
        await db.Database.ExecuteSqlRawAsync("""
            INSERT INTO editions (id, video_id, creator_id, format, price, copies_total, copies_left, copies_assigned, created_at, locked_at)
            SELECT gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), 'Digital', 5, 10, 0, 8, now(), now()
            FROM generate_series(1, 2000);

            INSERT INTO reservations (id, edition_id, buyer_id, status, reserved_at, expires_at)
            SELECT gen_random_uuid(), e.id, gen_random_uuid(),
                   CASE WHEN n <= 8 THEN 'Confirmed' WHEN n = 9 THEN 'Held' WHEN n = 10 THEN 'Pending' ELSE 'Expired' END,
                   now(), now() + interval '10 minutes'
            FROM editions e CROSS JOIN generate_series(1, 15) AS n;

            ANALYZE editions;
            ANALYZE reservations;
            """, Ct);

        // A holder's retry: a new reservation id, from a buyer with a Pending reservation of a sold-out edition.
        var holder = await db.Reservations.AsNoTracking()
            .Where(r => r.Status == ReservationStatus.Pending)
            .Select(r => new { r.EditionId, r.BuyerId })
            .FirstAsync(Ct);

        // The statement WhyNoCopyAsync sends, with its parameters, run under EXPLAIN ANALYZE. Take(1) stands for the LIMIT 1 that
        // FirstOrDefaultAsync adds there; EF sends it as a parameter here and as a literal there, on the edition's primary key.
        await using var command = ConditionalUpdateStrategy
            .WhyNoCopyQuery(db, Guid.NewGuid(), holder.EditionId, holder.BuyerId)
            .Take(1)
            .CreateDbCommand();
        command.CommandText = "EXPLAIN (ANALYZE, BUFFERS, COSTS OFF) " + command.CommandText;
        await db.Database.OpenConnectionAsync(Ct);
        var plan = new StringBuilder();
        await using (var reader = await command.ExecuteReaderAsync(Ct))
        {
            while (await reader.ReadAsync(Ct))
            {
                plan.AppendLine(reader.GetString(0));
            }
        }

        TestContext.Current.TestOutputHelper?.WriteLine(command.CommandText);
        TestContext.Current.TestOutputHelper?.WriteLine(plan.ToString());

        // The index's own condition, taken from the model: the case PostgreSQL's documentation promises a partial index is usable
        // in, and the same set of statuses, so the holder check and the index cannot drift apart.
        Assert.Contains(OneHoldingPerBuyerFilter(db), command.CommandText, StringComparison.Ordinal);
        Assert.Contains("ix_reservations_edition_id_buyer_id", plan.ToString(), StringComparison.Ordinal);
        Assert.DoesNotContain("Seq Scan on reservations", plan.ToString(), StringComparison.Ordinal);
    }

    /// <summary>The filter of the unique index on (edition, buyer), as the model has it (InventoryDbContext).</summary>
    internal static string OneHoldingPerBuyerFilter(InventoryDbContext db) =>
        db.Model.FindEntityType(typeof(Reservation))!.GetIndexes()
            .Single(i => i.IsUnique && i.Properties.Select(p => p.Name).SequenceEqual([nameof(Reservation.EditionId), nameof(Reservation.BuyerId)]))
            .GetFilter()!;
}
