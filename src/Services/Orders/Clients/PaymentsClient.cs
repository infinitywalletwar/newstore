using System.Net;
using System.Net.Http.Json;

namespace NewStore.Orders.Clients;

/// <summary>Orders' own view of a payment: the id it keeps and the page it sends the buyer to.</summary>
public sealed record PaymentInfo(Guid PaymentId, string CheckoutUrl);

public abstract record PaymentResult
{
    private PaymentResult()
    {
    }

    /// <summary>The order's payment, with the page to pay on.</summary>
    public sealed record Ready(PaymentInfo Payment) : PaymentResult;

    /// <summary>
    /// Payments will not start this payment, and asking again will not change that: a 400 (Orders sent something Payments refuses,
    /// such as an amount of 0) or a 409 (<c>hold-too-short</c>: a session would end after <c>payBy</c>). Payments' problem type and title.
    /// </summary>
    public sealed record Refused(string Type, string Title) : PaymentResult;
}

/// <summary>
/// Orders' call to Payments (ADR 0014). Payments answers 201 for the call that created the payment and 200 for every repeat,
/// with the same body, so Orders treats both as success. A call that gets no answer throws
/// <see cref="NewStore.Messaging.TransientFailureException"/>; repeating it is safe.
/// </summary>
public sealed class PaymentsClient(HttpClient http)
{
    /// <param name="payBy">
    /// The instant the hold on the copy ends, as Inventory answered it. Payments refuses a session that would end after it (ADR 0014,
    /// amendment of 2026-12). A <see cref="DateTimeOffset"/>, so System.Text.Json writes it with its offset.
    /// </param>
    public async Task<PaymentResult> CreateAsync(
        Guid orderId, decimal amount, string returnUrl, DateTimeOffset payBy, CancellationToken ct)
    {
        using var response = await ServiceCall.PostAsync(http, "/payments", new { orderId, amount, returnUrl, payBy }, ct);
        switch (response.StatusCode)
        {
            case HttpStatusCode.Created or HttpStatusCode.OK:
                break;
            case HttpStatusCode.BadRequest or HttpStatusCode.Conflict:
                var (type, title) = await ServiceCall.ReadProblemAsync(response, ct);
                return new PaymentResult.Refused(type, title);
            default:
                // A 401, 403 or 404 is a bug in Orders or in the setup: not something to retry, and not a refusal to show the buyer.
                throw new HttpRequestException($"Create payment answered {(int)response.StatusCode}.", null, response.StatusCode);
        }

        var body = await response.Content.ReadFromJsonAsync<PaymentBody>(ct)
            ?? throw new InvalidOperationException("Payments answered with an empty body.");
        if (string.IsNullOrEmpty(body.CheckoutUrl))
        {
            throw new InvalidOperationException($"Payments answered without a checkout URL for order {orderId}.");
        }

        // Payments names the payment's id "id".
        return new PaymentResult.Ready(new PaymentInfo(body.Id, body.CheckoutUrl));
    }

    private sealed record PaymentBody(Guid Id, string? CheckoutUrl);
}
