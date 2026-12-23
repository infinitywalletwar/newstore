using System.Text.Json;

using Microsoft.Extensions.DependencyInjection;

namespace NewStore.Inventory.Tests;

/// <summary>
/// <c>GET /me/editions</c>: every edition the caller created, with its figures. The background sweeper never runs here
/// (<see cref="NoSweepFixture"/>), so a reservation expires only when a test calls the sweep. Each test uses its own creator;
/// the clock is shared by the class and only moves forward.
/// </summary>
public sealed class MyEditionsTests(NoSweepFixture fixture) : IClassFixture<NoSweepFixture>
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public async Task Lists_only_the_callers_editions()
    {
        using var client = fixture.CreateClient();
        var creator = Guid.NewGuid();
        var stranger = Guid.NewGuid();
        var first = await client.CreateEditionAsync(creatorId: creator);
        var second = await client.CreateEditionAsync(creatorId: creator);
        var theirs = await client.CreateEditionAsync(creatorId: stranger);

        var mine = await client.GetMyEditionsAsync(creator);
        var other = await client.GetMyEditionsAsync(stranger);

        Assert.Equal(new[] { first.Id, second.Id }.Order(), mine.Editions.Select(e => e.Id).Order());
        Assert.Equal([theirs.Id], other.Editions.Select(e => e.Id));
    }

    [Fact]
    public async Task A_creator_without_editions_gets_an_empty_list_and_zero_totals()
    {
        using var client = fixture.CreateClient();

        var mine = await client.GetMyEditionsAsync(Guid.NewGuid());

        Assert.Empty(mine.Editions);
        Assert.Equal(new MyEditionsTotalsDto(0, 0m), mine.Totals);
    }

    [Fact]
    public async Task Newest_edition_comes_first()
    {
        using var client = fixture.CreateClient();
        var creator = Guid.NewGuid();
        var oldest = await client.CreateEditionAsync(creatorId: creator);
        fixture.Clock.Advance(TimeSpan.FromSeconds(1));
        var middle = await client.CreateEditionAsync(creatorId: creator);
        fixture.Clock.Advance(TimeSpan.FromSeconds(1));
        var newest = await client.CreateEditionAsync(creatorId: creator);

        var mine = await client.GetMyEditionsAsync(creator);

        Assert.Equal([newest.Id, middle.Id, oldest.Id], mine.Editions.Select(e => e.Id));
    }

    [Fact]
    public async Task VideoId_keeps_the_editions_of_one_video()
    {
        using var client = fixture.CreateClient();
        var creator = Guid.NewGuid();
        var video = Guid.NewGuid();
        var dvd = await client.CreateEditionAsync(creatorId: creator, videoId: video);
        var digital = await client.CreateEditionAsync(creatorId: creator, videoId: video);
        await client.CreateEditionAsync(creatorId: creator);
        var someoneElses = await client.CreateEditionAsync();

        var ofVideo = await client.GetMyEditionsAsync(creator, video);
        var ofTheirVideo = await client.GetMyEditionsAsync(creator, someoneElses.VideoId);

        Assert.Equal(new[] { dvd.Id, digital.Id }.Order(), ofVideo.Editions.Select(e => e.Id).Order());
        Assert.Empty(ofTheirVideo.Editions);
    }

    [Fact]
    public async Task A_new_edition_is_on_sale_and_can_still_change()
    {
        using var client = fixture.CreateClient();
        var edition = await client.CreateEditionAsync(copies: 10);

        var mine = await client.GetMyEditionAsync(edition.CreatorId, edition.Id);

        Assert.Equal(
            new MyEditionDto(
                edition.Id, edition.VideoId, "Digital", 9.99m, CopiesTotal: 10, CopiesLeft: 10, CopiesHeld: 0, CopiesSold: 0,
                Revenue: 0m, "OnSale", CanChange: true, fixture.Clock.GetUtcNowToMicrosecond(), LockedAt: null, EndedAt: null),
            mine);
    }

    [Fact]
    public async Task A_reservation_holds_a_copy_and_sells_nothing()
    {
        using var client = fixture.CreateClient();
        var edition = await client.CreateEditionAsync(copies: 10);

        var reservation = await client.ReserveOkAsync(edition.Id);
        var reserved = await client.GetMyEditionAsync(edition.CreatorId, edition.Id);
        await client.HoldOkAsync(reservation.Id);
        var held = await client.GetMyEditionAsync(edition.CreatorId, edition.Id);

        foreach (var figures in new[] { reserved, held })
        {
            Assert.Equal((9, 1, 0, 0m), (figures.CopiesLeft, figures.CopiesHeld, figures.CopiesSold, figures.Revenue));
            Assert.Equal("OnSale", figures.State);
            // E-2: the first reservation fixes the price and the copies.
            Assert.False(figures.CanChange);
            Assert.Equal(reservation.ReservedAt, figures.LockedAt);
        }
    }

    [Fact]
    public async Task A_confirmed_copy_is_sold_and_adds_its_price_to_the_revenue()
    {
        using var client = fixture.CreateClient();
        var creator = Guid.NewGuid();
        var edition = await client.CreateEditionAsync(copies: 3, creatorId: creator);
        var other = await client.CreateEditionAsync(copies: 3, creatorId: creator);

        await SellAsync(client, edition.Id);
        await SellAsync(client, edition.Id);
        await SellAsync(client, other.Id);
        var mine = await client.GetMyEditionsAsync(creator);

        var figures = Assert.Single(mine.Editions, e => e.Id == edition.Id);
        Assert.Equal((1, 0, 2, 19.98m), (figures.CopiesLeft, figures.CopiesHeld, figures.CopiesSold, figures.Revenue));
        Assert.Equal(new MyEditionsTotalsDto(CopiesSold: 3, Revenue: 29.97m), mine.Totals);
    }

    [Fact]
    public async Task The_last_copy_taken_makes_the_edition_sold_out()
    {
        using var client = fixture.CreateClient();
        var edition = await client.CreateEditionAsync(copies: 1);

        await client.ReserveOkAsync(edition.Id);
        var mine = await client.GetMyEditionAsync(edition.CreatorId, edition.Id);

        Assert.Equal("SoldOut", mine.State);
        Assert.Equal((0, 1, 0), (mine.CopiesLeft, mine.CopiesHeld, mine.CopiesSold));
    }

    [Fact]
    public async Task An_expired_reservation_gives_its_copy_back_and_a_late_payment_sells_nothing()
    {
        using var client = fixture.CreateClient();
        var edition = await client.CreateEditionAsync(copies: 10);
        var reservation = await client.ReserveOkAsync(edition.Id);

        fixture.Clock.Advance(TimeSpan.FromMinutes(11));
        await SweepAsync();
        // The payment that arrives after the reservation ran out: Inventory refuses the confirm, and Orders refunds the buyer.
        var lateConfirm = await client.ConfirmAsync(reservation.Id);
        var mine = await client.GetMyEditionAsync(edition.CreatorId, edition.Id);

        Assert.Equal(HttpStatusCode.Conflict, lateConfirm.StatusCode);
        Assert.Equal((10, 0, 0, 0m), (mine.CopiesLeft, mine.CopiesHeld, mine.CopiesSold, mine.Revenue));
        Assert.Equal("OnSale", mine.State);
        // The lock stays: a copy was reserved once (E-2).
        Assert.False(mine.CanChange);
    }

    [Fact]
    public async Task A_sold_copy_cannot_be_given_back()
    {
        using var client = fixture.CreateClient();
        var edition = await client.CreateEditionAsync(copies: 10);
        var reservation = await SellAsync(client, edition.Id);

        var release = await client.ReleaseAsync(reservation);
        var mine = await client.GetMyEditionAsync(edition.CreatorId, edition.Id);

        Assert.Equal(HttpStatusCode.Conflict, release.StatusCode);
        Assert.Equal("urn:newstore:problem:reservation-confirmed", (await release.ReadProblemAsync()).Type);
        Assert.Equal((9, 1, 9.99m), (mine.CopiesLeft, mine.CopiesSold, mine.Revenue));
    }

    [Fact]
    public async Task An_ended_sale_keeps_its_sold_and_held_copies()
    {
        using var client = fixture.CreateClient();
        var edition = await client.CreateEditionAsync(copies: 5);
        await SellAsync(client, edition.Id);
        var pending = await client.ReserveOkAsync(edition.Id);

        var endSale = await client.EndSaleAsync(edition.Id);
        var ended = await client.GetMyEditionAsync(edition.CreatorId, edition.Id);
        // A reservation made before the end still confirms (ADR 0010).
        Assert.Equal(HttpStatusCode.OK, (await client.ConfirmAsync(pending.Id)).StatusCode);
        var afterConfirm = await client.GetMyEditionAsync(edition.CreatorId, edition.Id);

        Assert.Equal(HttpStatusCode.OK, endSale.StatusCode);
        Assert.Equal("SaleEnded", ended.State);
        Assert.Equal(fixture.Clock.GetUtcNowToMicrosecond(), ended.EndedAt);
        Assert.False(ended.CanChange);
        Assert.Equal((0, 1, 1, 9.99m), (ended.CopiesLeft, ended.CopiesHeld, ended.CopiesSold, ended.Revenue));
        Assert.Equal((0, 0, 2, 19.98m), (afterConfirm.CopiesLeft, afterConfirm.CopiesHeld, afterConfirm.CopiesSold, afterConfirm.Revenue));
    }

    [Fact]
    public async Task Without_a_token_is_401()
    {
        using var client = fixture.CreateClient();

        var response = await client.GetAsync("/me/editions", Ct);

        Assert.Equal(HttpStatusCode.Unauthorized, response.StatusCode);
    }

    [Fact]
    public async Task A_service_token_is_403()
    {
        using var client = fixture.CreateClient().WithBearer(TestTokens.Client("orders", "inventory"));

        var response = await client.GetAsync("/me/editions", Ct);

        Assert.Equal(HttpStatusCode.Forbidden, response.StatusCode);
    }

    [Fact]
    public async Task A_videoId_that_is_not_a_guid_is_400()
    {
        using var client = fixture.CreateClient();

        var response = await client.SendAsUserAsync(Guid.NewGuid(), HttpMethod.Get, "/me/editions?videoId=nope");

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        Assert.Equal("application/problem+json", response.Content.Headers.ContentType?.MediaType);
    }

    [Fact]
    public async Task OpenApi_says_what_sold_means()
    {
        using var client = fixture.CreateClient();

        using var document = JsonDocument.Parse(await client.GetStringAsync("/openapi/v1.json", Ct));

        var response = document.RootElement.GetProperty("paths").GetProperty("/me/editions").GetProperty("get")
            .GetProperty("responses").GetProperty("200").GetProperty("content").GetProperty("application/json")
            .GetProperty("schema").GetProperty("$ref").GetString()!;
        var schemas = document.RootElement.GetProperty("components").GetProperty("schemas");
        var editions = schemas.GetProperty(response.Split('/')[^1]).GetProperty("properties").GetProperty("editions")
            .GetProperty("items").GetProperty("$ref").GetString()!;
        var sold = schemas.GetProperty(editions.Split('/')[^1]).GetProperty("properties").GetProperty("copiesSold");
        Assert.Contains("confirmed", sold.GetProperty("description").GetString(), StringComparison.Ordinal);
    }

    /// <summary>Reserves and confirms a copy, as Orders does once the payment succeeded. Returns the reservation id.</summary>
    private static async Task<Guid> SellAsync(HttpClient client, Guid editionId)
    {
        var reservation = await client.ReserveOkAsync(editionId);
        Assert.Equal(HttpStatusCode.OK, (await client.ConfirmAsync(reservation.Id)).StatusCode);
        return reservation.Id;
    }

    private async Task SweepAsync()
    {
        await using var scope = fixture.Services.CreateAsyncScope();
        await scope.ServiceProvider.GetRequiredService<ReservationService>().SweepAsync(fixture.Clock.GetUtcNowToMicrosecond(), Ct);
    }
}
