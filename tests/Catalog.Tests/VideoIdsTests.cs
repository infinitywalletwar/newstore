using System.Net.Http.Json;

using NewStore.Catalog.Videos;

namespace NewStore.Catalog.Tests;

/// <summary>
/// <c>GET /videos?ids=</c>: the cards of videos another service chose (the subscriptions feed), in its order, with what is
/// not public left out by Catalog.
/// </summary>
public sealed class VideoIdsTests(SeededCatalogAppFactory factory) : IClassFixture<SeededCatalogAppFactory>
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public async Task Ids_come_back_in_the_order_asked()
    {
        using var client = factory.CreateClient();
        var newest = (await ListAsync(client, "?pageSize=5")).Items.Select(v => v.Id).ToArray();
        Guid[] asked = [newest[3], newest[0], newest[4], newest[1]];

        // page and sort do not apply to a list of ids; scarce would otherwise leave out every video with nothing on sale.
        var page = await ListAsync(client, $"?ids={string.Join(',', asked)}&page=3&sort=scarce");

        Assert.Equal(asked, page.Items.Select(v => v.Id));
        Assert.Equal((1, 4), (page.Page, page.Total));
    }

    [Fact]
    public async Task A_draft_and_an_unknown_id_are_left_out()
    {
        using var client = factory.CreateClient();
        var newest = (await ListAsync(client, "?pageSize=2")).Items.Select(v => v.Id).ToArray();
        var draft = await (await Studio.OpenAsync(factory)).AddVideoAsync("Not public yet");

        var page = await ListAsync(client, $"?ids={newest[1]},{draft.Id},{Guid.NewGuid()},{newest[0]}");

        Assert.Equal([newest[1], newest[0]], page.Items.Select(v => v.Id));
        Assert.Equal(2, page.Total);
    }

    [Fact]
    public async Task Fifty_one_ids_is_a_validation_problem()
    {
        using var client = factory.CreateClient();
        var newest = (await ListAsync(client, "?pageSize=1")).Items.Single().Id;
        Guid[] fifty = [newest, .. Enumerable.Range(0, VideoFilter.MaxIds - 1).Select(_ => Guid.NewGuid())];

        var tooMany = await client.GetAsync($"/videos?ids={string.Join(',', fifty.Append(Guid.NewGuid()))}", Ct);
        var atTheLimit = await ListAsync(client, $"?ids={string.Join(',', fifty)}");

        await ProblemAssert.ValidationAsync(tooMany, "ids");
        Assert.Equal([newest], atTheLimit.Items.Select(v => v.Id));
    }

    [Fact]
    public async Task A_value_that_is_not_an_id_is_a_validation_problem()
    {
        using var client = factory.CreateClient();
        var newest = (await ListAsync(client, "?pageSize=1")).Items.Single().Id;

        var response = await client.GetAsync($"/videos?ids={newest},not-an-id", Ct);

        await ProblemAssert.ValidationAsync(response, "ids");
    }

    [Fact]
    public async Task No_ids_is_an_empty_page()
    {
        using var client = factory.CreateClient();

        // What the web app sends for an empty feed: the parameter with nothing in it. It is not "no filter".
        var page = await ListAsync(client, "?ids=");

        Assert.Empty(page.Items);
        Assert.Equal(0, page.Total);
    }

    private static async Task<PagedResult<VideoSummary>> ListAsync(HttpClient client, string query) =>
        (await client.GetFromJsonAsync<PagedResult<VideoSummary>>($"/videos{query}", Ct))!;
}
