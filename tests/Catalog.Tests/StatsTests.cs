using System.Collections.Concurrent;
using System.Net.Http.Json;
using System.Text.Json;

using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Caching.Hybrid;
using Microsoft.Extensions.DependencyInjection;

using NewStore.Catalog.Channels;
using NewStore.Catalog.Stats;
using NewStore.Catalog.Videos;
using NewStore.Contracts.Community;
using NewStore.Messaging;

namespace NewStore.Catalog.Tests;

/// <summary>
/// Community's counts in Catalog (ADR 0040): the two handlers, the counts on cards and pages, <c>sort=popular</c> and
/// <c>sort=rating</c>. Each test opens a channel and videos of its own. An event goes through the shared broker only for those:
/// every Catalog app in the assembly reads that broker, and a seeded id is a video in each of their databases.
/// </summary>
public sealed class StatsTests(SeededCatalogAppFactory factory, KafkaServer kafka) : IClassFixture<SeededCatalogAppFactory>
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public async Task Stats_reach_the_card_and_the_video_page()
    {
        var (_, videoId) = await PublishedVideoAsync();
        using var client = factory.CreateClient();
        // The page is in the cache before the event, so the read after it shows the handler dropped it.
        Assert.Equal(0, (await client.GetFromJsonAsync<VideoDetails>($"/videos/{videoId}", Ct))!.Views);

        var stats = Stats(videoId, version: 1, views: 120, likes: 7, last7Days: 30);
        await kafka.PublishAsync(CommunityEvents.Topic, videoId.ToString(), stats, Ct);
        await WaitUntilAsync(async () => await StoredVersionAsync(videoId) == 1);

        var page = (await client.GetFromJsonAsync<VideoDetails>($"/videos/{videoId}", Ct))!;
        var card = Assert.Single((await client.GetFromJsonAsync<PagedResult<VideoSummary>>($"/videos?ids={videoId}", Ct))!.Items);
        Assert.Equal((120L, 7L, (double?)null, 0), (page.Views, page.Likes, page.Rating, page.RatingCount));
        Assert.Equal((120L, 7L, (double?)null, 0), (card.Views, card.Likes, card.Rating, card.RatingCount));
    }

    [Fact]
    public async Task An_older_stats_snapshot_changes_nothing()
    {
        var (_, videoId) = await PublishedVideoAsync();
        using var client = factory.CreateClient();

        await HandleAsync(Stats(videoId, version: 2, views: 50));
        await HandleAsync(Stats(videoId, version: 1, views: 10));
        await HandleAsync(Stats(videoId, version: 2, views: 99));

        Assert.Equal(50, (await client.GetFromJsonAsync<VideoDetails>($"/videos/{videoId}", Ct))!.Views);
        Assert.Equal((50L, 2L), await StoredAsync(videoId));
    }

    [Fact]
    public async Task Stats_for_an_unknown_video_are_stored()
    {
        var (studio, _) = await PublishedVideoAsync();
        var unknown = Guid.NewGuid();

        await HandleAsync(Stats(unknown, version: 1, views: 8));

        Assert.Equal((8L, 1L), await StoredAsync(unknown));

        // There is no foreign key: a video that appears with that id later shows the stats that waited for it.
        await using (var scope = factory.Services.CreateAsyncScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<CatalogDbContext>();
            db.Videos.Add(new Video
            {
                Id = unknown,
                ChannelId = await db.Channels.Where(c => c.Slug == studio.Slug).Select(c => c.Id).SingleAsync(Ct),
                Title = "Arrived after its stats",
                Description = "",
                Status = VideoStatus.Published,
                CreatedAt = DateTimeOffset.UtcNow,
                PublishedAt = DateTimeOffset.UtcNow,
            });
            await db.SaveChangesAsync(Ct);
        }

        using var client = factory.CreateClient();
        Assert.Equal(8, (await client.GetFromJsonAsync<VideoDetails>($"/videos/{unknown}", Ct))!.Views);
    }

    [Fact]
    public async Task Subscribers_for_an_unknown_channel_are_stored()
    {
        var unknown = Guid.NewGuid();

        await HandleAsync(ChannelStatsOf(unknown, version: 1, subscribers: 5));

        // The reverse order of the two topics: a channel's stats before Catalog holds the channel. It shows them once it does.
        var slug = $"late-{Guid.NewGuid():N}"[..20];
        await using (var scope = factory.Services.CreateAsyncScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<CatalogDbContext>();
            db.Channels.Add(new Channel
            {
                Id = unknown,
                CreatorId = Guid.NewGuid(),
                Name = "Late channel",
                Slug = slug,
                Description = "",
                CreatedAt = DateTimeOffset.UtcNow,
            });
            await db.SaveChangesAsync(Ct);
        }

        using var client = factory.CreateClient();
        Assert.Equal(5, (await client.GetFromJsonAsync<ChannelPage>($"/channels/{slug}", Ct))!.Subscribers);
    }

    [Fact]
    public async Task A_video_without_stats_shows_zeros()
    {
        var (studio, videoId) = await PublishedVideoAsync();
        using var client = factory.CreateClient();

        var page = (await client.GetFromJsonAsync<VideoDetails>($"/videos/{videoId}", Ct))!;
        var card = Assert.Single((await client.GetFromJsonAsync<PagedResult<VideoSummary>>($"/videos?ids={videoId}", Ct))!.Items);
        var channel = (await client.GetFromJsonAsync<ChannelPage>($"/channels/{studio.Slug}", Ct))!;

        Assert.Equal((0L, 0L, (double?)null, 0), (page.Views, page.Likes, page.Rating, page.RatingCount));
        Assert.Equal((0L, 0L, (double?)null, 0), (card.Views, card.Likes, card.Rating, card.RatingCount));
        Assert.Equal(0, page.Channel.Subscribers);
        Assert.Equal(0, channel.Subscribers);
    }

    [Fact]
    public async Task Rating_is_null_until_someone_rates()
    {
        var (_, videoId) = await PublishedVideoAsync();
        using var client = factory.CreateClient();

        await HandleAsync(Stats(videoId, version: 1, views: 3));
        var unrated = (await client.GetFromJsonAsync<VideoDetails>($"/videos/{videoId}", Ct))!;
        await HandleAsync(Stats(videoId, version: 2, views: 3, ratingCount: 2, ratingSum: 9));
        var rated = (await client.GetFromJsonAsync<VideoDetails>($"/videos/{videoId}", Ct))!;

        Assert.Equal(((double?)null, 0), (unrated.Rating, unrated.RatingCount));
        Assert.Equal(((double?)4.5, 2), (rated.Rating, rated.RatingCount));
    }

    [Fact]
    public async Task The_video_page_shows_new_stats_without_waiting_for_the_cache()
    {
        var (_, videoId) = await PublishedVideoAsync();
        using var client = factory.CreateClient();
        await HandleAsync(Stats(videoId, version: 1, views: 10));
        Assert.Equal(10, (await client.GetFromJsonAsync<VideoDetails>($"/videos/{videoId}", Ct))!.Views);

        // The page is now in the cache for 60 s; the handler drops it.
        await HandleAsync(Stats(videoId, version: 2, views: 11));

        Assert.Equal(11, (await client.GetFromJsonAsync<VideoDetails>($"/videos/{videoId}", Ct))!.Views);
    }

    [Fact]
    public async Task Subscribers_reach_the_channel_page_and_the_video_pages_channel()
    {
        var (studio, videoId) = await PublishedVideoAsync();
        using var client = factory.CreateClient();
        var channelId = (await client.GetFromJsonAsync<ChannelPage>($"/channels/{studio.Slug}", Ct))!.Id;
        Assert.Equal(0, (await client.GetFromJsonAsync<VideoDetails>($"/videos/{videoId}", Ct))!.Channel.Subscribers);

        // Both pages are in the cache now; the event goes through Kafka, so the handler is the registered one.
        await kafka.PublishAsync(CommunityEvents.Topic, channelId.ToString(), ChannelStatsOf(channelId, version: 1, subscribers: 42), Ct);
        await WaitUntilAsync(async () => await StoredChannelVersionAsync(channelId) == 1);

        Assert.Equal(42, (await client.GetFromJsonAsync<ChannelPage>($"/channels/{studio.Slug}", Ct))!.Subscribers);
        Assert.Equal(42, (await client.GetFromJsonAsync<VideoDetails>($"/videos/{videoId}", Ct))!.Channel.Subscribers);
    }

    [Fact]
    public async Task A_channels_stats_drop_its_published_video_pages_then_its_own()
    {
        var (studio, first) = await PublishedVideoAsync();
        var second = await PublishedVideoAsync(studio, "Second");
        await studio.AddVideoAsync("A draft, whose page is never cached");
        var channelId = await ChannelIdAsync(studio);
        var cache = new RecordingHybridCache();

        await HandleWithAsync<ChannelStatsHandler, ChannelStats>(cache, ChannelStatsOf(channelId, version: 1, subscribers: 3));

        // The videos' drops overlap, so their order is free; the channel's page comes after all of them.
        Assert.Equal($"channel:{studio.Slug}", cache.Dropped[^1]);
        Assert.Equal(new[] { $"video:{first}", $"video:{second}" }.Order(), cache.Dropped[..^1].Order());
    }

    [Fact]
    public async Task A_channels_stats_drop_its_video_pages_at_most_32_at_a_time()
    {
        var (studio, _) = await PublishedVideoAsync();
        var channelId = await ChannelIdAsync(studio);
        await AddPublishedVideosAsync(channelId, 39);
        // Each call is held until 33 are in flight or 100 ms pass: one at a time peaks at 1, more than 32 at once at 33.
        var cache = new RecordingHybridCache(holdUntilInFlight: 33);

        await HandleWithAsync<ChannelStatsHandler, ChannelStats>(cache, ChannelStatsOf(channelId, version: 1, subscribers: 1));

        Assert.Equal(41, cache.Dropped.Length);
        Assert.InRange(cache.PeakInFlight, 2, 32);
    }

    [Fact]
    public async Task A_stale_snapshot_drops_nothing()
    {
        var (studio, videoId) = await PublishedVideoAsync();
        var channelId = await ChannelIdAsync(studio);
        var cache = new RecordingHybridCache();
        await HandleWithAsync<VideoStatsHandler, VideoStats>(cache, Stats(videoId, version: 2, views: 5));
        await HandleWithAsync<ChannelStatsHandler, ChannelStats>(cache, ChannelStatsOf(channelId, version: 2, subscribers: 5));
        var drops = cache.Dropped.Length;

        await HandleWithAsync<VideoStatsHandler, VideoStats>(cache, Stats(videoId, version: 1, views: 4));
        await HandleWithAsync<VideoStatsHandler, VideoStats>(cache, Stats(videoId, version: 2, views: 6));
        await HandleWithAsync<ChannelStatsHandler, ChannelStats>(cache, ChannelStatsOf(channelId, version: 1, subscribers: 4));
        await HandleWithAsync<ChannelStatsHandler, ChannelStats>(cache, ChannelStatsOf(channelId, version: 2, subscribers: 6));

        Assert.Equal(drops, cache.Dropped.Length);
    }

    [Fact]
    public async Task Popular_orders_by_the_last_seven_days_then_id()
    {
        var (studio, first) = await PublishedVideoAsync();
        var second = await PublishedVideoAsync(studio, "Second");
        var third = await PublishedVideoAsync(studio, "Third");
        // The total views do not count: the order is the last seven days', and two videos tie on them.
        await HandleAsync(Stats(first, version: 1, views: 5_000, last7Days: 50));
        await HandleAsync(Stats(second, version: 1, views: 200, last7Days: 100));
        await HandleAsync(Stats(third, version: 1, views: 60, last7Days: 50));
        using var client = factory.CreateClient();

        var page = (await client.GetFromJsonAsync<PagedResult<VideoSummary>>("/videos?sort=popular&pageSize=100", Ct))!;

        // PostgreSQL orders uuids byte by byte, as the ordinal order of their text: the higher id of the tie comes first.
        var tie = new[] { first, third }.OrderByDescending(id => id.ToString(), StringComparer.Ordinal);
        Assert.Equal([second, .. tie], page.Items.Select(v => v.Id).Where(id => id == first || id == second || id == third));
    }

    [Fact]
    public async Task Popular_lists_only_videos_with_stats()
    {
        var (studio, viewed) = await PublishedVideoAsync();
        var unviewed = await PublishedVideoAsync(studio, "Not viewed yet");
        var draft = (await studio.AddVideoAsync("A draft with stats")).Id;
        await HandleAsync(Stats(viewed, version: 1, views: 1, last7Days: 1));
        await HandleAsync(Stats(draft, version: 1, views: 1, last7Days: 1));
        using var client = factory.CreateClient();

        var page = (await client.GetFromJsonAsync<PagedResult<VideoSummary>>("/videos?sort=popular&pageSize=100", Ct))!;

        Assert.Contains(viewed, page.Items.Select(v => v.Id));
        Assert.DoesNotContain(unviewed, page.Items.Select(v => v.Id));
        Assert.DoesNotContain(draft, page.Items.Select(v => v.Id));
        Assert.Equal(page.Items.Count, page.Total);
    }

    [Fact]
    public async Task Rating_orders_by_the_average_then_the_count_then_the_id()
    {
        var (studio, fourAndAHalfOfTwo) = await PublishedVideoAsync();
        var fiveOfOne = await PublishedVideoAsync(studio, "Five stars once");
        var fourAndAHalfOfFour = await PublishedVideoAsync(studio, "Four and a half, four times");
        var fourOfThree = await PublishedVideoAsync(studio, "Four, three times");
        var alsoFourOfThree = await PublishedVideoAsync(studio, "Also four, three times");
        await HandleAsync(Stats(fourAndAHalfOfTwo, version: 1, ratingCount: 2, ratingSum: 9));
        await HandleAsync(Stats(fiveOfOne, version: 1, ratingCount: 1, ratingSum: 5));
        await HandleAsync(Stats(fourAndAHalfOfFour, version: 1, ratingCount: 4, ratingSum: 18));
        await HandleAsync(Stats(fourOfThree, version: 1, ratingCount: 3, ratingSum: 12));
        await HandleAsync(Stats(alsoFourOfThree, version: 1, ratingCount: 3, ratingSum: 12));
        var mine = new[] { fourAndAHalfOfTwo, fiveOfOne, fourAndAHalfOfFour, fourOfThree, alsoFourOfThree };
        using var client = factory.CreateClient();

        var page = (await client.GetFromJsonAsync<PagedResult<VideoSummary>>("/videos?sort=rating&pageSize=100", Ct))!;

        // The higher average first, one review of five stars included; on the same average the more reviews; on both, the
        // higher id, in PostgreSQL's byte order of uuids, which is the ordinal order of their text.
        var tie = new[] { fourOfThree, alsoFourOfThree }.OrderByDescending(id => id.ToString(), StringComparer.Ordinal);
        Assert.Equal([fiveOfOne, fourAndAHalfOfFour, fourAndAHalfOfTwo, .. tie], page.Items.Select(v => v.Id).Where(mine.Contains));
    }

    [Fact]
    public async Task Rating_lists_only_reviewed_videos()
    {
        var (studio, reviewed) = await PublishedVideoAsync();
        var viewedOnly = await PublishedVideoAsync(studio, "Viewed, never reviewed");
        var withoutStats = await PublishedVideoAsync(studio, "No stats yet");
        var draft = (await studio.AddVideoAsync("A reviewed draft")).Id;
        await HandleAsync(Stats(reviewed, version: 1, views: 1, ratingCount: 1, ratingSum: 3));
        await HandleAsync(Stats(viewedOnly, version: 1, views: 500, last7Days: 500));
        await HandleAsync(Stats(draft, version: 1, ratingCount: 1, ratingSum: 5));
        using var client = factory.CreateClient();

        var page = (await client.GetFromJsonAsync<PagedResult<VideoSummary>>("/videos?sort=rating&pageSize=100", Ct))!;

        var card = Assert.Single(page.Items, v => v.Id == reviewed);
        Assert.Equal(((double?)3, 1), (card.Rating, card.RatingCount));
        Assert.DoesNotContain(page.Items, v => v.Id == viewedOnly || v.Id == withoutStats || v.Id == draft);
        Assert.All(page.Items, v => Assert.True(v.RatingCount > 0, $"{v.Id} has no review"));
        Assert.Equal(page.Items.Count, page.Total);
    }

    [Fact]
    public async Task No_sort_keeps_todays_order()
    {
        using var client = factory.CreateClient();
        var before = (await client.GetFromJsonAsync<PagedResult<VideoSummary>>("/videos?pageSize=100", Ct))!.Items;

        // The oldest video becomes the most viewed of the week; without sort the list stays newest first.
        await HandleAsync(Stats(before[^1].Id, version: 1, views: 1_000_000, last7Days: 1_000_000));
        var after = (await client.GetFromJsonAsync<PagedResult<VideoSummary>>("/videos?pageSize=100", Ct))!.Items;

        Assert.Equal(before.Select(v => v.Id), after.Select(v => v.Id));
        Assert.Equal(before.OrderByDescending(v => v.PublishedAt).Select(v => v.PublishedAt), after.Select(v => v.PublishedAt));
    }

    [Fact]
    public async Task An_unknown_sort_is_a_validation_problem()
    {
        using var client = factory.CreateClient();

        var response = await client.GetAsync("/videos?sort=stars", Ct);

        // The message names every sort there is, the fourth included.
        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        var problem = await response.Content.ReadFromJsonAsync<JsonElement>(Ct);
        Assert.Equal("urn:newstore:problem:validation", problem.GetProperty("type").GetString());
        Assert.Equal("sort must be new, scarce, popular or rating.", problem.GetProperty("errors").GetProperty("sort")[0].GetString());
    }

    private static VideoStats Stats(
        Guid videoId, long version, long views = 0, long likes = 0, long last7Days = 0, int ratingCount = 0, long ratingSum = 0) =>
        new()
        {
            EventId = Guid.NewGuid(),
            OccurredAt = DateTimeOffset.UtcNow,
            VideoId = videoId,
            Views = views,
            Likes = likes,
            Comments = 0,
            RatingCount = ratingCount,
            RatingSum = ratingSum,
            ViewsLast7Days = last7Days,
            Version = version,
        };

    private static ChannelStats ChannelStatsOf(Guid channelId, long version, long subscribers) =>
        new() { EventId = Guid.NewGuid(), OccurredAt = DateTimeOffset.UtcNow, ChannelId = channelId, Subscribers = subscribers, Version = version };

    /// <summary>A channel of the test's own with one published video.</summary>
    private async Task<(Studio Studio, Guid VideoId)> PublishedVideoAsync()
    {
        var studio = await Studio.OpenAsync(factory, "Stats Studio");
        return (studio, await PublishedVideoAsync(studio, "First"));
    }

    private async Task<Guid> PublishedVideoAsync(Studio studio, string title)
    {
        var videoId = (await studio.AddVideoAsync(title)).Id;
        await Studio.PublishAsync(factory, videoId);
        return videoId;
    }

    /// <summary>Published videos on a channel, inserted directly: enough of them to pass the handler's bound quickly.</summary>
    private async Task AddPublishedVideosAsync(Guid channelId, int count)
    {
        await using var scope = factory.Services.CreateAsyncScope();
        await scope.ServiceProvider.GetRequiredService<CatalogDbContext>().Database.ExecuteSqlAsync(
            $"""
            INSERT INTO videos (id, channel_id, title, description, duration_seconds, status, created_at, published_at)
            SELECT gen_random_uuid(), {channelId}, 'Bulk ' || i, '', 60, 'Published', now(), now() FROM generate_series(1, {count}) AS i
            """,
            Ct);
    }

    private async Task<Guid> ChannelIdAsync(Studio studio)
    {
        using var client = factory.CreateClient();
        return (await client.GetFromJsonAsync<ChannelPage>($"/channels/{studio.Slug}", Ct))!.Id;
    }

    /// <summary>Through a handler built with <paramref name="cache"/> in place of the app's HybridCache.</summary>
    private async Task HandleWithAsync<THandler, TEvent>(RecordingHybridCache cache, TEvent integrationEvent)
        where THandler : IIntegrationEventHandler<TEvent>
        where TEvent : IIntegrationEvent
    {
        await using var scope = factory.Services.CreateAsyncScope();
        await ActivatorUtilities.CreateInstance<THandler>(scope.ServiceProvider, cache).HandleAsync(integrationEvent, Ct);
    }

    /// <summary>Through the handler the consumer calls, outside Kafka and outside the inbox's transaction.</summary>
    private async Task HandleAsync<TEvent>(TEvent integrationEvent)
        where TEvent : IIntegrationEvent
    {
        await using var scope = factory.Services.CreateAsyncScope();
        await scope.ServiceProvider.GetRequiredService<IIntegrationEventHandler<TEvent>>().HandleAsync(integrationEvent, Ct);
    }

    /// <summary>The stored row's views and version.</summary>
    private async Task<(long Views, long Version)> StoredAsync(Guid videoId)
    {
        await using var scope = factory.Services.CreateAsyncScope();
        var row = await scope.ServiceProvider.GetRequiredService<CatalogDbContext>().VideoStats
            .SingleAsync(s => s.VideoId == videoId, Ct);
        return (row.Views, row.Version);
    }

    /// <summary>The stored row's version, or null without one: committed, so the handler's drop has happened too.</summary>
    private async Task<long?> StoredVersionAsync(Guid videoId)
    {
        await using var scope = factory.Services.CreateAsyncScope();
        return await scope.ServiceProvider.GetRequiredService<CatalogDbContext>().VideoStats
            .Where(s => s.VideoId == videoId).Select(s => (long?)s.Version).SingleOrDefaultAsync(Ct);
    }

    private async Task<long?> StoredChannelVersionAsync(Guid channelId)
    {
        await using var scope = factory.Services.CreateAsyncScope();
        return await scope.ServiceProvider.GetRequiredService<CatalogDbContext>().ChannelStats
            .Where(s => s.ChannelId == channelId).Select(s => (long?)s.Version).SingleOrDefaultAsync(Ct);
    }

    /// <summary>
    /// Waits for a message the consumer handles, by the row it commits, and reads no page meanwhile. The handler drops the cached
    /// page before the inbox's commit, so a page read between the two would cache the old row again for 60 s.
    /// </summary>
    private static async Task WaitUntilAsync(Func<Task<bool>> condition)
    {
        var deadline = DateTime.UtcNow.AddSeconds(15);
        while (DateTime.UtcNow < deadline)
        {
            if (await condition())
            {
                return;
            }

            await Task.Delay(TimeSpan.FromMilliseconds(100), Ct);
        }

        Assert.Fail("The message was not handled within 15 seconds.");
    }

    /// <summary>
    /// A HybridCache that only records the tags it is asked to drop, in the order the calls start, and the most calls in flight at
    /// once. With <paramref name="holdUntilInFlight"/>, each call waits until that many are in flight or 100 ms have passed, so calls
    /// that are sent together overlap however fast the machine is.
    /// </summary>
    private sealed class RecordingHybridCache(int? holdUntilInFlight = null) : HybridCache
    {
        private readonly ConcurrentQueue<string> _dropped = new();
        private readonly TaskCompletionSource _crowd = new(TaskCreationOptions.RunContinuationsAsynchronously);
        private readonly Lock _count = new();
        private int _inFlight;
        private int _peakInFlight;

        public string[] Dropped => [.. _dropped];

        public int PeakInFlight
        {
            get
            {
                lock (_count)
                {
                    return _peakInFlight;
                }
            }
        }

        public override async ValueTask RemoveByTagAsync(string tag, CancellationToken cancellationToken = default)
        {
            _dropped.Enqueue(tag);
            lock (_count)
            {
                _inFlight++;
                _peakInFlight = Math.Max(_peakInFlight, _inFlight);
                if (_inFlight >= holdUntilInFlight)
                {
                    _crowd.TrySetResult();
                }
            }

            try
            {
                if (holdUntilInFlight is not null)
                {
                    await Task.WhenAny(_crowd.Task, Task.Delay(TimeSpan.FromMilliseconds(100), cancellationToken));
                }
            }
            finally
            {
                lock (_count)
                {
                    _inFlight--;
                }
            }
        }

        public override ValueTask<T> GetOrCreateAsync<TState, T>(
            string key, TState state, Func<TState, CancellationToken, ValueTask<T>> factory, HybridCacheEntryOptions? options = null,
            IEnumerable<string>? tags = null, CancellationToken cancellationToken = default) => throw new NotSupportedException();

        public override ValueTask SetAsync<T>(
            string key, T value, HybridCacheEntryOptions? options = null, IEnumerable<string>? tags = null,
            CancellationToken cancellationToken = default) => throw new NotSupportedException();

        public override ValueTask RemoveAsync(string key, CancellationToken cancellationToken = default) =>
            throw new NotSupportedException();
    }
}
