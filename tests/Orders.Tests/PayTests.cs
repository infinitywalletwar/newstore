using System.Net.Http.Json;
using System.Text.Json;

using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;

using NewStore.Orders.Orders;

namespace NewStore.Orders.Tests;

[Collection("orders")]
public class PayTests
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private readonly OrdersFixture _fixture;

    public PayTests(OrdersFixture fixture)
    {
        _fixture = fixture;
        fixture.Reset();
    }

    private async Task<HttpResponseMessage> PayAsync(Guid buyer, Guid orderId)
    {
        using var client = _fixture.BuyerClient(buyer);
        return await client.PostAsync($"/orders/{orderId}/pay", null, Ct);
    }

    private static async Task<string> TypeOfAsync(HttpResponseMessage response) =>
        (await response.Content.ReadFromJsonAsync<JsonElement>(Ct)).GetProperty("type").GetString()!;

    /// <summary>What Orders asked Inventory about one reservation, in order: <c>"hold"</c>, <c>"release"</c>, <c>"confirm"</c>.</summary>
    private List<string> ReservationCalls(Guid reservationId) =>
        [.. _fixture.Inventory.RequestsFor(reservationId).Select(r => r.RequestUri!.AbsolutePath.Split('/')[^1])];

    /// <summary>The log records Pay writes itself, without the host's request lines (which name the order in their path).</summary>
    private IEnumerable<CapturedLog> PayLogs(LogLevel level, Guid orderId) =>
        _fixture.Logs.Snapshot().Where(l => l.Category == "NewStore.Orders.Orders.OrderEndpoints" && l.Level == level
            && l.Message.Contains(orderId.ToString(), StringComparison.Ordinal));

    /// <summary>A second click on a closed order answers <paramref name="type"/> from the stored order and calls neither Inventory nor Payments.</summary>
    private async Task AssertSecondPayCallsNobodyAsync(Guid buyer, Order stored, string type)
    {
        var inventoryCalls = _fixture.Inventory.RequestsFor(stored.ReservationId).Count;
        var paymentsCalls = _fixture.Payments.CreatesFor(stored.Id).Count;

        var again = await PayAsync(buyer, stored.Id);

        Assert.Equal(HttpStatusCode.Conflict, again.StatusCode);
        Assert.Equal(type, await TypeOfAsync(again));
        Assert.Equal(inventoryCalls, _fixture.Inventory.RequestsFor(stored.ReservationId).Count);
        Assert.Equal(paymentsCalls, _fixture.Payments.CreatesFor(stored.Id).Count);
    }

    [Fact]
    public async Task Pay_holds_then_creates_the_payment_and_returns_its_url()
    {
        var buyer = Guid.NewGuid();
        var order = await _fixture.BuyAsync(buyer);

        var response = await PayAsync(buyer, order.Id);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var url = (await response.Content.ReadFromJsonAsync<PayResponse>(Ct))!.CheckoutUrl;
        var stored = await _fixture.GetOrderAsync(order.Id);
        Assert.Equal(OrderStatus.Paying, stored.Status);
        Assert.Equal(url, stored.CheckoutUrl);
        Assert.NotNull(stored.PaymentId);
        Assert.EndsWith(stored.PaymentId.ToString()!, url, StringComparison.Ordinal);
        // The hold's deadline replaced the reservation's.
        Assert.True(stored.ReservedUntil > order.ReservedUntil);

        // The hold came first: Orders asks Inventory, and only then creates the payment.
        var log = OrdersFixture.Calls.Entries;
        Assert.True(log.IndexOf($"hold {stored.ReservationId}") < log.IndexOf($"create {order.Id}"), string.Join(", ", log.TakeLast(4)));
        Assert.Contains($"hold {stored.ReservationId}", log);
        // The payment carries the order's price and the way back to the order page.
        var hold = Assert.Single(_fixture.Inventory.RequestsFor(stored.ReservationId));
        Assert.EndsWith("/hold", hold.RequestUri!.AbsolutePath, StringComparison.Ordinal);
        var create = StubReplies.Body(Assert.Single(_fixture.Payments.CreatesFor(order.Id)));
        Assert.Equal(9.99m, create.GetProperty("amount").GetDecimal());
        Assert.Equal($"http://shop.test/orders/{order.Id}", create.GetProperty("returnUrl").GetString());
    }

    [Fact]
    public async Task Pay_on_a_paying_order_returns_the_stored_url_and_calls_nobody()
    {
        var paying = await _fixture.PayingOrderAsync();
        var calls = _fixture.Payments.CreatesFor(paying.Id).Count;

        var response = await PayAsync(paying.BuyerId, paying.Id);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal(paying.CheckoutUrl, (await response.Content.ReadFromJsonAsync<PayResponse>(Ct))!.CheckoutUrl);
        Assert.Equal(calls, _fixture.Payments.CreatesFor(paying.Id).Count);
    }

    [Fact]
    public async Task Double_pay_click_creates_one_payment()
    {
        var buyer = Guid.NewGuid();
        var order = await _fixture.BuyAsync(buyer);
        var original = _fixture.Payments.Create;
        // Make the overlap certain: the first create waits until the second one has arrived, so both pays are between hold and
        // record at the same moment, and exactly one of the two saves can win the order's row.
        var arrived = 0;
        var both = new TaskCompletionSource();
        _fixture.Payments.Create = r =>
        {
            if (Interlocked.Increment(ref arrived) == 2)
            {
                both.SetResult();
            }

            Assert.True(both.Task.Wait(TimeSpan.FromSeconds(10)), "The second pay never reached Payments.");
            return original(r);
        };
        var before = _fixture.Payments.Handler.Requests.Count;

        var replies = await Task.WhenAll(PayAsync(buyer, order.Id), PayAsync(buyer, order.Id));

        // Both answer 200 with the same page, whichever request lost the race for the order's row.
        Assert.All(replies, r => Assert.Equal(HttpStatusCode.OK, r.StatusCode));
        var urls = await Task.WhenAll(replies.Select(async r => (await r.Content.ReadFromJsonAsync<PayResponse>(Ct))!.CheckoutUrl));
        Assert.Single(urls.Distinct());
        // Every request Payments received since the click names this order: Payments' unique order id makes that one payment, and the
        // stub made exactly one, which is the one the order recorded.
        var created = _fixture.Payments.Handler.Requests.Skip(before).ToList();
        Assert.Equal(2, created.Count);
        Assert.All(created, r => Assert.Equal(order.Id, StubReplies.Body(r).GetProperty("orderId").GetGuid()));
        var stored = await _fixture.GetOrderAsync(order.Id);
        Assert.Equal(OrderStatus.Paying, stored.Status);
        Assert.Equal(_fixture.Payments.PaymentIdFor(order.Id), stored.PaymentId);
        Assert.Equal(urls[0], stored.CheckoutUrl);
    }

    [Fact]
    public async Task Pay_saves_again_when_a_parallel_pay_only_moved_the_deadline()
    {
        var buyer = Guid.NewGuid();
        var order = await _fixture.BuyAsync(buyer);
        var original = _fixture.Payments.Create;
        // While Orders waits for Payments, another writer touches the row without moving the order on (as a parallel pay does when it
        // saves the hold's deadline): this pay's save loses once, reloads a Reserved order and saves again.
        _fixture.Payments.Create = r =>
        {
            _fixture.QueryAsync(db => db.Orders.Where(o => o.Id == order.Id)
                .ExecuteUpdateAsync(s => s.SetProperty(o => o.UpdatedAt, DateTimeOffset.UtcNow), Ct)).GetAwaiter().GetResult();
            return original(r);
        };

        var response = await PayAsync(buyer, order.Id);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal(OrderStatus.Paying, (await _fixture.GetOrderAsync(order.Id)).Status);
    }

    [Fact]
    public async Task Pay_that_loses_three_races_answers_like_the_success_path_when_the_deadline_is_already_stored()
    {
        var buyer = Guid.NewGuid();
        var order = await _fixture.BuyAsync(buyer);
        // The deadline save loses three times: twice to a writer that only touches the row, and the third time to one that has
        // stored the very deadline this request wanted (a parallel pay). The payment that request wanted is the one it still makes.
        _fixture.Conflicts.LoseNext(order.Id, losses: 3, storeDeadlineOnLastLoss: true);

        var response = await PayAsync(buyer, order.Id);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var stored = await _fixture.GetOrderAsync(order.Id);
        Assert.Equal(OrderStatus.Paying, stored.Status);
        Assert.Equal(stored.CheckoutUrl, (await response.Content.ReadFromJsonAsync<PayResponse>(Ct))!.CheckoutUrl);
        Assert.Single(_fixture.Payments.CreatesFor(order.Id));
    }

    [Fact]
    public async Task Pay_that_loses_three_races_without_the_deadline_stored_is_409_order_busy()
    {
        var buyer = Guid.NewGuid();
        var order = await _fixture.BuyAsync(buyer);
        // The cap still applies: three lost saves and the deadline not stored means nothing was recorded, so the buyer is asked to retry.
        _fixture.Conflicts.LoseNext(order.Id, losses: 3, storeDeadlineOnLastLoss: false);

        var response = await PayAsync(buyer, order.Id);

        Assert.Equal(HttpStatusCode.Conflict, response.StatusCode);
        Assert.Equal("urn:newstore:problem:order-busy", await TypeOfAsync(response));
        Assert.Equal(OrderStatus.Reserved, (await _fixture.GetOrderAsync(order.Id)).Status);
        Assert.Empty(_fixture.Payments.CreatesFor(order.Id));
    }

    [Fact]
    public async Task Payments_down_on_pay_keeps_the_holds_deadline()
    {
        var buyer = Guid.NewGuid();
        var order = await _fixture.BuyAsync(buyer);
        _fixture.Payments.Create = _ => StubReplies.Unavailable();

        var response = await PayAsync(buyer, order.Id);

        Assert.Equal(HttpStatusCode.ServiceUnavailable, response.StatusCode);
        // The hold's deadline (45 minutes) replaced the reservation's (10) even though the payment failed: a buyer who comes back
        // after minute 10 still finds the order open.
        var stored = await _fixture.GetOrderAsync(order.Id);
        Assert.Equal(OrderStatus.Reserved, stored.Status);
        Assert.True(stored.ReservedUntil > order.ReservedUntil.AddMinutes(30), $"ReservedUntil is {stored.ReservedUntil}.");
        using var client = _fixture.BuyerClient(buyer);
        var again = await client.PostAsJsonAsync("/orders", new { editionId = order.EditionId }, Ct);
        Assert.Equal(HttpStatusCode.OK, again.StatusCode);
        Assert.Equal(order.Id, (await again.Content.ReadFromJsonAsync<OrderResponse>(Ct))!.Id);
    }

    [Fact]
    public async Task Pay_that_loses_the_race_to_a_payment_event_answers_from_the_stored_state()
    {
        var buyer = Guid.NewGuid();
        var order = await _fixture.BuyAsync(buyer);
        var original = _fixture.Payments.Create;
        // While Orders waits for Payments, the saga completes the order: the row changes under the pay request.
        _fixture.Payments.Create = r =>
        {
            _fixture.QueryAsync(db => db.Orders.Where(o => o.Id == order.Id)
                .ExecuteUpdateAsync(s => s.SetProperty(o => o.Status, OrderStatus.Completed), Ct)).GetAwaiter().GetResult();
            return original(r);
        };

        var response = await PayAsync(buyer, order.Id);

        // The pay request's save failed on xmin. It reloaded, saw Completed and answered from that, instead of writing Paying over it.
        Assert.Equal(HttpStatusCode.Conflict, response.StatusCode);
        Assert.Equal("urn:newstore:problem:order-closed", await TypeOfAsync(response));
        Assert.Equal(OrderStatus.Completed, (await _fixture.GetOrderAsync(order.Id)).Status);
    }

    [Fact]
    public async Task Pay_after_the_reservation_ran_out_marks_the_order_expired()
    {
        var buyer = Guid.NewGuid();
        var order = await _fixture.BuyAsync(buyer);
        _fixture.Inventory.Hold = _ => StubReplies.Problem(HttpStatusCode.Conflict, "reservation-expired");

        var response = await PayAsync(buyer, order.Id);

        Assert.Equal(HttpStatusCode.Conflict, response.StatusCode);
        Assert.Equal("urn:newstore:problem:order-expired", await TypeOfAsync(response));
        Assert.Equal(OrderStatus.Expired, (await _fixture.GetOrderAsync(order.Id)).Status);
        Assert.Empty(_fixture.Payments.CreatesFor(order.Id));

        // Paying again gets the same answer without a call to Inventory.
        var holds = _fixture.Inventory.RequestsFor((await _fixture.GetOrderAsync(order.Id)).ReservationId).Count;
        var again = await PayAsync(buyer, order.Id);
        Assert.Equal("urn:newstore:problem:order-expired", await TypeOfAsync(again));
        Assert.Equal(holds, _fixture.Inventory.RequestsFor((await _fixture.GetOrderAsync(order.Id)).ReservationId).Count);
    }

    [Fact]
    public async Task Pay_on_a_closed_order_is_409_order_closed()
    {
        var order = await _fixture.PayingOrderAsync();
        await _fixture.QueryAsync(async db =>
            await db.Orders.Where(o => o.Id == order.Id).ExecuteUpdateAsync(s => s.SetProperty(o => o.Status, OrderStatus.Failed), Ct));

        var response = await PayAsync(order.BuyerId, order.Id);

        Assert.Equal(HttpStatusCode.Conflict, response.StatusCode);
        Assert.Equal("urn:newstore:problem:order-closed", await TypeOfAsync(response));
    }

    [Fact]
    public async Task Payments_down_on_pay_is_503_and_the_order_stays_reserved()
    {
        var buyer = Guid.NewGuid();
        var order = await _fixture.BuyAsync(buyer);
        _fixture.Payments.Create = _ => StubReplies.Unavailable();

        var response = await PayAsync(buyer, order.Id);

        Assert.Equal(HttpStatusCode.ServiceUnavailable, response.StatusCode);
        Assert.Equal(5, response.Headers.RetryAfter!.Delta!.Value.TotalSeconds);
        Assert.Equal(OrderStatus.Reserved, (await _fixture.GetOrderAsync(order.Id)).Status);

        // Payments is back: the second click repeats the hold and the create, and the order goes on.
        _fixture.Reset();
        var retry = await PayAsync(buyer, order.Id);
        Assert.Equal(HttpStatusCode.OK, retry.StatusCode);
        Assert.Equal(OrderStatus.Paying, (await _fixture.GetOrderAsync(order.Id)).Status);
    }

    [Fact]
    public async Task Paying_an_order_priced_0_closes_it_and_gives_the_copy_back()
    {
        // An edition priced 0 from before prices had to be above 0: the stub answers Payments' own 400 to an amount of 0.
        _fixture.Inventory.Price = 0m;
        var buyer = Guid.NewGuid();
        var order = await _fixture.BuyAsync(buyer);

        var response = await PayAsync(buyer, order.Id);

        Assert.Equal(HttpStatusCode.Conflict, response.StatusCode);
        Assert.Equal("urn:newstore:problem:payment-refused", await TypeOfAsync(response));
        var stored = await _fixture.GetOrderAsync(order.Id);
        Assert.Equal(OrderStatus.Failed, stored.Status);
        // The copy went back once, after the hold: nobody waits 45 minutes for it.
        Assert.Equal(["hold", "release"], ReservationCalls(stored.ReservationId));
        // A 400 is a bug or bad data, so it is logged as an error with Payments' own reason.
        var error = Assert.Single(PayLogs(LogLevel.Error, order.Id));
        Assert.Contains("urn:newstore:problem:validation", error.Message, StringComparison.Ordinal);
        Assert.Contains("One or more validation errors occurred.", error.Message, StringComparison.Ordinal);

        await AssertSecondPayCallsNobodyAsync(buyer, stored, "urn:newstore:problem:order-closed");
    }

    [Fact]
    public async Task A_pay_that_Payments_refuses_with_a_409_closes_the_order_the_same_way()
    {
        var buyer = Guid.NewGuid();
        var order = await _fixture.BuyAsync(buyer);
        _fixture.Payments.Create = _ => StubReplies.Problem(HttpStatusCode.Conflict, "some-refusal");

        var response = await PayAsync(buyer, order.Id);

        Assert.Equal(HttpStatusCode.Conflict, response.StatusCode);
        Assert.Equal("urn:newstore:problem:payment-refused", await TypeOfAsync(response));
        var stored = await _fixture.GetOrderAsync(order.Id);
        Assert.Equal(OrderStatus.Failed, stored.Status);
        Assert.Equal(["hold", "release"], ReservationCalls(stored.ReservationId));

        await AssertSecondPayCallsNobodyAsync(buyer, stored, "urn:newstore:problem:order-closed");
    }

    [Fact]
    public async Task A_release_that_gets_no_answer_keeps_the_order_open_and_answers_503()
    {
        var buyer = Guid.NewGuid();
        var order = await _fixture.BuyAsync(buyer);
        _fixture.Payments.Create = _ => StubReplies.Problem(HttpStatusCode.Conflict, "some-refusal");
        var release = _fixture.Inventory.Release;
        _fixture.Inventory.Release = _ => StubReplies.Unavailable();

        var response = await PayAsync(buyer, order.Id);

        // The copy could not be given back, so the order is not closed: the buyer is asked to click again.
        Assert.Equal(HttpStatusCode.ServiceUnavailable, response.StatusCode);
        Assert.Equal(5, response.Headers.RetryAfter!.Delta!.Value.TotalSeconds);
        var stored = await _fixture.GetOrderAsync(order.Id);
        Assert.Equal(OrderStatus.Reserved, stored.Status);
        Assert.Contains("release", ReservationCalls(stored.ReservationId));
        // Nothing was closed, so nothing is logged as closed: a warning that says the order stays open, not the refusal's error.
        Assert.Empty(PayLogs(LogLevel.Error, order.Id));
        Assert.Single(PayLogs(LogLevel.Warning, order.Id));

        // Inventory is back: the next click repeats hold, create and release, and this time closes the order.
        _fixture.Inventory.Release = release;
        var before = ReservationCalls(stored.ReservationId).Count;
        var retry = await PayAsync(buyer, order.Id);

        Assert.Equal(HttpStatusCode.Conflict, retry.StatusCode);
        Assert.Equal("urn:newstore:problem:payment-refused", await TypeOfAsync(retry));
        Assert.Equal(OrderStatus.Failed, (await _fixture.GetOrderAsync(order.Id)).Status);
        Assert.Equal(["hold", "release"], ReservationCalls(stored.ReservationId).Skip(before));
        // The refusal is logged once, by the click that closed the order.
        Assert.Single(PayLogs(LogLevel.Error, order.Id));
    }

    [Fact]
    public async Task A_refusal_that_arrives_after_the_buyer_left_still_frees_the_copy()
    {
        var buyer = Guid.NewGuid();
        var order = await _fixture.BuyAsync(buyer);
        // The buyer closes the tab while Payments is answering: the browser's request is cancelled before the refusal reaches Orders.
        using var leave = CancellationTokenSource.CreateLinkedTokenSource(Ct);
        _fixture.Payments.Create = _ =>
        {
            leave.Cancel();
            return StubReplies.Problem(HttpStatusCode.Conflict, "some-refusal");
        };
        using var client = _fixture.BuyerClient(buyer);

        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => client.PostAsync($"/orders/{order.Id}/pay", null, leave.Token));

        // Orders acts on the refusal all the same: the copy goes back and the order closes, instead of the copy staying held until
        // the hold runs out.
        await OrdersFixture.WaitAsync(
            async () => (await _fixture.GetOrderAsync(order.Id)).Status == OrderStatus.Failed, "the order is Failed", TimeSpan.FromSeconds(10));
        Assert.Equal(["hold", "release"], ReservationCalls((await _fixture.GetOrderAsync(order.Id)).ReservationId));
    }

    /// <summary>
    /// Pays as <paramref name="buyer"/> and leaves while Inventory is still working on the hold: Pay's token is cancelled before
    /// Inventory holds the copy and answers. Returns when that Pay has ended.
    /// </summary>
    private async Task LeaveBeforeTheHoldAnswersAsync(Guid buyer, Guid orderId)
    {
        var hold = _fixture.Inventory.Hold;
        var arrived = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var answer = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        _fixture.Inventory.Hold = r =>
        {
            arrived.SetResult();
            Assert.True(answer.Task.Wait(TimeSpan.FromSeconds(10)), "The test never let Inventory answer.");
            return hold(r);
        };
        using var leave = CancellationTokenSource.CreateLinkedTokenSource(Ct);
        using var client = _fixture.BuyerClient(buyer);
        var pay = client.PostAsync($"/orders/{orderId}/pay", null, leave.Token);
        await arrived.Task.WaitAsync(TimeSpan.FromSeconds(10), Ct);
        _fixture.Inventory.Hold = hold;

        // The buyer leaves. CancelAsync completes after the token's callbacks have run, TestServer's among them, which cancels
        // the request's RequestAborted: Pay's token is cancelled from here on.
        await leave.CancelAsync();
        // Only then does Inventory hold the copy and answer. TestServer ends a cancelled call when the app has finished with it,
        // so the call is awaited after the answer.
        answer.SetResult();
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => pay);
    }

    /// <summary>
    /// Asserts that Inventory held the order's copy, waits until the order's deadline is the end Inventory answered, and returns
    /// that end.
    /// </summary>
    private async Task<DateTimeOffset> WaitForTheHoldsDeadlineAsync(Guid orderId)
    {
        var holdEnds = _fixture.Inventory.HoldEndOf((await _fixture.GetOrderAsync(orderId)).ReservationId);
        Assert.True(holdEnds.HasValue, "Inventory never held the copy.");
        await OrdersFixture.WaitAsync(
            async () => (await _fixture.GetOrderAsync(orderId)).ReservedUntil == holdEnds.Value,
            "the hold's deadline is saved", TimeSpan.FromSeconds(10));
        return holdEnds.Value;
    }

    [Fact]
    public async Task A_buyer_who_leaves_after_the_hold_still_gets_the_holds_deadline_saved()
    {
        var buyer = Guid.NewGuid();
        var order = await _fixture.BuyAsync(buyer);
        // Inventory holds the copy, and the buyer closes the tab while its answer is on the way back to Orders.
        using var leave = CancellationTokenSource.CreateLinkedTokenSource(Ct);
        var hold = _fixture.Inventory.Hold;
        _fixture.Inventory.Hold = r =>
        {
            var reply = hold(r);
            leave.Cancel();
            return reply;
        };
        using var client = _fixture.BuyerClient(buyer);

        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => client.PostAsync($"/orders/{order.Id}/pay", null, leave.Token));

        // The order keeps the copy as long as Inventory does. With the reservation's 10 minutes Buy would stop finding it at minute
        // 10, and every Buy of the edition would be refused already-holding until the hold ends.
        await WaitForTheHoldsDeadlineAsync(order.Id);
    }

    [Fact]
    public async Task A_buyer_who_leaves_before_the_hold_answers_still_gets_the_holds_deadline_saved()
    {
        var buyer = Guid.NewGuid();
        var order = await _fixture.BuyAsync(buyer);

        await LeaveBeforeTheHoldAnswersAsync(buyer, order.Id);

        await WaitForTheHoldsDeadlineAsync(order.Id);
    }

    [Fact]
    public async Task A_buyer_who_comes_back_after_leaving_during_the_hold_gets_the_first_payment_with_the_same_payBy()
    {
        var buyer = Guid.NewGuid();
        var order = await _fixture.BuyAsync(buyer);
        await LeaveBeforeTheHoldAnswersAsync(buyer, order.Id);
        var holdEnds = await WaitForTheHoldsDeadlineAsync(order.Id);
        // The Pay whose buyer left went on to Payments, whose create ignores the request's token, and stopped at the save that
        // records Paying, which keeps it: the order is Reserved with no payment, and Payments has one for it.
        var payment = _fixture.Payments.PaymentIdFor(order.Id);
        Assert.NotNull(payment);
        var left = await _fixture.GetOrderAsync(order.Id);
        Assert.Equal(OrderStatus.Reserved, left.Status);
        Assert.Null(left.PaymentId);

        // The buyer comes back and pays.
        var response = await PayAsync(buyer, order.Id);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var stored = await _fixture.GetOrderAsync(order.Id);
        Assert.Equal(OrderStatus.Paying, stored.Status);
        Assert.Equal(payment, stored.PaymentId);
        Assert.Equal(stored.CheckoutUrl, (await response.Content.ReadFromJsonAsync<PayResponse>(Ct))!.CheckoutUrl);
        Assert.Equal(holdEnds, stored.ReservedUntil);
        // Inventory held the copy twice and answered one end, and both creates carried it as payBy: the second create is the
        // first one again, so Payments answers it with the same payment (its unique order id), not a second one.
        Assert.Equal(["hold", "hold"], ReservationCalls(stored.ReservationId));
        Assert.Equal(
            [holdEnds, holdEnds],
            _fixture.Payments.CreatesFor(order.Id).Select(r => StubReplies.Body(r).GetProperty("payBy").GetDateTimeOffset()));
    }

    [Fact]
    public async Task Two_pay_clicks_that_are_both_refused_close_the_order_once()
    {
        var buyer = Guid.NewGuid();
        var order = await _fixture.BuyAsync(buyer);
        // Both clicks reach Payments before either gets its answer, so both are refused and both go on to release and close.
        var arrived = 0;
        var both = new TaskCompletionSource();
        _fixture.Payments.Create = _ =>
        {
            if (Interlocked.Increment(ref arrived) == 2)
            {
                both.SetResult();
            }

            Assert.True(both.Task.Wait(TimeSpan.FromSeconds(10)), "The second pay never reached Payments.");
            return StubReplies.Problem(HttpStatusCode.Conflict, "some-refusal");
        };
        using var recorder = new MetricRecorder("NewStore.Orders");

        var replies = await Task.WhenAll(PayAsync(buyer, order.Id), PayAsync(buyer, order.Id));

        // One click closed the order. The other lost the save on xmin, reloaded the closed order and answered from it.
        Assert.All(replies, r => Assert.Equal(HttpStatusCode.Conflict, r.StatusCode));
        var types = await Task.WhenAll(replies.Select(TypeOfAsync));
        Assert.Equal(
            ["urn:newstore:problem:order-closed", "urn:newstore:problem:payment-refused"], types.Order(StringComparer.Ordinal));
        // Only the click that closed the order logs the refusal.
        Assert.Single(PayLogs(LogLevel.Error, order.Id));
        var orders = await _fixture.QueryAsync(db => db.Orders.AsNoTracking().Where(o => o.BuyerId == buyer).ToListAsync(Ct));
        Assert.Equal(OrderStatus.Failed, Assert.Single(orders).Status);
        Assert.Single(recorder.Measurements("orders.transitions"), m => (string)m.Tags["status"]! == "Failed");
    }

    [Theory]
    [InlineData(HttpStatusCode.Unauthorized)]
    [InlineData(HttpStatusCode.Forbidden)]
    [InlineData(HttpStatusCode.NotFound)]
    public async Task A_401_403_or_404_from_Payments_is_not_a_refusal(HttpStatusCode status)
    {
        var buyer = Guid.NewGuid();
        var order = await _fixture.BuyAsync(buyer);
        // A fault in Orders or in the setup (its credentials, the realm, Payments' address) that no click of the buyer can fix.
        _fixture.Payments.Create = _ => new HttpResponseMessage(status);

        var response = await PayAsync(buyer, order.Id);

        // A 500 an operator sees, as before. The order stays open and keeps its copy: no release, no close, so a setup fault during a
        // sale does not put every buyer's copy back on sale.
        Assert.Equal(HttpStatusCode.InternalServerError, response.StatusCode);
        var stored = await _fixture.GetOrderAsync(order.Id);
        Assert.Equal(OrderStatus.Reserved, stored.Status);
        Assert.Equal(["hold"], ReservationCalls(stored.ReservationId));
    }

    [Theory]
    [InlineData(HttpStatusCode.Conflict)]
    [InlineData(HttpStatusCode.Unauthorized)]
    [InlineData(HttpStatusCode.Forbidden)]
    public async Task A_release_that_Inventory_refuses_after_a_refused_pay_closes_nothing(HttpStatusCode status)
    {
        var buyer = Guid.NewGuid();
        var order = await _fixture.BuyAsync(buyer);
        _fixture.Payments.Create = _ => StubReplies.Problem(HttpStatusCode.Conflict, "some-refusal");
        // A 409 says the reservation is confirmed: a payment won a race the contract rules out, and the copy is this buyer's. A 401 or
        // 403 is a fault in the setup.
        _fixture.Inventory.Release = _ => status == HttpStatusCode.Conflict
            ? StubReplies.Problem(status, "reservation-confirmed")
            : new HttpResponseMessage(status);

        var response = await PayAsync(buyer, order.Id);

        // Neither lets Pay close the order: a confirmed copy must not end Failed, and a setup fault must not end orders. A 500, the
        // order still Reserved, and no refusal logged as acted on.
        Assert.Equal(HttpStatusCode.InternalServerError, response.StatusCode);
        var stored = await _fixture.GetOrderAsync(order.Id);
        Assert.Equal(OrderStatus.Reserved, stored.Status);
        Assert.Equal(["hold", "release"], ReservationCalls(stored.ReservationId));
        Assert.Empty(PayLogs(LogLevel.Error, order.Id));
    }

    [Fact]
    public async Task A_refused_pay_whose_order_the_saga_closed_first_answers_from_the_stored_order()
    {
        var buyer = Guid.NewGuid();
        var order = await _fixture.BuyAsync(buyer);
        _fixture.Payments.Create = _ => StubReplies.Problem(HttpStatusCode.Conflict, "some-refusal");
        // Between Pay's release and its save, the saga closes the order: the row moves to Failed, as PaymentFailedHandler leaves it
        // (SagaTests.PaymentFailed_on_a_reserved_order_releases_and_fails_it pins the handler itself). A write the test makes in the
        // release makes the race certain: Pay's closing save is always the second writer.
        var release = _fixture.Inventory.Release;
        _fixture.Inventory.Release = r =>
        {
            _fixture.QueryAsync(db => db.Orders.Where(o => o.Id == order.Id)
                .ExecuteUpdateAsync(s => s.SetProperty(o => o.Status, OrderStatus.Failed), Ct)).GetAwaiter().GetResult();
            return release(r);
        };

        var response = await PayAsync(buyer, order.Id);

        // Pay's save lost on xmin, reloaded the order the saga closed, and answered from it, not with payment-refused.
        Assert.Equal(HttpStatusCode.Conflict, response.StatusCode);
        Assert.Equal("urn:newstore:problem:order-closed", await TypeOfAsync(response));
        var stored = await _fixture.GetOrderAsync(order.Id);
        Assert.Equal(OrderStatus.Failed, stored.Status);
        Assert.Equal(["hold", "release"], ReservationCalls(stored.ReservationId));
        // Pay did not close the order, so it logs no refusal as acted on.
        Assert.Empty(PayLogs(LogLevel.Error, order.Id));
    }

    [Fact]
    public async Task Pay_sends_the_holds_deadline_as_payBy()
    {
        var buyer = Guid.NewGuid();
        var order = await _fixture.BuyAsync(buyer);
        // The hold's end with every microsecond digit set (.123456): a value rounded or reformatted on the way would differ.
        var now = DateTimeOffset.UtcNow;
        var holdEnds = new DateTimeOffset(now.UtcTicks - (now.UtcTicks % TimeSpan.TicksPerSecond), TimeSpan.Zero)
            .AddMinutes(45).AddTicks(1_234_560);
        _fixture.Inventory.Hold = r => StubReplies.Json(HttpStatusCode.OK, new
        {
            id = StubReplies.IdAfter(r, "reservations"),
            videoId = InventoryStub.VideoId,
            format = "Hd",
            price = 9.99m,
            status = "Held",
            expiresAt = holdEnds,
        });

        var response = await PayAsync(buyer, order.Id);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var create = StubReplies.Body(Assert.Single(_fixture.Payments.CreatesFor(order.Id)));
        Assert.True(create.TryGetProperty("payBy", out var payBy), $"The create request has no payBy: {create}");
        // Written with its offset, so Payments reads the same instant whatever its own time zone.
        Assert.Matches(@"(Z|[+-]\d{2}:\d{2})$", payBy.GetString());
        Assert.Equal(holdEnds, payBy.GetDateTimeOffset());
        Assert.Equal(holdEnds, (await _fixture.GetOrderAsync(order.Id)).ReservedUntil);
    }

    [Fact]
    public async Task A_retried_Pay_sends_the_same_payBy()
    {
        var buyer = Guid.NewGuid();
        var order = await _fixture.BuyAsync(buyer);
        _fixture.Payments.Create = _ => StubReplies.Unavailable();
        Assert.Equal(HttpStatusCode.ServiceUnavailable, (await PayAsync(buyer, order.Id)).StatusCode);

        // Payments is back. The retry holds again, and a second hold answers the first one's end, so every create of the order
        // carries one deadline: what lets Payments promise that one refusal means every later create is refused too.
        _fixture.Payments.Reset();
        Assert.Equal(HttpStatusCode.OK, (await PayAsync(buyer, order.Id)).StatusCode);

        var payBys = _fixture.Payments.CreatesFor(order.Id)
            .Select(r => StubReplies.Body(r).GetProperty("payBy").GetDateTimeOffset()).ToList();
        Assert.True(payBys.Count >= 2, $"Expected the failed create and the retry, got {payBys.Count} create(s).");
        Assert.Single(payBys.Distinct());
        Assert.Equal(payBys[0], (await _fixture.GetOrderAsync(order.Id)).ReservedUntil);
    }

    [Fact]
    public async Task A_pay_that_no_session_fits_expires_the_order_and_frees_the_copy()
    {
        var buyer = Guid.NewGuid();
        var order = await _fixture.BuyAsync(buyer);
        // The buyer came back too late: a payment session asked for now would end after the hold, and Payments says so.
        _fixture.Payments.Create = _ => StubReplies.Problem(HttpStatusCode.Conflict, "hold-too-short");

        var response = await PayAsync(buyer, order.Id);

        // A title of its own, not order-expired's "The reservation ran out of time": the buyer did come back in time to find the
        // order open. RFC 9457 keeps a type's title the same for every occurrence, so a title of its own is a type of its own.
        Assert.Equal(HttpStatusCode.Conflict, response.StatusCode);
        var problem = await response.Content.ReadFromJsonAsync<JsonElement>(Ct);
        Assert.Equal("urn:newstore:problem:too-late-to-pay", problem.GetProperty("type").GetString());
        Assert.Equal(
            "Too little time was left on the hold to start a payment. The copy went back on sale; you can order again if copies remain.",
            problem.GetProperty("title").GetString());
        var stored = await _fixture.GetOrderAsync(order.Id);
        Assert.Equal(OrderStatus.Expired, stored.Status);
        Assert.Equal(["hold", "release"], ReservationCalls(stored.ReservationId));
        // The order keeps no reason for its end, so a second Pay answers as for any expired order.
        Assert.Equal("urn:newstore:problem:order-expired", await TypeOfAsync(await PayAsync(buyer, order.Id)));
        // Not a bug: the buyer was too late. Information, not Error.
        Assert.Single(PayLogs(LogLevel.Information, order.Id));
        Assert.Empty(PayLogs(LogLevel.Error, order.Id));

        // The buyer buys again and gets a new order for a new reservation, with a whole hold ahead: not a charge and a refund.
        using var client = _fixture.BuyerClient(buyer);
        var again = await client.PostAsJsonAsync("/orders", new { editionId = order.EditionId }, Ct);
        Assert.Equal(HttpStatusCode.Created, again.StatusCode);
        var next = await _fixture.GetOrderAsync((await again.Content.ReadFromJsonAsync<OrderResponse>(Ct))!.Id);
        Assert.NotEqual(order.Id, next.Id);
        Assert.NotEqual(stored.ReservationId, next.ReservationId);
    }

    [Fact]
    public async Task Another_buyers_order_is_404()
    {
        var order = await _fixture.BuyAsync(Guid.NewGuid());
        var stranger = Guid.NewGuid();

        using var client = _fixture.BuyerClient(stranger);
        var get = await client.GetAsync($"/orders/{order.Id}", Ct);
        var pay = await PayAsync(stranger, order.Id);

        Assert.Equal(HttpStatusCode.NotFound, get.StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, pay.StatusCode);
        Assert.Equal(OrderStatus.Reserved, (await _fixture.GetOrderAsync(order.Id)).Status);
    }

    [Fact]
    public async Task The_order_and_the_copy_list_use_the_names_the_web_app_reads()
    {
        var paying = await _fixture.PayingOrderAsync();
        using var client = _fixture.BuyerClient(paying.BuyerId);

        var order = await client.GetFromJsonAsync<JsonElement>($"/orders/{paying.Id}", Ct);

        Assert.Equal(
            ["checkoutUrl", "copyNumber", "editionId", "format", "id", "price", "reservedUntil", "status", "videoId"],
            order.EnumerateObject().Select(p => p.Name).Order(StringComparer.Ordinal));
        Assert.Equal(JsonValueKind.String, order.GetProperty("status").ValueKind);
        Assert.Equal("Paying", order.GetProperty("status").GetString());
    }
}
