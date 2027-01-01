using NewStore.Messaging;

namespace NewStore.Contracts.Orders;

/// <summary>
/// Where Orders publishes. Every Orders event shares this topic and its key, the order id, so one order's events stay in
/// order. Producer and consumers declare the topic with these constants.
/// </summary>
public static class OrderEvents
{
    public const string Topic = "orders.orders";

    public const int Partitions = 3;
}

/// <summary>
/// Orders asks Payments to give the money back: the payment succeeded, but the buyer gets no copy, because Inventory refused the
/// confirm or the order had already ended. A confirm that arrives after the hold ran out is refused, since 2026-12-25, only when
/// no copy can be taken back or the buyer already has one of the edition (ADR 0013, "Amendment, 2026-12").
/// </summary>
public sealed record RefundRequested : IIntegrationEvent
{
    public required Guid EventId { get; init; }

    public required DateTimeOffset OccurredAt { get; init; }

    public required Guid OrderId { get; init; }

    public required Guid PaymentId { get; init; }
}
