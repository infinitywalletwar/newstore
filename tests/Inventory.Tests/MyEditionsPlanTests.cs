using System.Text;

using Microsoft.EntityFrameworkCore;

namespace NewStore.Inventory.Tests;

/// <summary>
/// The plan PostgreSQL chooses for <see cref="EditionQueries.OfCreator"/> on a store with many creators. A table of a few rows
/// is always read whole, so the test fills one first and runs <c>ANALYZE</c>, which gives the planner its statistics.
/// </summary>
public sealed class MyEditionsPlanTests(PostgresServer postgres)
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    /// <summary>Creator <c>n</c> of the seeded store: 0 to 1,999.</summary>
    private static Guid Creator(int n) => Guid.Parse($"00000000-0000-0000-0000-{n:x12}");

    [Fact]
    public async Task My_editions_reads_one_creators_rows_through_indexes()
    {
        var connectionString = await postgres.CreateDatabaseAsync("inventory_plan", Ct);
        await using var db = new InventoryDbContext(new DbContextOptionsBuilder<InventoryDbContext>()
            .UseNpgsql(connectionString)
            .UseSnakeCaseNamingConvention()
            .Options);
        await db.Database.MigrateAsync(Ct);

        // 2,000 creators with 10 editions each. Every edition has 8 sold copies and 1 expired reservation, 200 editions have a
        // Pending one, and creator 7's newest edition has 10,000 more sold copies, as many as one edition can have (E-1).
        await db.Database.ExecuteSqlRawAsync("""
            INSERT INTO editions (id, video_id, creator_id, format, price, copies_total, copies_left, copies_assigned, created_at, locked_at)
            SELECT gen_random_uuid(), gen_random_uuid(), ('00000000-0000-0000-0000-' || lpad(to_hex(i % 2000), 12, '0'))::uuid,
                   'Digital', 5, 100, 91, 8, now() - i * interval '1 minute', now() - i * interval '1 minute'
            FROM generate_series(1, 20000) AS i;

            INSERT INTO reservations (id, edition_id, buyer_id, status, reserved_at, expires_at)
            SELECT gen_random_uuid(), e.id, gen_random_uuid(), CASE WHEN n <= 8 THEN 'Confirmed' ELSE 'Expired' END, now(), now()
            FROM editions e CROSS JOIN generate_series(1, 9) AS n;

            INSERT INTO reservations (id, edition_id, buyer_id, status, reserved_at, expires_at)
            SELECT gen_random_uuid(), id, gen_random_uuid(), 'Pending', now(), now() + interval '10 minutes'
            FROM (SELECT id FROM editions ORDER BY id LIMIT 200) AS picked;

            INSERT INTO reservations (id, edition_id, buyer_id, status, reserved_at, expires_at)
            SELECT gen_random_uuid(), e.id, gen_random_uuid(), 'Confirmed', now(), now()
            FROM (SELECT id FROM editions WHERE creator_id = '00000000-0000-0000-0000-000000000007' ORDER BY created_at DESC LIMIT 1) AS e
            CROSS JOIN generate_series(1, 10000);

            ANALYZE editions;
            ANALYZE reservations;
            """, Ct);

        // The very statement the endpoint sends, with its parameters, run under EXPLAIN ANALYZE.
        await using var command = EditionQueries.OfCreator(db, Creator(7), videoId: null).CreateDbCommand();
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
        Assert.Contains("ix_editions_creator_id", plan.ToString(), StringComparison.Ordinal);
        Assert.DoesNotContain("Seq Scan", plan.ToString(), StringComparison.Ordinal);
    }
}
