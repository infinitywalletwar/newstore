using Microsoft.EntityFrameworkCore;

using NewStore.Catalog.Channels;
using NewStore.Catalog.Editions;
using NewStore.Catalog.Stats;
using NewStore.Catalog.Videos;
using NewStore.Messaging;

namespace NewStore.Catalog;

public class CatalogDbContext(DbContextOptions<CatalogDbContext> options) : DbContext(options)
{
    /// <summary>One channel per creator. The create endpoint tells this unique index's violation from the slug's by this name.</summary>
    public const string ChannelCreatorIndex = "ix_channels_creator_id";

    /// <summary>
    /// The search column's expression: before tags it was the same without the last term, so a video with no tags keeps
    /// the words, positions and rank it had.
    /// </summary>
    private const string SearchVectorSql =
        "to_tsvector('simple', title || ' ' || description || ' ' || tags_search_text(tags))";

    public DbSet<Channel> Channels => Set<Channel>();

    public DbSet<Video> Videos => Set<Video>();

    public DbSet<EditionCopy> Editions => Set<EditionCopy>();

    public DbSet<VideoStatsCopy> VideoStats => Set<VideoStatsCopy>();

    public DbSet<ChannelStatsCopy> ChannelStats => Set<ChannelStatsCopy>();

    protected override void OnModelCreating(ModelBuilder modelBuilder)
    {
        modelBuilder.AddOutbox();
        modelBuilder.AddInbox();

        modelBuilder.Entity<Channel>(channel =>
        {
            channel.Property(c => c.Name).HasMaxLength(Channel.NameMaxLength);
            channel.HasIndex(c => c.Slug).IsUnique();
            channel.HasIndex(c => c.CreatorId).IsUnique().HasDatabaseName(ChannelCreatorIndex);
            // Slugs are lower-case [a-z0-9-]; the database refuses anything else.
            channel.ToTable(t => t.HasCheckConstraint("ck_channels_slug_format", "slug ~ '^[a-z0-9-]+$'"));
            // Each default fills the rows that exist when the migration adds its column (ADR 0042). ValueGeneratedNever: EF always
            // sends the entity's own value, which starts at the same default, instead of leaving out a value it takes for "not set".
            channel.Property(c => c.Version).HasDefaultValue(1L).ValueGeneratedNever();
            channel.Property(c => c.SnapshotVersion).HasDefaultValue(0L).ValueGeneratedNever();
        });

        modelBuilder.Entity<Video>(video =>
        {
            video.Property(v => v.Title).HasMaxLength(Video.TitleMaxLength);
            video.Property(v => v.Status).HasConversion<string>();
            // The defaults work as the channel's do above.
            video.Property(v => v.Visibility).HasConversion<string>().HasDefaultValue(VideoVisibility.Public).ValueGeneratedNever();
            video.Property(v => v.CommentsEnabled).HasDefaultValue(true).ValueGeneratedNever();
            video.Property(v => v.Version).HasDefaultValue(1L).ValueGeneratedNever();
            video.Property(v => v.SnapshotVersion).HasDefaultValue(0L).ValueGeneratedNever();
            video.Property(v => v.Category).HasDefaultValue(VideoCategories.Other).ValueGeneratedNever();
            video.Property(v => v.Tags).HasDefaultValueSql("'{}'").ValueGeneratedNever();
            // The API checks the category; the database keeps the list too, so a seed file or a later write path cannot add a
            // value that no filter or chip knows.
            video.ToTable(t => t.HasCheckConstraint(
                "ck_videos_category", $"category IN ({string.Join(", ", VideoCategories.All.Select(c => $"'{c}'"))})"));
            video.HasOne<Channel>().WithMany().HasForeignKey(v => v.ChannelId).OnDelete(DeleteBehavior.Cascade);
            // Channel pages and the newest-first browse both order by published_at.
            video.HasIndex(v => new { v.ChannelId, v.PublishedAt });
            video.HasIndex(v => v.PublishedAt);
            // A generated column keeps the tsvector in step with the text and the tags without app code; the GIN index serves
            // @@ matches. A generated column takes only immutable functions, and array_to_string is stable, so the tags go
            // through tags_search_text, which the migration CategoriesAndTags creates.
            video.Property(v => v.SearchVector).HasComputedColumnSql(SearchVectorSql, stored: true);
            video.HasIndex(v => v.SearchVector).HasMethod("GIN");
        });

        modelBuilder.Entity<EditionCopy>(edition =>
        {
            edition.ToTable("editions");
            edition.Property(e => e.Id).ValueGeneratedNever();
            edition.HasIndex(e => e.VideoId);
        });

        // Community's counters (ADR 0040). Each key is the other row's id, not generated here, and there is no foreign key.
        modelBuilder.Entity<VideoStatsCopy>(stats =>
        {
            stats.ToTable("video_stats");
            stats.HasKey(s => s.VideoId);
            stats.Property(s => s.VideoId).ValueGeneratedNever();
            // The naming convention would write views_last7days.
            stats.Property(s => s.ViewsLast7Days).HasColumnName("views_last_7_days");
            // sort=popular's order, so a page reads its rows in order and stops, instead of sorting every row (PopularSortTests).
            stats.HasIndex(s => new { s.ViewsLast7Days, s.VideoId }).IsDescending().HasDatabaseName("ix_video_stats_popular");
            // sort=rating's order is on the average, an expression, which this model cannot describe: the migration RatingSort
            // creates ix_video_stats_rating (RatingSortTests).
        });

        modelBuilder.Entity<ChannelStatsCopy>(stats =>
        {
            stats.ToTable("channel_stats");
            stats.HasKey(s => s.ChannelId);
            stats.Property(s => s.ChannelId).ValueGeneratedNever();
        });
    }
}
