using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.DependencyInjection;

using NewStore.Catalog.Channels;
using NewStore.Catalog.Stats;
using NewStore.Catalog.Videos;

namespace NewStore.Catalog.Tests;

/// <summary>
/// Channels, videos and stats written straight to a test app's database, with the values the test chooses: the time a video
/// was published, its category, its views in the last 7 days. Through the API those come from Media's event and Community's
/// snapshots.
/// </summary>
internal static class CatalogRows
{
    public static async Task<Guid> ChannelAsync(WebApplicationFactory<Program> app)
    {
        var id = Guid.CreateVersion7();
        await SaveAsync(app, db => db.Channels.Add(new Channel
        {
            Id = id,
            CreatorId = Guid.NewGuid(),
            Name = "Channel",
            Slug = $"c-{id:N}",
            Description = "",
            CreatedAt = DateTimeOffset.UtcNow,
        }));
        return id;
    }

    public static Task<Guid> PublishedAsync(
        WebApplicationFactory<Program> app, Guid channelId, string title, string category = VideoCategories.Other,
        DateTimeOffset? publishedAt = null) =>
        VideoAsync(app, channelId, title, category, publishedAt ?? DateTimeOffset.UtcNow);

    public static Task<Guid> DraftAsync(
        WebApplicationFactory<Program> app, Guid channelId, string title, string category = VideoCategories.Other) =>
        VideoAsync(app, channelId, title, category, publishedAt: null);

    /// <summary>A video's stats as Community last published them.</summary>
    public static Task StatsAsync(WebApplicationFactory<Program> app, Guid videoId, long viewsLast7Days, long views = 0) =>
        SaveAsync(app, db => db.VideoStats.Add(new VideoStatsCopy
        {
            VideoId = videoId,
            Views = views,
            ViewsLast7Days = viewsLast7Days,
            Version = 1,
            UpdatedAt = DateTimeOffset.UtcNow,
        }));

    private static async Task<Guid> VideoAsync(
        WebApplicationFactory<Program> app, Guid channelId, string title, string category, DateTimeOffset? publishedAt)
    {
        var id = Guid.CreateVersion7();
        await SaveAsync(app, db => db.Videos.Add(new Video
        {
            Id = id,
            ChannelId = channelId,
            Title = title,
            Description = "",
            Status = publishedAt is null ? VideoStatus.Draft : VideoStatus.Published,
            CreatedAt = DateTimeOffset.UtcNow,
            PublishedAt = publishedAt,
            Category = category,
        }));
        return id;
    }

    private static async Task SaveAsync(WebApplicationFactory<Program> app, Action<CatalogDbContext> add)
    {
        await using var scope = app.Services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<CatalogDbContext>();
        add(db);
        await db.SaveChangesAsync(TestContext.Current.CancellationToken);
    }
}
