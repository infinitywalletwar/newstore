namespace NewStore.Orders;

/// <summary>Log messages of Orders, generated at build time (analyzer CA1848).</summary>
internal static partial class OrdersLog
{
    [LoggerMessage(Level = LogLevel.Warning, Message = "Could not release reservation {ReservationId}; Inventory frees it when it expires.")]
    public static partial void ReleaseFailed(ILogger logger, Guid reservationId, Exception exception);

    [LoggerMessage(Level = LogLevel.Warning, Message = "Order {OrderId} is a DVD with no delivery address (bought before addresses existed); it completes without a shipment.")]
    public static partial void DvdWithoutAddress(ILogger logger, Guid orderId);

    // Written once the order is closed, by the request that closed it. A refusal that is not hold-too-short means Orders sent something
    // Payments will never accept (an amount of 0, a bug): an error.
    [LoggerMessage(Level = LogLevel.Error, Message = "Payments refused the payment of order {OrderId} with {ProblemType}: \"{ProblemTitle}\". The copy went back on sale and the order failed.")]
    public static partial void PaymentRefused(ILogger logger, Guid orderId, string problemType, string problemTitle);

    // Written once the order is closed. The buyer came back to pay too late: an expected outcome, not a fault.
    [LoggerMessage(Level = LogLevel.Information, Message = "No payment session fit before order {OrderId}'s hold ends at {HoldEnds}. The copy went back on sale and the order expired.")]
    public static partial void HoldTooShort(ILogger logger, Guid orderId, DateTimeOffset holdEnds);

    // Nothing is closed yet: Pay answers 503 and the next click tries again, so a warning for each click, not the refusal's error.
    [LoggerMessage(Level = LogLevel.Warning, Message = "Payments refused the payment of order {OrderId} with {ProblemType}, and the release of its copy got no answer. The order stays reserved, and the next Pay starts again from the hold.")]
    public static partial void RefusedReleaseUnanswered(ILogger logger, Guid orderId, string problemType, Exception exception);
}
