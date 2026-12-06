using System.Diagnostics;
using System.Net.Http.Json;
using System.Security.Cryptography;

using Microsoft.EntityFrameworkCore;

using NewStore.Contracts.Orders;
using NewStore.Contracts.Payments;
using NewStore.Messaging.Outbox;
using NewStore.Orders.Orders;

namespace NewStore.Orders.Tests;

/// <summary>
/// The spans of a purchase carry the order's id, so the Buy click's trace and the Pay click's trace can be found from one order
/// (ADR 0026), and the saga continues the trace an event arrived in.
/// </summary>
[Collection("orders")]
public class TraceTagTests
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private readonly OrdersFixture _fixture;

    public TraceTagTests(OrdersFixture fixture)
    {
        _fixture = fixture;
        fixture.Reset();
    }

    /// <summary>The span id of the relay's publish span that the test pretends sent the event.</summary>
    private const string PublisherSpanId = "00f067aa0ba902b7";

    /// <summary>
    /// A trace id with the factory's prefix: the factory keeps only spans whose trace id has it. A message without a
    /// <c>traceparent</c> starts a new trace, whose spans the factory would never see.
    /// </summary>
    private string NewTraceId() => _fixture.TraceIdPrefix + Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(12));

    private Task PublishSucceededAsync(Order order, string traceId) =>
        _fixture.Kafka.PublishAsync(
            PaymentEvents.Topic,
            order.Id.ToString(),
            new PaymentSucceeded
            {
                EventId = Guid.NewGuid(),
                OccurredAt = DateTimeOffset.UtcNow,
                OrderId = order.Id,
                PaymentId = order.PaymentId ?? Guid.NewGuid(),
                Amount = order.Price,
            },
            Ct,
            traceParent: $"00-{traceId}-{PublisherSpanId}-01");

    private static bool IsProcessSpanOf(Activity span, Order order) =>
        span.OperationName == $"process {PaymentEvents.Topic}" && span.GetTagItem("order.id") as string == order.Id.ToString();

    [Fact]
    public async Task Buy_and_pay_spans_carry_the_order_id()
    {
        var order = await _fixture.PayingOrderAsync();
        var id = order.Id.ToString();

        var buy = await _fixture.WaitForSpanAsync(s =>
            s.GetTagItem("url.path") as string == "/orders" && s.GetTagItem("http.request.method") as string == "POST"
            && s.GetTagItem("order.id") as string == id);
        var pay = await _fixture.WaitForSpanAsync(s => s.GetTagItem("url.path") as string == $"/orders/{id}/pay");

        Assert.Equal(ActivityKind.Server, buy.Kind);
        Assert.Equal(id, pay.GetTagItem("order.id"));
    }

    [Fact]
    public async Task Saga_handler_span_carries_the_order_id()
    {
        var paying = await _fixture.PayingOrderAsync();

        await PublishSucceededAsync(paying, NewTraceId());
        await _fixture.WaitForStatusAsync(paying.Id, OrderStatus.Completed);

        await _fixture.WaitForSpanAsync(s => IsProcessSpanOf(s, paying));
    }

    [Fact]
    public async Task Saga_handler_continues_the_events_trace()
    {
        var paying = await PayingDvdOrderAsync();
        var traceId = NewTraceId();

        await PublishSucceededAsync(paying, traceId);
        await _fixture.WaitForStatusAsync(paying.Id, OrderStatus.Completed);

        var process = await _fixture.WaitForSpanAsync(s => IsProcessSpanOf(s, paying));
        Assert.Equal(traceId, process.TraceId.ToHexString());
        Assert.Equal(PublisherSpanId, process.ParentSpanId.ToHexString());
        // Delivery's event is enqueued inside the process span, so the relay publishes it in the same trace.
        var shipment = await _fixture.QueryAsync(db => db.Set<OutboxMessage>()
            .SingleAsync(m => m.Type == typeof(ShipmentRequested).FullName && m.Key == paying.Id.ToString(), Ct));
        Assert.StartsWith($"00-{traceId}-", shipment.TraceParent, StringComparison.Ordinal);
    }

    /// <summary>Buys a DVD with an address and pays, as <c>ShipmentSagaTests</c> does: the order is <c>Paying</c>.</summary>
    private async Task<Order> PayingDvdOrderAsync()
    {
        _fixture.Inventory.Format = "Dvd";
        var buyer = Guid.NewGuid();
        using var client = _fixture.BuyerClient(buyer);
        var buy = await client.PostAsJsonAsync(
            "/orders",
            new { editionId = Guid.NewGuid(), delivery = new { address = "Alexanderplatz 1, 10178 Berlin", latitude = 52.5219, longitude = 13.4132 } },
            Ct);
        Assert.Equal(HttpStatusCode.Created, buy.StatusCode);
        var order = (await buy.Content.ReadFromJsonAsync<OrderResponse>(Ct))!;
        Assert.Equal(HttpStatusCode.OK, (await client.PostAsync($"/orders/{order.Id}/pay", null, Ct)).StatusCode);
        return await _fixture.GetOrderAsync(order.Id);
    }
}
