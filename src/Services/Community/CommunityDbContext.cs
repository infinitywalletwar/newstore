using Microsoft.EntityFrameworkCore;

using NewStore.Messaging;

namespace NewStore.Community;

/// <summary>Community's own database. So far it holds the outbox and the inbox; each feature adds its tables.</summary>
public class CommunityDbContext(DbContextOptions<CommunityDbContext> options) : DbContext(options)
{
    protected override void OnModelCreating(ModelBuilder modelBuilder)
    {
        modelBuilder.AddOutbox();
        modelBuilder.AddInbox();
    }
}
