using Microsoft.EntityFrameworkCore;

using NewStore.Community.Videos;
using NewStore.Messaging;

namespace NewStore.Community;

/// <summary>Community's own database: the outbox, the inbox and the copy of Catalog's videos and channels so far; each feature adds its tables.</summary>
public class CommunityDbContext(DbContextOptions<CommunityDbContext> options) : DbContext(options)
{
    public DbSet<Video> Videos => Set<Video>();

    public DbSet<Channel> Channels => Set<Channel>();

    protected override void OnModelCreating(ModelBuilder modelBuilder)
    {
        modelBuilder.AddOutbox();
        modelBuilder.AddInbox();

        modelBuilder.Entity<Video>(video =>
        {
            video.Property(v => v.VideoId).ValueGeneratedNever();
            // The subscriptions feed: a channel's videos, newest first, by keyset on (published_at, video_id).
            video.HasIndex(v => new { v.ChannelId, v.PublishedAt, v.VideoId });
        });

        modelBuilder.Entity<Channel>(channel => channel.Property(c => c.ChannelId).ValueGeneratedNever());
    }
}
