using NewStore.Contracts.Payments;
using NewStore.Orders.Orders;
using NewStore.TestSupport;

namespace NewStore.Orders.Tests;

/// <summary>
/// What <c>orders.transitions</c> and <c>orders.completion.delay</c> count. The tests of this collection run one after another in
/// one app, so a recorder made at the start of a test sees only that test's measurements.
/// </summary>
[Collection("orders")]
public class MetricsTests
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private readonly OrdersFixture _fixture;

    public MetricsTests(OrdersFixture fixture)
    {
        _fixture = fixture;
        fixture.Reset();
    }

    private static Dictionary<string, int> Transitions(MetricRecorder recorder) =>
        recorder.Measurements("orders.transitions")
            .GroupBy(m => (string)m.Tags["status"]!)
            .ToDictionary(g => g.Key, g => g.Count());

    private static PaymentSucceeded Succeeded(Order order, DateTimeOffset? occurredAt = null) => new()
    {
        EventId = Guid.NewGuid(),
        OccurredAt = occurredAt ?? DateTimeOffset.UtcNow,
        OrderId = order.Id,
        PaymentId = order.PaymentId ?? Guid.NewGuid(),
        Amount = order.Price,
    };

    private Task PublishAsync<TEvent>(Order order, TEvent @event)
        where TEvent : NewStore.Messaging.IIntegrationEvent =>
        _fixture.Kafka.PublishAsync(PaymentEvents.Topic, order.Id.ToString(), @event, Ct);

    [Fact]
    public async Task Buy_pay_and_completion_count_three_transitions()
    {
        using var recorder = new MetricRecorder("NewStore.Orders");

        var paying = await _fixture.PayingOrderAsync();
        await PublishAsync(paying, Succeeded(paying));
        await _fixture.WaitForStatusAsync(paying.Id, OrderStatus.Completed);

        Assert.Equal(new Dictionary<string, int> { ["Reserved"] = 1, ["Paying"] = 1, ["Completed"] = 1 }, Transitions(recorder));
    }

    [Fact]
    public async Task Failed_and_refunded_orders_are_counted_by_status()
    {
        using var recorder = new MetricRecorder("NewStore.Orders");

        var failing = await _fixture.PayingOrderAsync();
        await PublishAsync(failing, new PaymentFailed
        {
            EventId = Guid.NewGuid(),
            OccurredAt = DateTimeOffset.UtcNow,
            OrderId = failing.Id,
            PaymentId = failing.PaymentId!.Value,
            Reason = "session expired",
        });
        await _fixture.WaitForStatusAsync(failing.Id, OrderStatus.Failed);

        var refunded = await _fixture.PayingOrderAsync();
        _fixture.Inventory.Confirm = _ => StubReplies.Problem(HttpStatusCode.Conflict, "reservation-expired");
        await PublishAsync(refunded, Succeeded(refunded));
        await _fixture.WaitForStatusAsync(refunded.Id, OrderStatus.Refunding);
        await PublishAsync(refunded, new PaymentRefunded
        {
            EventId = Guid.NewGuid(),
            OccurredAt = DateTimeOffset.UtcNow,
            OrderId = refunded.Id,
            PaymentId = refunded.PaymentId!.Value,
            Amount = refunded.Price,
        });
        await _fixture.WaitForStatusAsync(refunded.Id, OrderStatus.Refunded);

        Assert.Equal(
            new Dictionary<string, int> { ["Reserved"] = 2, ["Paying"] = 2, ["Failed"] = 1, ["Refunding"] = 1, ["Refunded"] = 1 },
            Transitions(recorder));
        Assert.Empty(recorder.Measurements("orders.completion.delay"));
    }

    [Fact]
    public async Task Repeated_payment_event_counts_nothing_more()
    {
        var paying = await _fixture.PayingOrderAsync();
        await PublishAsync(paying, Succeeded(paying));
        await _fixture.WaitForStatusAsync(paying.Id, OrderStatus.Completed);
        using var recorder = new MetricRecorder("NewStore.Orders");

        // A second message about a completed order (a new event id, so the inbox does not stop it): the handler finds nothing to do.
        var again = Succeeded(paying);
        await PublishAsync(paying, again);
        await _fixture.WaitHandledAsync(again.EventId);

        Assert.Empty(recorder.Measurements("orders.transitions"));
        Assert.Empty(recorder.Measurements("orders.completion.delay"));
    }

    [Fact]
    public async Task Completion_records_the_delay_since_the_payment()
    {
        var paying = await _fixture.PayingOrderAsync();
        using var recorder = new MetricRecorder("NewStore.Orders");

        // There is no settable clock, so the payment is dated 3 s in the past and the delay is a range: at least 3 s, and the time the
        // message needs to cross Kafka and the handler. 10 s is far above that on a loaded Mac, and a stalled consumer would exceed it.
        await PublishAsync(paying, Succeeded(paying, DateTimeOffset.UtcNow.AddSeconds(-3)));
        await _fixture.WaitForStatusAsync(paying.Id, OrderStatus.Completed);

        var delay = Assert.Single(recorder.Measurements("orders.completion.delay"));
        Assert.InRange(delay.Value, 3, 13);
        Assert.Empty(delay.Tags);
    }
}
