using System.Net.Http.Json;
using System.Text.Json;

using NewStore.Catalog.Channels;
using NewStore.Catalog.Videos;

namespace NewStore.Catalog.Tests;

/// <summary>
/// The filters and sorts of <c>GET /videos</c> and the editions a card carries. The tests share one seeded database, so each
/// one sells editions of its own seeded videos (by category and position) and reads only those videos from an answer.
/// </summary>
public sealed class VideoFilterTests(SeededCatalogAppFactory factory) : IClassFixture<SeededCatalogAppFactory>
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public async Task Category_filters_the_list_and_the_search()
    {
        using var client = factory.CreateClient();

        var food = await ListAsync(client, "?category=Food&pageSize=100");
        var night = await ListAsync(client, "?q=night&pageSize=100");
        var nightInTravel = await ListAsync(client, "?q=night&category=Travel&pageSize=100");

        Assert.Equal(8, food.Total);
        Assert.All(food.Items, v => Assert.Equal(("Food", "orbital-kitchen"), (v.Category, v.Channel.Slug)));
        // The search keeps its order; the category only leaves out the other videos.
        Assert.NotEmpty(nightInTravel.Items);
        Assert.True(nightInTravel.Total < night.Total);
        Assert.Equal(night.Items.Where(v => v.Category == "Travel").Select(v => v.Id), nightInTravel.Items.Select(v => v.Id));
    }

    [Fact]
    public async Task On_sale_leaves_out_ended_and_sold_out_editions()
    {
        var travel = await SeededAsync("Travel");
        var (selling, ended, soldOut) = (travel[3].Id, travel[4].Id, travel[5].Id);
        await SellAsync(selling, "Digital", 4.99m, copiesLeft: 10);
        await SellAsync(ended, "Dvd", 19.99m, copiesLeft: 7, ended: true);
        await SellAsync(soldOut, "Dvd", 19.99m, copiesLeft: 0);
        using var client = factory.CreateClient();

        var onSale = await ListAsync(client, "?onSale=true&pageSize=100");
        var all = await ListAsync(client, "?onSale=false&pageSize=100");

        Assert.Equal([selling], Mine(onSale, selling, ended, soldOut));
        Assert.All(onSale.Items, v => Assert.NotNull(v.CheapestEdition));
        Assert.Equal([selling, ended, soldOut], Mine(all, selling, ended, soldOut));
    }

    [Fact]
    public async Task Format_matches_an_edition_on_sale()
    {
        var travel = await SeededAsync("Travel");
        var (dvd, digital, soldOutDvd) = (travel[0].Id, travel[1].Id, travel[2].Id);
        await SellAsync(dvd, "Dvd", 15m, copiesLeft: 5);
        await SellAsync(dvd, "Digital", 5m, copiesLeft: 10, ended: true);
        await SellAsync(digital, "Digital", 5m, copiesLeft: 10);
        await SellAsync(soldOutDvd, "Dvd", 15m, copiesLeft: 0);
        using var client = factory.CreateClient();

        var dvds = await ListAsync(client, "?format=Dvd&pageSize=100");
        var digitals = await ListAsync(client, "?format=Digital&pageSize=100");

        Assert.Equal([dvd], Mine(dvds, dvd, digital, soldOutDvd));
        Assert.Equal([digital], Mine(digitals, dvd, digital, soldOutDvd));
    }

    [Fact]
    public async Task Scarce_orders_by_copies_left()
    {
        // Each video's scarcest edition and its cheapest are different editions, and the cheapest ones run the other way
        // round (500, 900, 50 copies), so an order by the cheapest edition would fail. Gaming is newest first: [3] is newer than [4].
        var gaming = await SeededAsync("Gaming");
        var (three, one, eight, twoNewer, twoOlder) = (gaming[0].Id, gaming[1].Id, gaming[2].Id, gaming[3].Id, gaming[4].Id);
        await SellAsync(three, "Dvd", 30m, copiesLeft: 3);
        await SellAsync(three, "Digital", 25m, copiesLeft: 3);
        await SellAsync(three, "Digital", 5m, copiesLeft: 500);
        await SellAsync(one, "Dvd", 12m, copiesLeft: 1);
        await SellAsync(one, "Digital", 2m, copiesLeft: 900);
        await SellAsync(eight, "Digital", 9m, copiesLeft: 8);
        await SellAsync(eight, "Digital", 1m, copiesLeft: 50);
        // Not on sale, and with fewer copies than any edition on sale: a DVD that sold out next to a digital edition still
        // selling, and an edition the creator ended with one copy left. Read from every edition, eight would come first and
        // pass copiesLeftUnder=3.
        await SellAsync(eight, "Dvd", 15m, copiesLeft: 0);
        await SellAsync(eight, "Dvd", 3m, copiesLeft: 1, ended: true);
        await SellAsync(twoNewer, "Dvd", 10m, copiesLeft: 2);
        await SellAsync(twoOlder, "Dvd", 10m, copiesLeft: 2);
        await SellAsync(gaming[5].Id, "Dvd", 10m, copiesLeft: 1, ended: true);
        using var client = factory.CreateClient();

        var scarce = await ListAsync(client, "?sort=scarce&pageSize=100");
        var underThree = await ListAsync(client, "?onSale=true&sort=scarce&copiesLeftUnder=3&pageSize=100");

        Guid[] mine = [three, one, eight, twoNewer, twoOlder, gaming[5].Id];
        Assert.Equal([one, twoNewer, twoOlder, three, eight], Mine(scarce, mine));
        var cards = scarce.Items.ToDictionary(v => v.Id);
        Assert.Equal(new EditionOnSale("Digital", 25m, 3), cards[three].ScarcestEdition);
        Assert.Equal(new EditionOnSale("Digital", 5m, 500), cards[three].CheapestEdition);
        Assert.Equal(new EditionOnSale("Dvd", 12m, 1), cards[one].ScarcestEdition);
        Assert.Equal(new EditionOnSale("Digital", 2m, 900), cards[one].CheapestEdition);
        Assert.Equal(new EditionOnSale("Digital", 9m, 8), cards[eight].ScarcestEdition);
        Assert.Equal(new EditionOnSale("Digital", 1m, 50), cards[eight].CheapestEdition);
        // Fewer than 3 copies on sale: the video whose scarcest edition has exactly 3 is out, and so is eight, whose editions
        // under 3 are not on sale. Total counts the filtered set.
        Assert.Equal([one, twoNewer, twoOlder], Mine(underThree, mine));
        Assert.Equal(underThree.Items.Count, underThree.Total);
    }

    [Fact]
    public async Task The_card_carries_its_cheapest_edition_on_sale()
    {
        var video = (await SeededAsync("Gaming"))[6];
        await SellAsync(video.Id, "Dvd", 20m, copiesLeft: 7);
        await SellAsync(video.Id, "Digital", 3m, copiesLeft: 10, ended: true);
        await SellAsync(video.Id, "Digital", 9.99m, copiesLeft: 100);
        using var client = factory.CreateClient();

        var card = (await ListAsync(client, "?category=Gaming&pageSize=100")).Items.Single(v => v.Id == video.Id);
        var onItsChannel = (await client.GetFromJsonAsync<ChannelPage>("/channels/pixel-forge", Ct))!.Videos.Items.Single(v => v.Id == video.Id);

        Assert.Equal(("Gaming", "pixel-forge"), (card.Category, card.Channel.Slug));
        Assert.Equal(new EditionOnSale("Digital", 9.99m, 100), card.CheapestEdition);
        Assert.Equal(new EditionOnSale("Dvd", 20m, 7), card.ScarcestEdition);
        Assert.Equal(card, onItsChannel);
    }

    [Fact]
    public async Task A_video_with_nothing_on_sale_has_no_edition_on_its_card()
    {
        var (endedAndSoldOut, neverSold) = ((await SeededAsync("Gaming"))[7].Id, (await SeededAsync("Food"))[1].Id);
        await SellAsync(endedAndSoldOut, "Dvd", 20m, copiesLeft: 4, ended: true);
        await SellAsync(endedAndSoldOut, "Digital", 5m, copiesLeft: 0);
        using var client = factory.CreateClient();

        var cards = (await ListAsync(client, "?pageSize=100")).Items.ToDictionary(v => v.Id);
        using var json = JsonDocument.Parse(await client.GetStringAsync("/videos?pageSize=100", Ct));

        Assert.Equal((null, null), (cards[endedAndSoldOut].CheapestEdition, cards[endedAndSoldOut].ScarcestEdition));
        Assert.Equal((null, null), (cards[neverSold].CheapestEdition, cards[neverSold].ScarcestEdition));
        // The fields are there, as null: a client tells "nothing on sale" from an older Catalog that sends no field.
        var raw = json.RootElement.GetProperty("items").EnumerateArray().Single(v => v.GetProperty("id").GetGuid() == endedAndSoldOut);
        Assert.Equal(JsonValueKind.Null, raw.GetProperty("cheapestEdition").ValueKind);
        Assert.Equal(JsonValueKind.Null, raw.GetProperty("scarcestEdition").ValueKind);
    }

    [Fact]
    public async Task A_channels_on_sale_tab_filters()
    {
        var other = await SeededAsync("Other");
        await SellAsync(other[0].Id, "Dvd", 12m, copiesLeft: 3);
        await SellAsync(other[1].Id, "Dvd", 12m, copiesLeft: 3, ended: true);
        using var client = factory.CreateClient();

        // The whole channel first, so a cache key without onSale would answer the second call with this page.
        var everything = (await client.GetFromJsonAsync<ChannelPage>("/channels/night-garden", Ct))!;
        var onSale = (await client.GetFromJsonAsync<ChannelPage>("/channels/night-garden?onSale=true", Ct))!;
        var badValue = await client.GetAsync("/channels/night-garden?onSale=maybe", Ct);

        Assert.Equal(8, everything.Videos.Total);
        Assert.Equal([other[0].Id], onSale.Videos.Items.Select(v => v.Id));
        Assert.Equal(1, onSale.Videos.Total);
        await ProblemAssert.ValidationAsync(badValue, "onSale");
    }

    [Fact]
    public async Task Filters_combine()
    {
        var education = await SeededAsync("Education");
        var (match, digital, plenty, nothing) = (education[0], education[1].Id, education[2].Id, education[3].Id);
        await SellAsync(match.Id, "Dvd", 20m, copiesLeft: 5);
        await SellAsync(digital, "Digital", 20m, copiesLeft: 5);
        await SellAsync(plenty, "Dvd", 20m, copiesLeft: 50);
        await SellAsync((await SeededAsync("Food"))[0].Id, "Dvd", 20m, copiesLeft: 5);
        using var client = factory.CreateClient();
        const string Combined = "?category=Education&format=Dvd&copiesLeftUnder=10";
        var word = Uri.EscapeDataString(match.Title.Split(' ')[0]);

        // Only Education's first video is a DVD on sale with fewer than 10 copies. This class's other tests sell no Education video,
        // and no test sends an event for a seeded id through the shared broker, which every app in the assembly reads.
        foreach (var query in new[] { Combined, Combined + "&onSale=true", Combined + "&sort=new", Combined + "&sort=scarce", Combined + $"&q={word}" })
        {
            var page = await ListAsync(client, query);
            Assert.Equal([match.Id], page.Items.Select(v => v.Id));
            Assert.Equal(1, page.Total);
        }

        var onSaleInEducation = await ListAsync(client, "?category=Education&onSale=true");
        Assert.Equal([match.Id, digital, plenty], onSaleInEducation.Items.Select(v => v.Id));
        Assert.DoesNotContain(nothing, onSaleInEducation.Items.Select(v => v.Id));
        Assert.Empty((await ListAsync(client, Combined + "&q=xyzzy")).Items);
    }

    [Theory]
    [InlineData("category=Cooking", "category")]
    [InlineData("category=food", "category")]
    [InlineData("format=Bluray", "format")]
    [InlineData("sort=popular", "sort")]
    [InlineData("onSale=yes", "onSale")]
    [InlineData("copiesLeftUnder=0", "copiesLeftUnder")]
    [InlineData("copiesLeftUnder=10001", "copiesLeftUnder")]
    [InlineData("copiesLeftUnder=ten", "copiesLeftUnder")]
    public async Task A_filter_value_outside_its_range_is_a_validation_problem(string query, string field)
    {
        using var client = factory.CreateClient();

        await ProblemAssert.ValidationAsync(await client.GetAsync($"/videos?{query}", Ct), field);
    }

    [Theory]
    [InlineData("/videos?page=abc", "page")]
    [InlineData("/videos?page=", "page")]
    [InlineData("/videos?page=2.0", "page")]
    [InlineData("/videos?page=99999999999", "page")]
    [InlineData("/videos?pageSize=ten", "pageSize")]
    [InlineData("/channels/orbital-kitchen?page=abc", "page")]
    [InlineData("/channels/orbital-kitchen?pageSize=", "pageSize")]
    public async Task A_page_that_is_not_a_whole_number_is_a_validation_problem(string path, string field)
    {
        using var client = factory.CreateClient();

        await ProblemAssert.ValidationAsync(await client.GetAsync(path, Ct), field);
    }

    /// <summary>What the framework's <c>int</c> binding accepted before paging was parsed here: a sign, spaces, leading zeros.</summary>
    [Theory]
    [InlineData("/videos", 1, 20)]
    [InlineData("/videos?page=%2B2&pageSize=%205", 2, 5)]
    [InlineData("/videos?page=02&pageSize=5%20", 2, 5)]
    [InlineData("/channels/orbital-kitchen?page=%202&pageSize=%2B3", 2, 3)]
    public async Task Paging_takes_the_values_it_took_before(string path, int page, int pageSize)
    {
        using var client = factory.CreateClient();

        using var json = JsonDocument.Parse(await client.GetStringAsync(path, Ct));

        var paged = json.RootElement.TryGetProperty("videos", out var videos) ? videos : json.RootElement;
        Assert.Equal((page, pageSize), (paged.GetProperty("page").GetInt32(), paged.GetProperty("pageSize").GetInt32()));
    }

    [Theory]
    [InlineData(1)]
    [InlineData(10_000)]
    public async Task Copies_left_under_takes_1_to_10000(int value)
    {
        using var client = factory.CreateClient();

        var response = await client.GetAsync($"/videos?copiesLeftUnder={value}", Ct);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
    }

    /// <summary>The seeded videos of one category, newest first.</summary>
    private async Task<VideoSummary[]> SeededAsync(string category)
    {
        using var client = factory.CreateClient();
        return [.. (await ListAsync(client, $"?category={Uri.EscapeDataString(category)}&pageSize=100")).Items];
    }

    private static async Task<PagedResult<VideoSummary>> ListAsync(HttpClient client, string query) =>
        (await client.GetFromJsonAsync<PagedResult<VideoSummary>>($"/videos{query}", Ct))!;

    /// <summary>The ids of <paramref name="ids"/> that the answer holds, in the answer's order.</summary>
    private static Guid[] Mine(PagedResult<VideoSummary> page, params Guid[] ids) =>
        [.. page.Items.Select(v => v.Id).Where(ids.Contains)];

    private Task<Guid> SellAsync(Guid videoId, string format, decimal price, int copiesLeft, bool ended = false) =>
        EditionSales.StoreAsync(factory, videoId, format, price, copiesLeft, ended);
}
