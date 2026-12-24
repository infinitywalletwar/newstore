using System.Diagnostics;
using System.Net.Http.Json;

using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

using NewStore.Catalog.Caching;
using NewStore.Catalog.Channels;
using NewStore.Catalog.Editions;
using NewStore.Catalog.Videos;

namespace NewStore.Catalog.Tests;

public class CachingTests(PostgresServer postgres, KafkaServer kafka, RedisCatalogAppFactory factory) : IClassFixture<RedisCatalogAppFactory>
{
    private static async Task<Guid> SomeVideoIdAsync(HttpClient client, string q) =>
        (await client.GetFromJsonAsync<PagedResult<VideoSummary>>($"/videos?q={q}", TestContext.Current.CancellationToken))!
            .Items[0].Id;

    [Fact]
    public async Task Second_read_of_a_video_is_served_from_the_cache()
    {
        var ct = TestContext.Current.CancellationToken;
        using var client = factory.CreateClient();
        var id = await SomeVideoIdAsync(client, "sourdough");
        var path = $"/videos/{id}";

        Assert.Equal(HttpStatusCode.OK, (await client.GetAsync(path, ct)).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await client.GetAsync(path, ct)).StatusCode);
        await WaitForServerSpansAsync(path, 2);

        var servers = factory.ExportedSpans.Snapshot()
            .Where(s => s.Kind == ActivityKind.Server && s.GetTagItem("url.path") as string == path)
            .OrderBy(s => s.StartTimeUtc).ToList();
        var all = factory.ExportedSpans.Snapshot();
        var first = servers[0];
        var second = servers[1];

        Assert.Contains(all, s => s.Source.Name == "Npgsql" && s.ParentSpanId == first.SpanId);
        Assert.DoesNotContain(all, s => s.Source.Name == "Npgsql" && s.ParentSpanId == second.SpanId);
    }

    [Fact]
    public async Task Reads_still_work_when_redis_is_down()
    {
        var ct = TestContext.Current.CancellationToken;
        // Own app and container: stopping Redis must not touch the other tests' fixture.
        var own = new RedisCatalogAppFactory(postgres, kafka);
        await own.InitializeAsync();
        await using var _ = own;
        using var client = own.CreateClient();
        var ids = (await client.GetFromJsonAsync<PagedResult<VideoSummary>>("/videos?pageSize=2", ct))!.Items;

        await own.Redis.StopAsync(ct);

        var watch = Stopwatch.StartNew();
        var first = await client.GetAsync($"/videos/{ids[0].Id}", ct);
        var firstTime = watch.Elapsed;
        // The failure opened the 30 s window, so the next uncached read does not wait on Redis again.
        watch.Restart();
        var second = await client.GetAsync($"/videos/{ids[1].Id}", ct);
        var secondTime = watch.Elapsed;
        var ready = await client.GetAsync("/health/ready", ct);

        Assert.Equal(HttpStatusCode.OK, first.StatusCode);
        Assert.True(firstTime < TimeSpan.FromSeconds(2), $"The first read took {firstTime.TotalMilliseconds} ms.");
        Assert.Equal(HttpStatusCode.OK, second.StatusCode);
        Assert.True(secondTime < TimeSpan.FromMilliseconds(500), $"The second read took {secondTime.TotalMilliseconds} ms.");
        Assert.Equal(HttpStatusCode.OK, ready.StatusCode);
        Assert.Equal("Degraded", await ready.Content.ReadAsStringAsync(ct));

        // The channel page and its "On sale" tab, whose cards read their editions after the cache.
        var slug = ids[0].Channel.Slug;
        await EditionSales.StoreAsync(own, ids[0].Id, "Dvd", 19.99m, copiesLeft: 4);
        var channel = await client.GetFromJsonAsync<ChannelPage>($"/channels/{slug}", ct);
        var onSale = await client.GetFromJsonAsync<ChannelPage>($"/channels/{slug}?onSale=true", ct);
        Assert.Equal(new EditionOnSale("Dvd", 19.99m, 4), channel!.Videos.Items.Single(v => v.Id == ids[0].Id).CheapestEdition);
        Assert.Equal([ids[0].Id], onSale!.Videos.Items.Select(v => v.Id));
    }

    [Fact]
    public async Task A_sale_reaches_a_cached_channel_page_as_soon_as_the_editions_list()
    {
        var ct = TestContext.Current.CancellationToken;
        using var client = factory.CreateClient();
        var videoId = (await client.GetFromJsonAsync<ChannelPage>("/channels/trail-notes", ct))!.Videos.Items[0].Id;
        var edition = await EditionSales.StoreAsync(factory, videoId, "Dvd", 19.99m, copiesLeft: 10);
        Assert.Equal(10, (await ChannelCardAsync(client, "trail-notes", videoId)).ScarcestEdition?.CopiesLeft);

        // Renamed behind the cache's back: a page that still shows the old name was served from the cache.
        await using (var scope = factory.Services.CreateAsyncScope())
        {
            await scope.ServiceProvider.GetRequiredService<CatalogDbContext>().Database.ExecuteSqlAsync(
                $"UPDATE channels SET name = 'Renamed behind the cache' WHERE slug = 'trail-notes'", ct);
        }

        await EditionSales.StoreAsync(factory, videoId, "Dvd", 19.99m, copiesLeft: 9, editionId: edition, version: 2);
        var editions = (await client.GetFromJsonAsync<EditionView[]>($"/videos/{videoId}/editions", ct))!;
        var page = (await client.GetFromJsonAsync<ChannelPage>("/channels/trail-notes", ct))!;

        Assert.Equal("Trail Notes", page.Name);
        Assert.Equal(9, Assert.Single(editions).CopiesLeft);
        Assert.Equal(new EditionOnSale("Dvd", 19.99m, 9), page.Videos.Items.Single(v => v.Id == videoId).ScarcestEdition);
    }

    [Fact]
    public async Task The_on_sale_tab_loses_a_video_that_sold_out_at_once()
    {
        var ct = TestContext.Current.CancellationToken;
        using var client = factory.CreateClient();
        var videoId = (await client.GetFromJsonAsync<ChannelPage>("/channels/night-garden", ct))!.Videos.Items[0].Id;
        var edition = await EditionSales.StoreAsync(factory, videoId, "Dvd", 19.99m, copiesLeft: 1);
        var before = (await client.GetFromJsonAsync<ChannelPage>("/channels/night-garden?onSale=true", ct))!;

        await EditionSales.StoreAsync(factory, videoId, "Dvd", 19.99m, copiesLeft: 0, editionId: edition, version: 2);
        var after = (await client.GetFromJsonAsync<ChannelPage>("/channels/night-garden?onSale=true", ct))!;

        Assert.Contains(videoId, before.Videos.Items.Select(v => v.Id));
        Assert.DoesNotContain(videoId, after.Videos.Items.Select(v => v.Id));
    }

    private static async Task<VideoSummary> ChannelCardAsync(HttpClient client, string slug, Guid videoId) =>
        (await client.GetFromJsonAsync<ChannelPage>($"/channels/{slug}", TestContext.Current.CancellationToken))!
            .Videos.Items.Single(v => v.Id == videoId);

    [Fact]
    public async Task Ready_is_healthy_with_redis_up()
    {
        var ct = TestContext.Current.CancellationToken;
        using var client = factory.CreateClient();

        var ready = await client.GetAsync("/health/ready", ct);

        Assert.Equal(HttpStatusCode.OK, ready.StatusCode);
        Assert.Equal("Healthy", await ready.Content.ReadAsStringAsync(ct));
    }

    [Fact]
    public async Task An_edit_reaches_this_copy_and_a_second_copy_that_shares_redis()
    {
        var ct = TestContext.Current.CancellationToken;
        var studio = await Studio.OpenAsync(factory);
        var video = await studio.AddVideoAsync("Shared before");
        await Studio.PublishAsync(factory, video.Id);
        using var client = factory.CreateClient();
        // This copy now holds the page in its memory and in Redis.
        Assert.Equal("Shared before", (await client.GetFromJsonAsync<VideoDetails>($"/videos/{video.Id}", ct))!.Title);

        (await studio.Client.PatchAsJsonAsync($"/videos/{video.Id}", new { title = "Shared after" }, ct)).EnsureSuccessStatusCode();

        // The second copy has never read the page: its memory is empty, and Redis still holds the old answer.
        await using var second = factory.StartSecondHost();
        using var secondClient = second.CreateClient();
        Assert.Equal("Shared after", (await secondClient.GetFromJsonAsync<VideoDetails>($"/videos/{video.Id}", ct))!.Title);
        Assert.Equal("Shared after", (await client.GetFromJsonAsync<VideoDetails>($"/videos/{video.Id}", ct))!.Title);
    }

    [Fact]
    public async Task A_copy_that_already_holds_the_pages_serves_the_old_text_until_its_own_entries_expire()
    {
        var ct = TestContext.Current.CancellationToken;
        var studio = await Studio.OpenAsync(factory, "Held Channel");
        var video = await studio.AddVideoAsync("Held title");
        await Studio.PublishAsync(factory, video.Id);
        await using var second = factory.StartSecondHost();
        using var held = second.CreateClient();
        var cached = Stopwatch.StartNew();
        // The second copy reads each page twice: the first read caches it in its memory and in Redis, the second is a hit
        // in its memory, which makes it look up the pages' tags in Redis, as a copy that has been serving for a while has.
        Assert.Equal(("Held title", "Held Channel", "Held Channel", "Held title"), await PagesAsync(held, video.Id, studio.Slug));
        Assert.Equal(("Held title", "Held Channel", "Held Channel", "Held title"), await PagesAsync(held, video.Id, studio.Slug));

        // Both edits go to the first copy, which drops video:{id} and channel:{slug} in its memory and in Redis.
        (await studio.Client.PatchAsJsonAsync($"/videos/{video.Id}", new { title = "New title" }, ct)).EnsureSuccessStatusCode();
        (await studio.Client.PatchAsJsonAsync("/me/channel", new { name = "New Channel" }, ct)).EnsureSuccessStatusCode();
        var edited = cached.Elapsed;
        var fresh = ("New title", "New Channel", "New Channel", "New title");

        // At once, the second copy still answers from its own memory, which the drop does not reach.
        Assert.Equal(("Held title", "Held Channel", "Held Channel", "Held title"), await PagesAsync(held, video.Id, studio.Slug));

        // Then once a second until both pages are new, and on past the bound: never old again.
        var bound = CacheExtensions.EntryLifetime + TimeSpan.FromSeconds(5);
        TimeSpan? firstFresh = null;
        while (cached.Elapsed < bound + TimeSpan.FromSeconds(5))
        {
            await Task.Delay(TimeSpan.FromSeconds(1), ct);
            var pages = await PagesAsync(held, video.Id, studio.Slug);
            if (pages == fresh)
            {
                firstFresh ??= cached.Elapsed;
            }
            else
            {
                Assert.True(firstFresh is null, $"The old text came back at {cached.Elapsed.TotalSeconds:F1} s.");
            }
        }

        // The bound is the entry lifetime counted from when this copy cached the pages, plus the slack of reading once a second:
        // a copy taken from Redis lives no longer than the Redis entry it came from, and every old entry was made before the edit.
        TestContext.Current.TestOutputHelper?.WriteLine(
            $"Cached at 0 s, edited at {edited.TotalSeconds:F1} s, first new answer at {firstFresh?.TotalSeconds:F1} s.");
        Assert.NotNull(firstFresh);
        Assert.InRange(firstFresh.Value, edited, bound);
    }

    /// <summary>The video page's title and channel name, and the channel page's name and first title.</summary>
    private static async Task<(string, string, string, string)> PagesAsync(HttpClient client, Guid videoId, string slug)
    {
        var ct = TestContext.Current.CancellationToken;
        var video = (await client.GetFromJsonAsync<VideoDetails>($"/videos/{videoId}", ct))!;
        var channel = (await client.GetFromJsonAsync<ChannelPage>($"/channels/{slug}", ct))!;
        return (video.Title, video.Channel.Name, channel.Name, channel.Videos.Items[0].Title);
    }

    private async Task WaitForServerSpansAsync(string path, int count)
    {
        var deadline = DateTime.UtcNow.AddSeconds(5);
        while (DateTime.UtcNow < deadline)
        {
            if (factory.ExportedSpans.Snapshot().Count(s => s.Kind == ActivityKind.Server && s.GetTagItem("url.path") as string == path) >= count)
            {
                return;
            }

            await Task.Delay(50, TestContext.Current.CancellationToken);
        }

        Assert.Fail($"Fewer than {count} server spans for {path}.");
    }
}
