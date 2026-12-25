namespace NewStore.Payments.Payments;

/// <param name="PayBy">
/// The instant the caller's hold ends. A new session must end no later than this (<see cref="SessionWindow"/>). Optional: a caller
/// that sends none gets a session as before.
/// </param>
public sealed record CreatePaymentRequest(Guid OrderId, decimal Amount, string? ReturnUrl, DateTimeOffset? PayBy = null);

public sealed record PaymentResponse(
    Guid Id, Guid OrderId, decimal Amount, string Status, string? CheckoutUrl, DateTimeOffset? SessionExpiresAt)
{
    public static PaymentResponse From(PaymentAttempt attempt) =>
        new(attempt.Id, attempt.OrderId, attempt.Amount, attempt.Status.ToString(), attempt.CheckoutUrl, attempt.SessionExpiresAt);
}
