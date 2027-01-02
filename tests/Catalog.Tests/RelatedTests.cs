using System.Net.Http.Json;

using NewStore.Catalog.Videos;

namespace NewStore.Catalog.Tests;

/// <summary>
/// "Up next", <c>GET /videos/{id}/related</c> (README, V-6). The class shares one empty database, and the category part reads
/// the whole catalogue, so each test puts its videos in categories no other test here uses.
/// </summary>
public sealed class RelatedTests(EmptyCatalogAppFactory factory) : IClassFixture<EmptyCatalogAppFactory>
{
    private static readonly DateTimeOffset Noon = new(2026, 12, 1, 12, 0, 0, TimeSpan.Zero);

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public async Task The_same_channel_comes_first_then_the_category_by_views()
    {
        var (own, other, third) = (await ChannelAsync(), await ChannelAsync(), await ChannelAsync());
        var video = await PublishedAsync(own, "Music", hoursAgo: 0);
        // The channel's part takes any category, newest first; a video of the channel and the category appears there, once.
        var ownNewer = await PublishedAsync(own, "Film and animation", hoursAgo: 1);
        var ownOlder = await PublishedAsync(own, "Music", hoursAgo: 2);
        // The category's part, by the last 7 days' views: the total does not count.
        var most = await PublishedAsync(other, "Music", hoursAgo: 9, last7Days: 100, views: 100);
        var tiedNewer = await PublishedAsync(third, "Music", hoursAgo: 3, last7Days: 50, views: 9_000);
        var tiedOlder = await PublishedAsync(other, "Music", hoursAgo: 4, last7Days: 50);
        // Equal views and the same time: the lower id first, as PostgreSQL orders uuids (byte by byte, the text's ordinal order).
        var tiedTwice = new[]
        {
            await PublishedAsync(other, "Music", hoursAgo: 5, last7Days: 20),
            await PublishedAsync(third, "Music", hoursAgo: 5, last7Days: 20),
        }.OrderBy(id => id.ToString(), StringComparer.Ordinal);
        // No stats yet counts as 0 views, so it comes last and still appears.
        var unviewed = await PublishedAsync(third, "Music", hoursAgo: 1);
        await PublishedAsync(other, "Film and animation", hoursAgo: 1, last7Days: 1_000);
        await EditionSales.StoreAsync(factory, most, "DVD", 12.50m, copiesLeft: 3);

        var related = await RelatedAsync(video);

        Assert.Equal([ownNewer, ownOlder, most, tiedNewer, tiedOlder, .. tiedTwice, unviewed], related.Select(v => v.Id));
        // The card is the one GET /videos returns: editions and counts included.
        var card = related.Single(v => v.Id == most);
        Assert.Equal(("Music", 100L, new EditionOnSale("DVD", 12.50m, 3)), (card.Category, card.Views, card.CheapestEdition));
    }

    [Fact]
    public async Task At_most_twelve()
    {
        // A channel with 13 other videos fills all 12, the newest, and leaves no room for the category.
        var (busy, rival) = (await ChannelAsync(), await ChannelAsync());
        var video = await PublishedAsync(busy, "Technology", hoursAgo: 0);
        var ownVideos = new List<Guid>();
        for (var hoursAgo = 1; hoursAgo <= 13; hoursAgo++)
        {
            ownVideos.Add(await PublishedAsync(busy, "Technology", hoursAgo));
        }

        await PublishedAsync(rival, "Technology", hoursAgo: 1, last7Days: 1_000_000);

        // A channel with 3 other videos leaves 9 places to the category's most viewed.
        var (small, big) = (await ChannelAsync(), await ChannelAsync());
        var another = await PublishedAsync(small, "Sports", hoursAgo: 0);
        var smallVideos = new List<Guid>();
        for (var hoursAgo = 1; hoursAgo <= 3; hoursAgo++)
        {
            smallVideos.Add(await PublishedAsync(small, "Sports", hoursAgo));
        }

        var bigVideos = new List<Guid>();
        for (var views = 10; views >= 1; views--)
        {
            bigVideos.Add(await PublishedAsync(big, "Sports", hoursAgo: 1, last7Days: views));
        }

        Assert.Equal(ownVideos.Take(12), (await RelatedAsync(video)).Select(v => v.Id));
        Assert.Equal([.. smallVideos, .. bigVideos.Take(9)], (await RelatedAsync(another)).Select(v => v.Id));
    }

    [Fact]
    public async Task The_video_itself_and_drafts_are_left_out()
    {
        var (own, other) = (await ChannelAsync(), await ChannelAsync());
        var video = await PublishedAsync(own, "Comedy", hoursAgo: 2);
        var ownPublished = await PublishedAsync(own, "Comedy", hoursAgo: 3);
        var otherPublished = await PublishedAsync(other, "Comedy", hoursAgo: 3);
        await CatalogRows.DraftAsync(factory, own, "A draft of the channel", "Comedy");
        var draft = await CatalogRows.DraftAsync(factory, other, "A draft of the category", "Comedy");
        await CatalogRows.StatsAsync(factory, draft, viewsLast7Days: 1_000);

        Assert.Equal([ownPublished, otherPublished], (await RelatedAsync(video)).Select(v => v.Id));
    }

    [Fact]
    public async Task A_video_alone_in_its_channel_and_category_has_none()
    {
        var (own, other) = (await ChannelAsync(), await ChannelAsync());
        var video = await PublishedAsync(own, "Travel", hoursAgo: 0);
        await PublishedAsync(other, "Gaming", hoursAgo: 1, last7Days: 1_000);
        using var client = factory.CreateClient();

        var response = await client.GetAsync($"/videos/{video}/related", Ct);

        // An empty array, not a 404: the video exists, it has nothing related.
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal("[]", await response.Content.ReadAsStringAsync(Ct));
    }

    [Fact]
    public async Task An_unknown_video_is_404()
    {
        var draft = await CatalogRows.DraftAsync(factory, await ChannelAsync(), "Not out yet");
        using var client = factory.CreateClient();

        foreach (var id in new[] { Guid.NewGuid(), draft })
        {
            var response = await client.GetAsync($"/videos/{id}/related", Ct);
            Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
            var problem = await response.Content.ReadFromJsonAsync<ProblemReply>(Ct);
            Assert.Equal("urn:newstore:problem:not-found", problem?.Type);
        }

        // A malformed id gets the answer the video's own page gives it.
        var page = await client.GetAsync("/videos/not-a-guid", Ct);
        var related = await client.GetAsync("/videos/not-a-guid/related", Ct);
        Assert.Equal(HttpStatusCode.NotFound, related.StatusCode);
        Assert.Equal(page.StatusCode, related.StatusCode);
        Assert.Equal(
            await page.Content.ReadFromJsonAsync<ProblemReply>(Ct), await related.Content.ReadFromJsonAsync<ProblemReply>(Ct));
    }

    private Task<Guid> ChannelAsync() => CatalogRows.ChannelAsync(factory);

    /// <summary>A video published <paramref name="hoursAgo"/> hours before noon, with stats when <paramref name="last7Days"/> is given.</summary>
    private async Task<Guid> PublishedAsync(Guid channelId, string category, int hoursAgo, long? last7Days = null, long views = 0)
    {
        var id = await CatalogRows.PublishedAsync(factory, channelId, $"{category} {hoursAgo}", category, Noon.AddHours(-hoursAgo));
        if (last7Days is { } recent)
        {
            await CatalogRows.StatsAsync(factory, id, recent, views);
        }

        return id;
    }

    private async Task<List<VideoSummary>> RelatedAsync(Guid videoId)
    {
        using var client = factory.CreateClient();
        return (await client.GetFromJsonAsync<List<VideoSummary>>($"/videos/{videoId}/related", Ct))!;
    }
}
