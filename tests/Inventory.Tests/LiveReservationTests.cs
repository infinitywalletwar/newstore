using System.Net.Http.Json;
using System.Text.Json;

using Microsoft.Extensions.DependencyInjection;

namespace NewStore.Inventory.Tests;

/// <summary>
/// <c>GET /editions/{editionId}/reservations?buyerId=</c>: the reservation a buyer holds on an edition, for Orders when a Buy's
/// answer was lost and Orders never recorded the reservation (finding P5). A 200 means live now by Inventory's clock. The
/// fixture's sweeper never runs, so a test can see a reservation that is past its deadline and not yet expired. The clock is
/// shared by the class, so each test works on its own edition and moves time forward only.
/// </summary>
public sealed class LiveReservationTests(NoSweepFixture fixture) : IClassFixture<NoSweepFixture>
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public async Task The_reservation_a_buyer_holds_is_found_by_edition_and_buyer()
    {
        using var client = fixture.CreateClient();
        var edition = await client.CreateEditionAsync(copies: 3);
        var reserved = await client.ReserveOkAsync(edition.Id);

        var found = await FindOkAsync(client, edition.Id, reserved.BuyerId);

        Assert.Equal(reserved.Id, found.Id);
        Assert.Equal("Pending", found.Status);
        Assert.Equal(reserved.ReservedAt + TimeSpan.FromMinutes(10), found.ExpiresAt);
        Assert.Equal((edition.VideoId, edition.Format, edition.Price), (found.VideoId, found.Format, found.Price));
        Assert.Null(found.CopyNumber);
    }

    [Fact]
    public async Task A_held_and_a_confirmed_reservation_are_found_with_their_status()
    {
        using var client = fixture.CreateClient();
        var edition = await client.CreateEditionAsync(copies: 3);
        var reserved = await client.ReserveOkAsync(edition.Id);

        // The hold begins two minutes after the reserve, so a deadline counted from the reserve would show.
        fixture.Clock.Advance(TimeSpan.FromMinutes(2));
        var heldAt = fixture.Clock.GetUtcNowToMicrosecond();
        await client.HoldOkAsync(reserved.Id);
        var held = await FindOkAsync(client, edition.Id, reserved.BuyerId);

        Assert.Equal(reserved.Id, held.Id);
        Assert.Equal("Held", held.Status);
        Assert.Equal(heldAt + TimeSpan.FromMinutes(45), held.ExpiresAt);
        Assert.Null(held.CopyNumber);

        Assert.Equal(HttpStatusCode.OK, (await client.ConfirmAsync(reserved.Id)).StatusCode);
        // Confirmed is final: the clock judges only Pending and Held, so a confirmed copy is found after the hold's deadline.
        fixture.Clock.Advance(TimeSpan.FromMinutes(45) + TimeSpan.FromSeconds(1));
        var confirmed = await FindOkAsync(client, edition.Id, reserved.BuyerId);

        Assert.Equal(reserved.Id, confirmed.Id);
        Assert.Equal("Confirmed", confirmed.Status);
        Assert.Equal(1, confirmed.CopyNumber);
    }

    [Fact]
    public async Task An_overdue_reservation_the_sweep_has_not_reached_is_404()
    {
        using var client = fixture.CreateClient();
        var edition = await client.CreateEditionAsync(copies: 3);
        var pending = await client.ReserveOkAsync(edition.Id);
        var held = await client.HoldOkAsync((await client.ReserveOkAsync(edition.Id)).Id);

        // The deadline's own instant is already overdue, as hold and confirm judge it (ExpiresAt <= now). The clock has not
        // moved since the reserves and the hold, and it moves in whole microseconds, so it lands on each deadline exactly.
        fixture.Clock.Advance(TimeSpan.FromMinutes(10));
        Assert.Equal(pending.ExpiresAt, fixture.Clock.GetUtcNowToMicrosecond());
        var response = await client.FindReservationAsync(edition.Id, pending.BuyerId);
        Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
        Assert.Equal("urn:newstore:problem:not-found", (await response.ReadProblemAsync()).Type);
        Assert.Equal(HttpStatusCode.OK, (await client.FindReservationAsync(edition.Id, held.BuyerId)).StatusCode);

        fixture.Clock.Advance(TimeSpan.FromMinutes(35));
        Assert.Equal(held.ExpiresAt, fixture.Clock.GetUtcNowToMicrosecond());
        Assert.Equal(HttpStatusCode.NotFound, (await client.FindReservationAsync(edition.Id, held.BuyerId)).StatusCode);

        // Past the deadline, not only on it: "ExpiresAt == now" in place of "<=" would pass the lookups above.
        fixture.Clock.Advance(TimeSpan.FromSeconds(1));
        Assert.Equal(HttpStatusCode.NotFound, (await client.FindReservationAsync(edition.Id, pending.BuyerId)).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await client.FindReservationAsync(edition.Id, held.BuyerId)).StatusCode);

        // The reads changed nothing: both rows are as they were and both copies are still off the shelf, for the sweep to return.
        Assert.Equal("Pending", (await client.GetReservationAsync(pending.Id)).Status);
        Assert.Equal("Held", (await client.GetReservationAsync(held.Id)).Status);
        Assert.Equal(1, (await client.GetEditionAsync(edition.Id)).CopiesLeft);
    }

    [Fact]
    public async Task An_expired_and_a_released_reservation_are_404()
    {
        using var client = fixture.CreateClient();
        var edition = await client.CreateEditionAsync(copies: 3);
        var expired = await client.ReserveOkAsync(edition.Id);
        var released = await client.ReserveOkAsync(edition.Id);
        Assert.Equal(HttpStatusCode.NoContent, (await client.ReleaseAsync(released.Id)).StatusCode);

        fixture.Clock.Advance(TimeSpan.FromMinutes(10) + TimeSpan.FromSeconds(1));
        await SweepAsync();
        Assert.Equal("Expired", (await client.GetReservationAsync(expired.Id)).Status);

        Assert.Equal(HttpStatusCode.NotFound, (await client.FindReservationAsync(edition.Id, expired.BuyerId)).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await client.FindReservationAsync(edition.Id, released.BuyerId)).StatusCode);

        // Both buyers reserve again: the lookup finds the new reservation, never the old row beside it.
        foreach (var earlier in new[] { expired, released })
        {
            var again = await client.ReserveOkAsync(edition.Id, earlier.BuyerId);
            var found = await FindOkAsync(client, edition.Id, earlier.BuyerId);
            Assert.Equal((again.Id, "Pending"), (found.Id, found.Status));
        }
    }

    [Fact]
    public async Task Another_buyer_and_another_edition_are_404()
    {
        using var client = fixture.CreateClient();
        var edition = await client.CreateEditionAsync(copies: 3);
        var otherEdition = await client.CreateEditionAsync(copies: 3);
        var reserved = await client.ReserveOkAsync(edition.Id);

        Assert.Equal(HttpStatusCode.NotFound, (await client.FindReservationAsync(edition.Id, Guid.NewGuid())).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await client.FindReservationAsync(otherEdition.Id, reserved.BuyerId)).StatusCode);
    }

    [Fact]
    public async Task Only_the_orders_client_may_ask()
    {
        using var client = fixture.CreateClient();
        var edition = await client.CreateEditionAsync(copies: 3);
        var reserved = await client.ReserveOkAsync(edition.Id);
        var url = $"/editions/{edition.Id}/reservations?buyerId={reserved.BuyerId}";
        var tokens = new (string? Token, HttpStatusCode Expected)[]
        {
            (null, HttpStatusCode.Unauthorized),
            // The buyer's own token too: a user asks Orders, and Orders asks Inventory.
            (TestTokens.User(reserved.BuyerId, "inventory"), HttpStatusCode.Forbidden),
            (TestTokens.Client("inventory", "inventory"), HttpStatusCode.Forbidden),
        };

        foreach (var (token, expected) in tokens)
        {
            using var request = new HttpRequestMessage(HttpMethod.Get, url);
            if (token is not null)
            {
                request.Headers.Authorization = new("Bearer", token);
            }

            var response = await client.SendAsync(request, Ct);
            Assert.True(expected == response.StatusCode, $"{token ?? "no token"}: expected {expected}, got {response.StatusCode}");
        }
    }

    [Fact]
    public async Task A_missing_buyer_is_400()
    {
        using var client = fixture.CreateClient();
        var edition = await client.CreateEditionAsync(copies: 3);

        foreach (var buyerId in new Guid?[] { null, Guid.Empty })
        {
            var response = await client.FindReservationAsync(edition.Id, buyerId);

            Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
            Assert.Equal("urn:newstore:problem:validation", (await response.ReadProblemAsync()).Type);
            using var body = JsonDocument.Parse(await response.Content.ReadAsStringAsync(Ct));
            Assert.True(body.RootElement.GetProperty("errors").TryGetProperty("buyerId", out _));
        }

        // Not a GUID: the framework's 400, not the handler's. Binding fails before the handler runs, so the problem has the
        // framework's type, not urn:newstore:problem:validation. Accepted here, as for GET /me/editions?videoId=: the only caller
        // is Orders, which sends a Guid it holds.
        using var notAGuid = new HttpRequestMessage(HttpMethod.Get, $"/editions/{edition.Id}/reservations?buyerId=abc")
        {
            Headers = { Authorization = new("Bearer", TestTokens.Client("orders", "inventory")) },
        };
        var malformed = await client.SendAsync(notAGuid, Ct);
        Assert.Equal(HttpStatusCode.BadRequest, malformed.StatusCode);
        Assert.Equal("application/problem+json", malformed.Content.Headers.ContentType?.MediaType);
    }

    private static async Task<ReservationDto> FindOkAsync(HttpClient client, Guid editionId, Guid buyerId)
    {
        var response = await client.FindReservationAsync(editionId, buyerId);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        return (await response.Content.ReadFromJsonAsync<ReservationDto>(Ct))!;
    }

    private async Task SweepAsync()
    {
        await using var scope = fixture.Services.CreateAsyncScope();
        await scope.ServiceProvider.GetRequiredService<ReservationService>().SweepAsync(fixture.Clock.GetUtcNowToMicrosecond(), Ct);
    }
}
