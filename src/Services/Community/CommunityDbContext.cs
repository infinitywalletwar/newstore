using Microsoft.EntityFrameworkCore;

using NewStore.Community.Comments;
using NewStore.Community.Profiles;
using NewStore.Community.Reactions;
using NewStore.Community.Stats;
using NewStore.Community.Subscriptions;
using NewStore.Community.Videos;
using NewStore.Community.Views;
using NewStore.Messaging;

namespace NewStore.Community;

/// <summary>
/// Community's own database: the outbox, the inbox, the copy of Catalog's videos and channels, the reactions, the subscriptions,
/// their counters, the applied view flushes, the stats pass's day so far, the users' profiles and the comments; each feature adds
/// its tables.
/// </summary>
public class CommunityDbContext(DbContextOptions<CommunityDbContext> options) : DbContext(options)
{
    public DbSet<Video> Videos => Set<Video>();

    public DbSet<Channel> Channels => Set<Channel>();

    public DbSet<Reaction> Reactions => Set<Reaction>();

    public DbSet<VideoStatsRow> VideoStats => Set<VideoStatsRow>();

    public DbSet<VideoDailyStats> VideoDailyStats => Set<VideoDailyStats>();

    public DbSet<Subscription> Subscriptions => Set<Subscription>();

    public DbSet<ChannelStatsRow> ChannelStats => Set<ChannelStatsRow>();

    public DbSet<ChannelDailyStats> ChannelDailyStats => Set<ChannelDailyStats>();

    public DbSet<ViewFlushRow> ViewFlushes => Set<ViewFlushRow>();

    public DbSet<StatsWindow> StatsWindows => Set<StatsWindow>();

    public DbSet<Profile> Profiles => Set<Profile>();

    public DbSet<Comment> Comments => Set<Comment>();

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

        modelBuilder.Entity<Channel>(channel =>
        {
            channel.Property(c => c.ChannelId).ValueGeneratedNever();
            // Whose name shows (AuthorResolver) and GET /me/profile find a user's channel by its owner.
            channel.HasIndex(c => c.OwnerId);
        });

        modelBuilder.Entity<Reaction>(reaction =>
        {
            reaction.HasKey(r => new { r.UserId, r.VideoId });
            reaction.ToTable(t => t.HasCheckConstraint("ck_reactions_value", $"value IN ({Reaction.Like}, {Reaction.Dislike})"));
        });

        // Every counter defaults to 0, so a statement that inserts a row names only the counters it moves.
        modelBuilder.Entity<VideoStatsRow>(stats =>
        {
            stats.HasKey(s => s.VideoId);
            stats.Property(s => s.VideoId).ValueGeneratedNever();
            stats.Property(s => s.Views).HasDefaultValue(0L);
            stats.Property(s => s.Likes).HasDefaultValue(0L);
            stats.Property(s => s.Dislikes).HasDefaultValue(0L);
            stats.Property(s => s.Comments).HasDefaultValue(0L);
            stats.Property(s => s.RatingCount).HasDefaultValue(0L);
            stats.Property(s => s.RatingSum).HasDefaultValue(0L);
            stats.Property(s => s.PublishedVersion).HasDefaultValue(0L);
        });

        modelBuilder.Entity<VideoDailyStats>(daily =>
        {
            daily.HasKey(d => new { d.VideoId, d.Day });
            daily.Property(d => d.Views).HasDefaultValue(0L);
            daily.Property(d => d.Likes).HasDefaultValue(0L);
            daily.Property(d => d.Dislikes).HasDefaultValue(0L);
            daily.Property(d => d.Comments).HasDefaultValue(0L);
            daily.Property(d => d.CopiesSold).HasDefaultValue(0L);
        });

        modelBuilder.Entity<Subscription>(subscription =>
        {
            // The key starts with user_id, so it serves a user's subscriptions; the index serves a channel's subscribers.
            subscription.HasKey(s => new { s.UserId, s.ChannelId });
            subscription.HasIndex(s => s.ChannelId);
        });

        modelBuilder.Entity<ChannelStatsRow>(stats =>
        {
            stats.HasKey(s => s.ChannelId);
            stats.Property(s => s.ChannelId).ValueGeneratedNever();
            stats.Property(s => s.Subscribers).HasDefaultValue(0L);
            stats.Property(s => s.PublishedVersion).HasDefaultValue(0L);
        });

        modelBuilder.Entity<ChannelDailyStats>(daily =>
        {
            daily.HasKey(d => new { d.ChannelId, d.Day });
            daily.Property(d => d.SubscribersGained).HasDefaultValue(0L);
            daily.Property(d => d.SubscribersLost).HasDefaultValue(0L);
        });

        modelBuilder.Entity<ViewFlushRow>(flush =>
        {
            // The id comes from the buffer the batch was made from, so the database makes none.
            flush.Property(f => f.Id).ValueGeneratedNever();
            // The flush's cleanup deletes by age (ViewFlush.FlushIdRetention): a range of this index, the rows that passed the
            // limit since the last applied batch.
            flush.HasIndex(f => f.FlushedAt);
        });

        // One row, written by the stats pass under its advisory lock.
        modelBuilder.Entity<StatsWindow>(window => window.Property(w => w.Id).ValueGeneratedNever());

        // One row per user, keyed by the token's sub, so the database makes no id.
        modelBuilder.Entity<Profile>(profile =>
        {
            profile.HasKey(p => p.UserId);
            profile.Property(p => p.UserId).ValueGeneratedNever();
        });

        modelBuilder.Entity<Comment>(comment =>
        {
            // The writer makes the id from the request's time (a version 7 uuid), so the database makes none.
            comment.Property(c => c.Id).ValueGeneratedNever();
            comment.Property(c => c.Likes).HasDefaultValue(0L);
            comment.Property(c => c.Replies).HasDefaultValue(0L);
            comment.Property(c => c.Pinned).HasDefaultValue(false);
            // The two lists by keyset (CommentQueries), each by (created_at, id): a video's top comments, walked backwards, and a top
            // comment's replies. Partial: each holds only the rows its list may show, about half the size of a plain one, and a page
            // reads no row it then drops. CommentListTests.The_list_query_uses_an_index reads the plans.
            comment.HasIndex(c => new { c.VideoId, c.CreatedAt, c.Id }).HasFilter("parent_id IS NULL AND deleted_at IS NULL");
            comment.HasIndex(c => new { c.ParentId, c.CreatedAt, c.Id }).HasFilter("parent_id IS NOT NULL AND deleted_at IS NULL");
        });
    }
}
