using System.Globalization;
using System.Net;

namespace NewStore.FakePay.Sessions;

/// <summary>
/// The hosted checkout page: the amount, a Pay button, a Decline button and, after a decline, an error. It is the provider's page,
/// so it has FakePay's own look, not the store's. It loads nothing (the style is inline, the icons are inline SVG and there is no
/// script), so it works offline. Every value a caller of the API controls (the session id, the order id, the error) is HTML-encoded.
/// </summary>
internal static partial class CheckoutPage
{
    /// <summary>FakePay has one merchant, so its name is a constant here, where a real provider reads it from the merchant's account.</summary>
    private const string Merchant = "newstore";

    public static string Render(CheckoutSession session, string? error = null)
    {
        var id = WebUtility.HtmlEncode(session.Id);
        var amount = session.Amount.ToString("F2", CultureInfo.InvariantCulture);
        var errorHtml = error is null
            ? ""
            : $"""<div class="alert">{AlertIcon}<p data-testid="fakepay-error" role="alert">{WebUtility.HtmlEncode(error)}</p></div>""";

        // Payments puts the order id in every session it creates. The API does not require metadata, so the row is left out without it.
        var orderHtml = session.Metadata.TryGetValue("orderId", out var orderId)
            ? $"""<div><dt>Order</dt><dd><code>{WebUtility.HtmlEncode(orderId)}</code></dd></div>"""
            : "";

        // UTC, said so: without a script the page cannot know the buyer's time zone.
        var expires = session.ExpiresAt.UtcDateTime;
        var expiresIso = expires.ToString("yyyy-MM-dd'T'HH:mm:ss'Z'", CultureInfo.InvariantCulture);
        var expiresText = expires.ToString("HH:mm 'UTC,' d MMM yyyy", CultureInfo.InvariantCulture);

        return Page($"Pay {Merchant}", wide: true, $"""
            <main class="sheet">
              <section class="summary" aria-label="Summary">
                <p class="merchant"><span class="avatar" aria-hidden="true">{Merchant[0]}</span>{Merchant}</p>
                <h1>Pay {Merchant}</h1>
                <p class="amount"><strong data-testid="fakepay-amount">{amount}</strong></p>
                <dl class="details">
                  {orderHtml}
                  <div><dt>Expires</dt><dd><time datetime="{expiresIso}">{expiresText}</time></dd></div>
                </dl>
              </section>
              <section class="panel" aria-labelledby="panel-title">
                <h2 id="panel-title">Pay with a test card</h2>
                <p class="note">{InfoIcon}<span>This is a test checkout, so no real card is charged.</span></p>
                {errorHtml}
                <form method="post" action="/checkout/{id}/pay"><button type="submit" data-testid="fakepay-pay" class="primary" aria-describedby="pay-help">Pay</button></form>
                <p class="help" id="pay-help">Approves the payment and sends you back to {Merchant}.</p>
                <form method="post" action="/checkout/{id}/decline"><button type="submit" data-testid="fakepay-decline" class="secondary" aria-describedby="decline-help">Decline</button></form>
                <p class="help" id="decline-help">Simulates a refused card. You stay on this page and can still pay.</p>
              </section>
            </main>
            """);
    }

    /// <summary>The page for a session that can no longer be paid: completed, or past its expiry.</summary>
    public static string Closed(CheckoutSession session)
    {
        // A session is shown here while still open only when its time ran out before the sweeper marked it, so "not complete"
        // means expired. The sentence keeps the stored status, as it always has.
        var (status, icon, heading, hint) = session.Status == SessionStatus.Complete
            ? ("ok", DoneIcon, "Payment complete", $"Nothing more to do here. Go back to {Merchant} to see your order.")
            : ("late", ClockIcon, "Checkout expired", $"The time to pay ran out, so nothing was charged. Go back to {Merchant} to see your order.");

        return Page($"{heading} &middot; {Merchant}", wide: false, $"""
            <main class="sheet">
              <section class="closed">
                <span class="status {status}">{icon}</span>
                <h1>{heading}</h1>
                <p data-testid="fakepay-closed">This session is {session.Status.ToString().ToLowerInvariant()}.</p>
                <p class="help">{hint}</p>
              </section>
            </main>
            """);
    }

    /// <summary>The shell both pages share: FakePay's bar with the test-mode badge, the page's main part and the footer.</summary>
    private static string Page(string title, bool wide, string main) => $"""
        <!doctype html>
        <html lang="en">
        <head>
        <meta charset="utf-8">
        <meta name="viewport" content="width=device-width, initial-scale=1">
        <meta name="color-scheme" content="dark">
        <title>{title} &middot; FakePay</title>
        <style>{Style}</style>
        </head>
        <body>
        <div class="frame {(wide ? "wide" : "narrow")}">
          <header class="top">
            <span class="brand">{Mark}FakePay</span>
            <span class="badge">Test mode</span>
          </header>
          {main}
          <footer class="foot">Powered by <strong>FakePay</strong></footer>
        </div>
        </body>
        </html>
        """;
}
