using Microsoft.EntityFrameworkCore;

using NewStore.Messaging;
using NewStore.Orders.Orders;

namespace NewStore.Orders;

public class OrdersDbContext(DbContextOptions<OrdersDbContext> options, OrdersMetrics? metrics = null) : DbContext(options)
{
    public DbSet<Order> Orders => Set<Order>();

    /// <summary>
    /// Counts every order that a successful save created or moved to another status, whoever saved it: the endpoints and the saga's
    /// handlers (the inbox transaction saves after a handler returns). The moves are read before the save, because the save resets
    /// the change tracker, and counted only after it succeeded: a save that lost the <c>xmin</c> check and is tried again counts once.
    /// A handler's save is followed by the inbox transaction's commit; if that commit fails, the count has been made and the message
    /// is handled again, so a rare failure over-counts rather than missing a move.
    /// Only the async overload is overridden, because the service never calls the sync one; the other async overload calls this one.
    /// </summary>
    public override async Task<int> SaveChangesAsync(bool acceptAllChangesOnSuccess, CancellationToken cancellationToken = default)
    {
        var moves = metrics is null ? [] : StatusChanges();
        var saved = await base.SaveChangesAsync(acceptAllChangesOnSuccess, cancellationToken);
        foreach (var status in moves)
        {
            metrics!.RecordTransition(status);
        }

        return saved;
    }

    private List<OrderStatus> StatusChanges()
    {
        ChangeTracker.DetectChanges();
        return
        [
            .. ChangeTracker.Entries<Order>()
                .Where(e => e.State == EntityState.Added
                    || (e.State == EntityState.Modified && e.Property(o => o.Status).IsModified
                        && e.Property(o => o.Status).OriginalValue != e.Entity.Status))
                .Select(e => e.Entity.Status),
        ];
    }

    protected override void OnModelCreating(ModelBuilder modelBuilder)
    {
        modelBuilder.Entity<Order>(order =>
        {
            order.Property(o => o.Id).ValueGeneratedNever();
            order.Property(o => o.Format).HasMaxLength(32);
            order.Property(o => o.Price).HasColumnType("numeric(10,2)");
            order.Property(o => o.Status).HasConversion<string>().HasMaxLength(16);
            order.Property(o => o.CheckoutUrl).HasMaxLength(2048);
            order.Property(o => o.DeliveryAddress).HasMaxLength(200);

            // xmin is a PostgreSQL system column: the migration lists it only so EF knows the property is mapped, and it creates nothing. EF puts it in the WHERE of every UPDATE.
            // A pay request and a payment event that change the same order meet here: the later save fails and reloads.
            order.Property(o => o.Version).IsRowVersion();

            // The open-order lookup of "buy".
            order.HasIndex(o => new { o.BuyerId, o.EditionId });

            // One reservation belongs to one order. Two Buys that adopt the same reservation both pass the open-order lookup, so
            // the database decides: the second insert fails, and that Buy answers with the first one's order (ADR 0017).
            order.HasIndex(o => o.ReservationId).IsUnique();

            // "My copies".
            order.HasIndex(o => new { o.BuyerId, o.Status });
        });

        // Orders publishes RefundRequested and ShipmentRequested, and consumes PaymentSucceeded, PaymentFailed and PaymentRefunded.
        modelBuilder.AddOutbox();
        modelBuilder.AddInbox();
    }
}
