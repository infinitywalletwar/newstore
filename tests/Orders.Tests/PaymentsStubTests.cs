using System.Globalization;
using System.Net.Http.Json;
using System.Text.Json;

namespace NewStore.Orders.Tests;

/// <summary>
/// Every Orders test pays through <see cref="PaymentsStub"/>, so the stub must refuse what Payments refuses. While it
/// accepted any amount, an edition at 0 passed every Orders test, and the real Payments refused every payment for it
/// (system review of 2026-12-24, finding P1). Payments' own side is <c>PaymentApiTests.An_amount_that_is_not_positive_is_400_at_amount</c>,
/// with the same status, field and message.
/// </summary>
public class PaymentsStubTests
{
    [Theory]
    [InlineData("0")]
    [InlineData("-0.01")]
    public async Task The_payments_stub_refuses_an_amount_that_is_not_positive_as_payments_does(string amount)
    {
        var ct = TestContext.Current.CancellationToken;
        var stub = new PaymentsStub(new CallLog());
        using var http = new HttpClient(stub.Handler) { BaseAddress = new Uri("http://payments.test") };
        var orderId = Guid.NewGuid();

        using var response = await http.PostAsJsonAsync("/payments", new
        {
            orderId,
            amount = decimal.Parse(amount, CultureInfo.InvariantCulture),
            returnUrl = "http://shop.test/orders/1",
        }, ct);

        // Payments' answer (PaymentEndpoints.CreateAsync): a 400 validation problem at `amount`.
        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        Assert.Equal("application/problem+json", response.Content.Headers.ContentType?.MediaType);
        using var body = JsonDocument.Parse(await response.Content.ReadAsStringAsync(ct));
        Assert.Equal("urn:newstore:problem:validation", body.RootElement.GetProperty("type").GetString());
        var errors = body.RootElement.GetProperty("errors").GetProperty("amount").EnumerateArray().Select(e => e.GetString());
        Assert.Equal(["amount must be positive."], errors);
        Assert.Null(stub.PaymentIdFor(orderId));
    }
}
