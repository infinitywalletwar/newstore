namespace NewStore.Payments.Payments;

/// <param name="PayBy">
/// The instant the caller's hold ends. A new session must end no later than this (<see cref="SessionWindow"/>). Optional: a caller
/// that sends none gets a session as before. It must carry an offset (<c>Z</c> or <c>±hh:mm</c>), as System.Text.Json writes every
/// <see cref="DateTimeOffset"/>. A value without one is accepted and read in this host's time zone: UTC in the containers, the
/// machine's own zone under <c>dotnet run</c> (ADR 0014, amendment of 2026-12).
/// </param>
public sealed record CreatePaymentRequest(Guid OrderId, decimal Amount, string? ReturnUrl, DateTimeOffset? PayBy = null);

public sealed record PaymentResponse(
    Guid Id, Guid OrderId, decimal Amount, string Status, string? CheckoutUrl, DateTimeOffset? SessionExpiresAt)
{
    public static PaymentResponse From(PaymentAttempt attempt) =>
        new(attempt.Id, attempt.OrderId, attempt.Amount, attempt.Status.ToString(), attempt.CheckoutUrl, attempt.SessionExpiresAt);
}
