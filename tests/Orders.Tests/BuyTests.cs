using System.Net.Http.Json;
using System.Text.Json;

using Microsoft.EntityFrameworkCore;

using NewStore.Orders.Orders;

namespace NewStore.Orders.Tests;

[Collection("orders")]
public class BuyTests
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private readonly OrdersFixture _fixture;

    public BuyTests(OrdersFixture fixture)
    {
        _fixture = fixture;
        fixture.Reset();
    }

    private async Task<HttpResponseMessage> BuyAsync(Guid buyer, Guid editionId)
    {
        using var client = _fixture.BuyerClient(buyer);
        return await client.PostAsJsonAsync("/orders", new { editionId }, Ct);
    }

    private Task<int> CountOrdersAsync(Guid buyer) =>
        _fixture.QueryAsync(db => db.Orders.CountAsync(o => o.BuyerId == buyer, Ct));

    private static async Task<string> TypeOfAsync(HttpResponseMessage response) =>
        (await response.Content.ReadFromJsonAsync<JsonElement>(Ct)).GetProperty("type").GetString()!;

    /// <summary>Inventory's answer to a reserve when the buyer already holds a reservation of the edition under another id.</summary>
    private static HttpResponseMessage AlreadyHolding() =>
        StubReplies.Problem(HttpStatusCode.Conflict, "already-holding", "This buyer already holds a copy of this edition.");

    [Fact]
    public async Task Buy_reserves_and_returns_the_order()
    {
        var buyer = Guid.NewGuid();
        var edition = Guid.NewGuid();

        var response = await BuyAsync(buyer, edition);

        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
        var order = (await response.Content.ReadFromJsonAsync<OrderResponse>(Ct))!;
        Assert.Equal(edition, order.EditionId);
        Assert.Equal("Reserved", order.Status);
        Assert.Equal(9.99m, order.Price);
        Assert.Equal(InventoryStub.VideoId, order.VideoId);
        Assert.Equal("Hd", order.Format);

        // The response shows what is stored: the row has the same deadline, and it came from Inventory unchanged.
        var stored = await _fixture.GetOrderAsync(order.Id);
        Assert.Equal(stored.ReservedUntil, order.ReservedUntil);
        Assert.Equal(buyer, stored.BuyerId);
        Assert.Equal(OrderStatus.Reserved, stored.Status);
        var reserve = Assert.Single(_fixture.Inventory.ReservesFor(edition));
        Assert.Equal(stored.ReservationId, StubReplies.Body(reserve).GetProperty("reservationId").GetGuid());
        Assert.Equal(buyer, StubReplies.Body(reserve).GetProperty("buyerId").GetGuid());
    }

    [Fact]
    public async Task Buy_when_sold_out_returns_409_and_keeps_no_order()
    {
        var buyer = Guid.NewGuid();
        _fixture.Inventory.Reserve = _ => StubReplies.Problem(HttpStatusCode.Conflict, "sold-out", "Every copy of this edition is taken.");

        var response = await BuyAsync(buyer, Guid.NewGuid());

        Assert.Equal(HttpStatusCode.Conflict, response.StatusCode);
        var problem = await response.Content.ReadFromJsonAsync<JsonElement>(Ct);
        Assert.Equal("urn:newstore:problem:sold-out", problem.GetProperty("type").GetString());
        Assert.Equal(0, await CountOrdersAsync(buyer));
    }

    [Fact]
    public async Task Buying_an_edition_you_own_returns_409()
    {
        var buyer = Guid.NewGuid();
        _fixture.Inventory.Reserve = _ => StubReplies.Problem(HttpStatusCode.Conflict, "already-holding");

        var response = await BuyAsync(buyer, Guid.NewGuid());

        Assert.Equal(HttpStatusCode.Conflict, response.StatusCode);
        Assert.Equal("urn:newstore:problem:already-holding",
            (await response.Content.ReadFromJsonAsync<JsonElement>(Ct)).GetProperty("type").GetString());
        Assert.Equal(0, await CountOrdersAsync(buyer));
    }

    [Fact]
    public async Task Buying_a_missing_edition_returns_404()
    {
        _fixture.Inventory.Reserve = _ => StubReplies.Problem(HttpStatusCode.NotFound, "not-found");

        var response = await BuyAsync(Guid.NewGuid(), Guid.NewGuid());

        Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
    }

    [Fact]
    public async Task Buy_retries_with_the_same_reservation_id_after_a_lost_reply()
    {
        var buyer = Guid.NewGuid();
        var edition = Guid.NewGuid();
        var original = _fixture.Inventory.Reserve;
        var calls = 0;
        // The first attempt gets a 503 (here Inventory did nothing; a lost 201 is the same to the caller), the retry gets the normal 201.
        _fixture.Inventory.Reserve = r => Interlocked.Increment(ref calls) == 1 ? StubReplies.Unavailable() : original(r);

        var response = await BuyAsync(buyer, edition);

        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
        var reserves = _fixture.Inventory.ReservesFor(edition);
        Assert.Equal(2, reserves.Count);
        Assert.Single(reserves.Select(r => StubReplies.Body(r).GetProperty("reservationId").GetGuid()).Distinct());
        Assert.Equal(1, await CountOrdersAsync(buyer));
    }

    [Fact]
    public async Task Buy_after_a_lost_reply_accepts_200_pending()
    {
        var buyer = Guid.NewGuid();
        var edition = Guid.NewGuid();
        var original = _fixture.Inventory.Reserve;
        // Inventory committed the first request but its 201 was lost; the retry with the same id is answered 200 Pending.
        _fixture.Inventory.Reserve = r =>
        {
            original(r);
            return original(r);
        };

        var response = await BuyAsync(buyer, edition);

        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
        Assert.Equal(1, await CountOrdersAsync(buyer));
    }

    [Theory]
    [InlineData("Expired", "reservation-expired")]
    [InlineData("Released", "reservation-released")]
    public async Task A_200_for_an_ended_reservation_is_a_409_and_keeps_no_order(string status, string slug)
    {
        var buyer = Guid.NewGuid();
        var original = _fixture.Inventory.Reserve;
        _fixture.Inventory.Reserve = r =>
        {
            var reply = original(r);
            var body = reply.Content.ReadFromJsonAsync<JsonElement>(Ct).GetAwaiter().GetResult();
            return StubReplies.Json(HttpStatusCode.OK, new
            {
                id = body.GetProperty("id").GetGuid(),
                videoId = InventoryStub.VideoId,
                format = "Hd",
                price = 9.99m,
                status,
                expiresAt = DateTimeOffset.UtcNow,
            });
        };

        var response = await BuyAsync(buyer, Guid.NewGuid());

        Assert.Equal(HttpStatusCode.Conflict, response.StatusCode);
        Assert.Equal($"urn:newstore:problem:{slug}",
            (await response.Content.ReadFromJsonAsync<JsonElement>(Ct)).GetProperty("type").GetString());
        Assert.Equal(0, await CountOrdersAsync(buyer));
    }

    [Fact]
    public async Task Buy_again_while_an_order_is_open_returns_that_order()
    {
        var buyer = Guid.NewGuid();
        var edition = Guid.NewGuid();
        var first = await _fixture.BuyAsync(buyer, edition);

        var response = await BuyAsync(buyer, edition);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal(first.Id, (await response.Content.ReadFromJsonAsync<OrderResponse>(Ct))!.Id);
        Assert.Single(_fixture.Inventory.ReservesFor(edition));
        Assert.Equal(1, await CountOrdersAsync(buyer));
    }

    [Fact]
    public async Task A_double_click_on_buy_gets_the_same_order_twice()
    {
        var buyer = Guid.NewGuid();
        var edition = Guid.NewGuid();
        var original = _fixture.Inventory.Reserve;
        var arrived = 0;
        var second = new TaskCompletionSource();
        // Inventory's unique (edition, buyer) index: the first reserve wins, the second is answered already-holding. The first waits
        // for the second to arrive, so both passed the open-order check with no order yet; the second's answer waits until the
        // first request has saved its order.
        _fixture.Inventory.Reserve = r =>
        {
            if (Interlocked.Increment(ref arrived) == 1)
            {
                Assert.True(second.Task.Wait(TimeSpan.FromSeconds(10)), "The second buy never reached Inventory.");
                return original(r);
            }

            second.SetResult();
            OrdersFixture.WaitAsync(async () => await CountOrdersAsync(buyer) == 1, "the first order is saved").GetAwaiter().GetResult();
            return StubReplies.Problem(HttpStatusCode.Conflict, "already-holding");
        };

        var replies = await Task.WhenAll(BuyAsync(buyer, edition), BuyAsync(buyer, edition));

        Assert.Equal([HttpStatusCode.OK, HttpStatusCode.Created], replies.Select(r => r.StatusCode).Order());
        var ids = await Task.WhenAll(replies.Select(async r => (await r.Content.ReadFromJsonAsync<OrderResponse>(Ct))!.Id));
        Assert.Single(ids.Distinct());
        Assert.Equal(1, await CountOrdersAsync(buyer));
    }

    [Fact]
    public async Task Buy_again_after_the_reservation_ran_out_reserves_again()
    {
        var buyer = Guid.NewGuid();
        var edition = Guid.NewGuid();
        var first = await _fixture.BuyAsync(buyer, edition);
        await _fixture.QueryAsync(async db =>
            await db.Orders.Where(o => o.Id == first.Id).ExecuteUpdateAsync(s => s.SetProperty(o => o.ReservedUntil, DateTimeOffset.UtcNow.AddMinutes(-1)), Ct));

        var response = await BuyAsync(buyer, edition);

        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
        Assert.NotEqual(first.Id, (await response.Content.ReadFromJsonAsync<OrderResponse>(Ct))!.Id);
        Assert.Equal(2, _fixture.Inventory.ReservesFor(edition).Count);
    }

    [Fact]
    public async Task Buy_needs_a_signed_in_buyer()
    {
        var before = _fixture.Inventory.Handler.Requests.Count;
        using var anonymous = _fixture.CreateClient();
        var noToken = await anonymous.PostAsJsonAsync("/orders", new { editionId = Guid.NewGuid() }, Ct);
        Assert.Equal(HttpStatusCode.Unauthorized, noToken.StatusCode);

        using var service = _fixture.CreateClient().WithBearer(TestTokens.Client("inventory", "orders"));
        var serviceToken = await service.PostAsJsonAsync("/orders", new { editionId = Guid.NewGuid() }, Ct);
        Assert.Equal(HttpStatusCode.Forbidden, serviceToken.StatusCode);

        // Neither request got as far as Inventory.
        Assert.Equal(before, _fixture.Inventory.Handler.Requests.Count);
    }

    [Fact]
    public async Task Buy_without_an_edition_is_400()
    {
        var response = await BuyAsync(Guid.NewGuid(), Guid.Empty);

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
    }

    [Theory]
    [InlineData(HttpStatusCode.TooManyRequests)]
    [InlineData(HttpStatusCode.RequestTimeout)]
    public async Task Inventory_answering_429_or_408_on_buy_is_503_with_retry_after(HttpStatusCode status)
    {
        var buyer = Guid.NewGuid();
        _fixture.Inventory.Reserve = _ => new HttpResponseMessage(status);

        var response = await BuyAsync(buyer, Guid.NewGuid());

        // After the pipeline's retries the buyer is told to try again, not shown a 500.
        Assert.Equal(HttpStatusCode.ServiceUnavailable, response.StatusCode);
        Assert.Equal(5, response.Headers.RetryAfter!.Delta!.Value.TotalSeconds);
        Assert.Equal(0, await CountOrdersAsync(buyer));
    }

    [Fact]
    public async Task Inventory_down_on_buy_is_503_with_retry_after()
    {
        var buyer = Guid.NewGuid();
        _fixture.Inventory.Reserve = _ => StubReplies.Unavailable();

        var response = await BuyAsync(buyer, Guid.NewGuid());

        Assert.Equal(HttpStatusCode.ServiceUnavailable, response.StatusCode);
        Assert.Equal(5, response.Headers.RetryAfter!.Delta!.Value.TotalSeconds);
        Assert.Equal("urn:newstore:problem:dependency-unavailable",
            (await response.Content.ReadFromJsonAsync<JsonElement>(Ct)).GetProperty("type").GetString());
        Assert.Equal(0, await CountOrdersAsync(buyer));
    }

    [Fact]
    public async Task A_buy_after_a_lost_reserve_gets_an_order_for_that_reservation()
    {
        var buyer = Guid.NewGuid();
        var edition = Guid.NewGuid();
        var expiresAt = InventoryStub.WholeMicrosecond(DateTimeOffset.UtcNow.AddMinutes(10));
        // Inventory commits the first reservation it sees, but its answer never reaches Orders (both tries of the pipeline get a
        // 503). Any other id of this buyer is refused: the (edition, buyer) index already holds a reservation.
        var held = Guid.Empty;
        _fixture.Inventory.Reserve = r =>
        {
            var id = StubReplies.Body(r).GetProperty("reservationId").GetGuid();
            if (held == Guid.Empty)
            {
                held = id;
            }

            return id == held ? StubReplies.Unavailable() : AlreadyHolding();
        };
        _fixture.Inventory.Live = _ => _fixture.Inventory.Found(held, "Pending", expiresAt);

        var lost = await BuyAsync(buyer, edition);

        Assert.Equal(HttpStatusCode.ServiceUnavailable, lost.StatusCode);
        Assert.Equal(5, lost.Headers.RetryAfter!.Delta!.Value.TotalSeconds);
        Assert.Equal(0, await CountOrdersAsync(buyer));

        // The buyer tries again, as the 503 said. This Buy has a new id, so Inventory answers already-holding; Orders asks which
        // reservation the buyer holds and goes on with it.
        var again = await BuyAsync(buyer, edition);

        Assert.Equal(HttpStatusCode.Created, again.StatusCode);
        var order = await _fixture.GetOrderAsync((await again.Content.ReadFromJsonAsync<OrderResponse>(Ct))!.Id);
        Assert.Equal(held, order.ReservationId);
        Assert.Equal(expiresAt, order.ReservedUntil);
        Assert.Equal(1, await CountOrdersAsync(buyer));
    }

    [Fact]
    public async Task A_buy_finds_a_reservation_orders_never_recorded()
    {
        var buyer = Guid.NewGuid();
        var edition = Guid.NewGuid();
        // What a crash between the reserve and the save, or a cancelled request, leaves behind: Inventory holds a Pending
        // reservation of this buyer, and Orders has no order for it.
        var orphan = Guid.CreateVersion7();
        _fixture.Inventory.Reserve = _ => AlreadyHolding();
        _fixture.Inventory.Live = _ => _fixture.Inventory.Found(orphan, "Pending", DateTimeOffset.UtcNow.AddMinutes(7));

        var response = await BuyAsync(buyer, edition);

        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
        var order = await _fixture.GetOrderAsync((await response.Content.ReadFromJsonAsync<OrderResponse>(Ct))!.Id);
        Assert.Equal(orphan, order.ReservationId);
        Assert.Equal(OrderStatus.Reserved, order.Status);
        Assert.Equal($"?buyerId={buyer}", Assert.Single(_fixture.Inventory.LookupsFor(edition)).RequestUri!.Query);
    }

    [Theory]
    [InlineData("Held")]
    [InlineData("Confirmed")]
    public async Task A_held_or_confirmed_reservation_is_not_adopted(string status)
    {
        var buyer = Guid.NewGuid();
        var edition = Guid.NewGuid();
        // A held reservation belongs to an order that a Pay moved on; a confirmed one is a copy the buyer owns.
        _fixture.Inventory.Reserve = _ => AlreadyHolding();
        _fixture.Inventory.Live = _ => _fixture.Inventory.Found(Guid.CreateVersion7(), status, DateTimeOffset.UtcNow.AddMinutes(40));

        var response = await BuyAsync(buyer, edition);

        Assert.Equal(HttpStatusCode.Conflict, response.StatusCode);
        Assert.Equal("urn:newstore:problem:already-holding", await TypeOfAsync(response));
        Assert.Single(_fixture.Inventory.LookupsFor(edition));
        Assert.Equal(0, await CountOrdersAsync(buyer));
    }

    [Fact]
    public async Task No_live_reservation_passes_the_409_on()
    {
        var buyer = Guid.NewGuid();
        var edition = Guid.NewGuid();
        // The lookup answers 404 (the stub's default): none, or one past its deadline by Inventory's clock.
        _fixture.Inventory.Reserve = _ => AlreadyHolding();

        var response = await BuyAsync(buyer, edition);

        Assert.Equal(HttpStatusCode.Conflict, response.StatusCode);
        Assert.Equal("urn:newstore:problem:already-holding", await TypeOfAsync(response));
        Assert.Single(_fixture.Inventory.LookupsFor(edition));
        Assert.Equal(0, await CountOrdersAsync(buyer));
    }

    [Fact]
    public async Task An_inventory_without_the_lookup_passes_the_409_on()
    {
        var buyer = Guid.NewGuid();
        var edition = Guid.NewGuid();
        // An Inventory from before the lookup maps that path for POST only, and answers a GET there with 405.
        _fixture.Inventory.Reserve = _ => AlreadyHolding();
        _fixture.Inventory.Live = _ => new HttpResponseMessage(HttpStatusCode.MethodNotAllowed);

        var response = await BuyAsync(buyer, edition);

        Assert.Equal(HttpStatusCode.Conflict, response.StatusCode);
        Assert.Equal("urn:newstore:problem:already-holding", await TypeOfAsync(response));
        Assert.Single(_fixture.Inventory.LookupsFor(edition));
        Assert.Equal(0, await CountOrdersAsync(buyer));
    }

    [Fact]
    public async Task An_adopted_dvd_reservation_without_an_address_is_released_and_400()
    {
        var buyer = Guid.NewGuid();
        var orphan = Guid.CreateVersion7();
        _fixture.Inventory.Format = "Dvd";
        _fixture.Inventory.Reserve = _ => AlreadyHolding();
        _fixture.Inventory.Live = _ => _fixture.Inventory.Found(orphan, "Pending", DateTimeOffset.UtcNow.AddMinutes(7));

        var response = await BuyAsync(buyer, Guid.NewGuid());

        // The adopted reservation meets the same check as a new one, and the copy goes back at once.
        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        Assert.Equal("urn:newstore:problem:delivery-required", await TypeOfAsync(response));
        var release = Assert.Single(_fixture.Inventory.RequestsFor(orphan));
        Assert.Equal($"/reservations/{orphan}/release", release.RequestUri!.AbsolutePath);
        Assert.Equal(0, await CountOrdersAsync(buyer));
    }

    [Fact]
    public async Task Inventory_down_on_the_lookup_is_503_with_retry_after()
    {
        var buyer = Guid.NewGuid();
        var edition = Guid.NewGuid();
        _fixture.Inventory.Reserve = _ => AlreadyHolding();
        _fixture.Inventory.Live = _ => StubReplies.Unavailable();

        var response = await BuyAsync(buyer, edition);

        Assert.Equal(HttpStatusCode.ServiceUnavailable, response.StatusCode);
        Assert.Equal(5, response.Headers.RetryAfter!.Delta!.Value.TotalSeconds);
        Assert.Equal("urn:newstore:problem:dependency-unavailable", await TypeOfAsync(response));
        // Both tries of the pipeline (the fixture allows one retry) asked, as for every call.
        Assert.Equal(2, _fixture.Inventory.LookupsFor(edition).Count);
        Assert.Equal(0, await CountOrdersAsync(buyer));
    }

    [Theory]
    [InlineData(HttpStatusCode.BadRequest)]
    [InlineData(HttpStatusCode.Unauthorized)]
    [InlineData(HttpStatusCode.Forbidden)]
    public async Task A_lookup_answered_400_401_or_403_is_a_500_from_buy_and_keeps_no_order(HttpStatusCode status)
    {
        var buyer = Guid.NewGuid();
        var edition = Guid.NewGuid();
        _fixture.Inventory.Reserve = _ => AlreadyHolding();
        _fixture.Inventory.Live = _ => new HttpResponseMessage(status);

        var response = await BuyAsync(buyer, edition);

        // A fault in Orders or in the setup (its request, its credentials, the realm), as for every other call to Inventory: a 500
        // an operator sees, not a 503 that asks the buyer to try again. The lookup is a read, so nothing is left to give back.
        Assert.Equal(HttpStatusCode.InternalServerError, response.StatusCode);
        Assert.Single(_fixture.Inventory.LookupsFor(edition));
        Assert.Equal(0, await CountOrdersAsync(buyer));
    }

    [Fact]
    public async Task Two_clicks_that_adopt_one_reservation_end_with_one_order()
    {
        var buyer = Guid.NewGuid();
        var edition = Guid.NewGuid();
        var orphan = Guid.CreateVersion7();
        _fixture.Inventory.Reserve = _ => AlreadyHolding();
        // Neither lookup is answered before both have arrived, so both clicks have looked for an open order, found none, and go on
        // to save an order for the same reservation.
        var arrived = 0;
        var both = new TaskCompletionSource();
        _fixture.Inventory.Live = _ =>
        {
            if (Interlocked.Increment(ref arrived) == 2)
            {
                both.SetResult();
            }

            Assert.True(both.Task.Wait(TimeSpan.FromSeconds(8)), "The second click never asked Inventory.");
            return _fixture.Inventory.Found(orphan, "Pending", DateTimeOffset.UtcNow.AddMinutes(7));
        };

        var replies = await Task.WhenAll(BuyAsync(buyer, edition), BuyAsync(buyer, edition));

        // The database took one insert; the other click got the unique violation and answered with the winner's order.
        Assert.Equal([HttpStatusCode.OK, HttpStatusCode.Created], replies.Select(r => r.StatusCode).Order());
        var ids = await Task.WhenAll(replies.Select(async r => (await r.Content.ReadFromJsonAsync<OrderResponse>(Ct))!.Id));
        Assert.Single(ids.Distinct());
        Assert.Equal(1, await CountOrdersAsync(buyer));
        Assert.Equal(orphan, (await _fixture.GetOrderAsync(ids[0])).ReservationId);
    }

    [Fact]
    public async Task A_second_click_while_the_first_buy_is_saving_ends_with_one_order()
    {
        var buyer = Guid.NewGuid();
        var edition = Guid.NewGuid();
        var original = _fixture.Inventory.Reserve;
        var first = new TaskCompletionSource<Guid>();
        var arrived = 0;
        // The first reserve commits, and its 201 is held back until the second click has looked the reservation up, adopted it and
        // saved its order. Then the 201 arrives, and the first click saves an order for the same reservation: always the second insert.
        _fixture.Inventory.Reserve = r =>
        {
            if (Interlocked.Increment(ref arrived) > 1)
            {
                return AlreadyHolding();
            }

            first.SetResult(StubReplies.Body(r).GetProperty("reservationId").GetGuid());
            OrdersFixture.WaitAsync(
                async () => await CountOrdersAsync(buyer) == 1, "the second click saved its order", TimeSpan.FromSeconds(8))
                .GetAwaiter().GetResult();
            return original(r);
        };
        _fixture.Inventory.Live = _ =>
            _fixture.Inventory.Found(first.Task.GetAwaiter().GetResult(), "Pending", DateTimeOffset.UtcNow.AddMinutes(10));

        var replies = await Task.WhenAll(BuyAsync(buyer, edition), BuyAsync(buyer, edition));

        // Without the unique index the first click would save a second order for the same copy, and each would get a payment.
        Assert.Equal([HttpStatusCode.OK, HttpStatusCode.Created], replies.Select(r => r.StatusCode).Order());
        var ids = await Task.WhenAll(replies.Select(async r => (await r.Content.ReadFromJsonAsync<OrderResponse>(Ct))!.Id));
        Assert.Single(ids.Distinct());
        Assert.Equal(1, await CountOrdersAsync(buyer));
        Assert.Equal(await first.Task, (await _fixture.GetOrderAsync(ids[0])).ReservationId);
    }

    [Fact]
    public async Task A_reservation_belongs_to_one_order()
    {
        var buyer = Guid.NewGuid();
        var existing = await _fixture.GetOrderAsync((await _fixture.BuyAsync(buyer)).Id);

        var thrown = await Assert.ThrowsAsync<DbUpdateException>(() => _fixture.QueryAsync(db =>
        {
            db.Orders.Add(new Order
            {
                Id = Guid.CreateVersion7(),
                BuyerId = buyer,
                EditionId = existing.EditionId,
                VideoId = existing.VideoId,
                Format = existing.Format,
                Price = existing.Price,
                ReservationId = existing.ReservationId,
                ReservedUntil = existing.ReservedUntil,
                Status = OrderStatus.Reserved,
                CreatedAt = existing.CreatedAt,
                UpdatedAt = existing.UpdatedAt,
            });
            return db.SaveChangesAsync(Ct);
        }));

        var postgres = Assert.IsType<Npgsql.PostgresException>(thrown.InnerException);
        Assert.Equal(Npgsql.PostgresErrorCodes.UniqueViolation, postgres.SqlState);
        Assert.Equal("ix_orders_reservation_id", postgres.ConstraintName);
    }

    [Fact]
    public async Task A_reservation_live_by_Inventorys_clock_but_past_by_Orders_makes_one_order()
    {
        var buyer = Guid.NewGuid();
        var edition = Guid.NewGuid();
        var orphan = Guid.CreateVersion7();
        // Inventory's clock is a few seconds behind Orders': it still calls the reservation live after its expiresAt has passed on
        // Orders' clock. The stub answers for Inventory, so the deadline it sends is already behind Orders' clock.
        var expiresAt = InventoryStub.WholeMicrosecond(DateTimeOffset.UtcNow.AddSeconds(-2));
        _fixture.Inventory.Reserve = _ => AlreadyHolding();
        _fixture.Inventory.Live = _ => _fixture.Inventory.Found(orphan, "Pending", expiresAt);

        var adopted = await BuyAsync(buyer, edition);

        // The adoption takes Inventory's word: Orders does not compare its own clock with Inventory's deadline.
        Assert.Equal(HttpStatusCode.Created, adopted.StatusCode);
        var order = await _fixture.GetOrderAsync((await adopted.Content.ReadFromJsonAsync<OrderResponse>(Ct))!.Id);
        Assert.Equal(orphan, order.ReservationId);
        Assert.Equal(expiresAt, order.ReservedUntil);

        // The open-order lookup compares with Orders' clock, so a second Buy does not see that order and adopts the reservation
        // again. The unique index refuses the second order, and the look after the violation (by Orders' clock too) finds nothing.
        var again = await BuyAsync(buyer, edition);

        Assert.Equal(HttpStatusCode.Conflict, again.StatusCode);
        Assert.Equal("urn:newstore:problem:already-holding", await TypeOfAsync(again));
        Assert.Equal(1, await CountOrdersAsync(buyer));
        // The first order is still the buyer's, under the id the first answer gave.
        using var client = _fixture.BuyerClient(buyer);
        Assert.Equal(HttpStatusCode.OK, (await client.GetAsync($"/orders/{order.Id}", Ct)).StatusCode);
    }
}
