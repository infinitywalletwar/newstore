using System.Globalization;
using System.Text.RegularExpressions;

using NewStore.FakePay.Sessions;

namespace NewStore.FakePay.Tests;

/// <summary>
/// The checkout page's contract: what the browser tests click and read (<c>tests/e2e</c>), the forms the buttons post, the status
/// codes, the encoding of every value a caller controls, and a page that loads nothing from the network.
/// </summary>
public class CheckoutPageTests
{
    private const string Declined = "Your card was declined. Try again.";

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public async Task Open_page_has_the_amount_and_a_pay_and_a_decline_form()
    {
        await using var app = new FakePayApp();
        using var client = app.CreateApiClient();
        var session = await app.CreateSessionAsync(client);

        using var response = await client.GetAsync($"/checkout/{session.Id}", Ct);
        var html = await response.Content.ReadAsStringAsync(Ct);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal("text/html", response.Content.Headers.ContentType?.ToString());
        Assert.Equal("strong", Markup.Name(Markup.Tag(html, "fakepay-amount")));
        Assert.Equal("12.50", Markup.Text(html, "fakepay-amount"));
        AssertSubmitButton(html, "fakepay-pay", $"/checkout/{session.Id}/pay");
        AssertSubmitButton(html, "fakepay-decline", $"/checkout/{session.Id}/decline");
        Assert.DoesNotContain("data-testid=\"fakepay-error\"", html, StringComparison.Ordinal);

        // Pay comes first in the document, so the keyboard reaches it first.
        Assert.True(Markup.Position(html, "fakepay-pay") < Markup.Position(html, "fakepay-decline"));
    }

    [Fact]
    public async Task Declined_page_shows_the_error_as_an_alert_above_the_buttons()
    {
        await using var app = new FakePayApp();
        using var client = app.CreateApiClient();
        var session = await app.CreateSessionAsync(client);

        using var response = await client.PostAsync($"/checkout/{session.Id}/decline", content: null, Ct);
        var html = await response.Content.ReadAsStringAsync(Ct);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal("text/html", response.Content.Headers.ContentType?.ToString());
        var error = Markup.Tag(html, "fakepay-error");
        Assert.Equal("p", Markup.Name(error));
        Assert.Equal("alert", Markup.Attribute(error, "role"));
        Assert.Equal(Declined, Markup.Text(html, "fakepay-error"));
        Assert.True(Markup.Position(html, "fakepay-error") < Markup.Position(html, "fakepay-pay"));
        AssertSubmitButton(html, "fakepay-pay", $"/checkout/{session.Id}/pay");
        AssertSubmitButton(html, "fakepay-decline", $"/checkout/{session.Id}/decline");
    }

    [Fact]
    public async Task Completed_session_shows_the_closed_page_with_409()
    {
        await using var app = new FakePayApp();
        using var client = app.CreateApiClient();
        var session = await app.CreateSessionAsync(client);
        using var pay = await client.PostAsync($"/checkout/{session.Id}/pay", content: null, Ct);

        await AssertClosedAsync(client, session.Id, "This session is complete.");
    }

    [Fact]
    public async Task Expired_session_shows_the_closed_page_with_409()
    {
        await using var app = new FakePayApp();
        using var client = app.CreateApiClient();
        var session = await app.CreateSessionAsync(client);

        // The sweeper marks the session expired, then sends the webhook: once the webhook is here, the status is Expired.
        app.Clock.Advance(TimeSpan.FromMinutes(31));
        await app.WaitForWebhooksAsync(1);

        await AssertClosedAsync(client, session.Id, "This session is expired.");
    }

    [Theory]
    [InlineData("12.5", "12.50")]
    [InlineData("1234.5", "1234.50")]
    [InlineData("0.1", "0.10")]
    public void Amount_has_two_decimals_a_point_and_no_grouping(string amount, string shown)
    {
        var html = CheckoutPage.Render(Session(amount: decimal.Parse(amount, CultureInfo.InvariantCulture)));

        Assert.Equal(shown, Markup.Text(html, "fakepay-amount"));
    }

    [Fact]
    public void Values_a_caller_controls_are_html_encoded()
    {
        const string hostile = "\"><script>alert(1)</script>'&";
        var encoded = WebUtility.HtmlEncode(hostile);
        var session = Session(id: hostile, metadata: new Dictionary<string, string> { ["orderId"] = hostile });

        var html = CheckoutPage.Render(session, error: hostile);

        Assert.DoesNotContain("<script", html, StringComparison.OrdinalIgnoreCase);
        Assert.Equal($"/checkout/{encoded}/pay", Markup.Attribute(Markup.EnclosingForm(html, "fakepay-pay"), "action"));
        Assert.Equal($"/checkout/{encoded}/decline", Markup.Attribute(Markup.EnclosingForm(html, "fakepay-decline"), "action"));
        Assert.Equal(encoded, Markup.Text(html, "fakepay-error"));
    }

    public static TheoryData<string> Pages => ["open", "declined", "complete", "expired"];

    [Theory]
    [MemberData(nameof(Pages))]
    public void Page_runs_no_script_and_loads_nothing_from_the_network(string page)
    {
        var html = Render(page);

        Assert.DoesNotContain("<script", html, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("<link", html, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("http://", html, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("https://", html, StringComparison.OrdinalIgnoreCase);
    }

    [Theory]
    [MemberData(nameof(Pages))]
    public void Page_fits_a_phone_and_its_title_names_the_merchant(string page)
    {
        var html = Render(page);

        var viewport = Assert.Single(Regex.Matches(html, @"<meta\s[^>]*name=""viewport""[^>]*>")).Value;
        Assert.Contains("width=device-width", Markup.Attribute(viewport, "content"), StringComparison.Ordinal);
        var title = Regex.Match(html, "<title>([^<]+)</title>").Groups[1].Value;
        Assert.Contains("newstore", title, StringComparison.Ordinal);
        Assert.Contains("FakePay", title, StringComparison.Ordinal);
    }

    [Theory]
    [MemberData(nameof(Pages))]
    public void Page_says_it_is_in_test_mode(string page) =>
        Assert.Contains("Test mode", Render(page), StringComparison.Ordinal);

    [Fact]
    public void Open_page_names_the_order_and_when_the_session_expires()
    {
        var html = CheckoutPage.Render(Session());

        Assert.Contains(">Order<", html, StringComparison.Ordinal);
        Assert.Contains("o-1", html, StringComparison.Ordinal);
        Assert.Contains("""<time datetime="2026-12-22T14:32:00Z">""", html, StringComparison.Ordinal);
        Assert.Contains("14:32 UTC", html, StringComparison.Ordinal);
    }

    [Fact]
    public void Open_page_leaves_the_order_out_when_the_metadata_has_none()
    {
        var html = CheckoutPage.Render(Session(metadata: new Dictionary<string, string>()));

        Assert.DoesNotContain(">Order<", html, StringComparison.Ordinal);
    }

    /// <summary>A submit button with this test id, inside a form that posts to <paramref name="action"/>.</summary>
    private static void AssertSubmitButton(string html, string testId, string action)
    {
        var button = Markup.Tag(html, testId);
        Assert.Equal("button", Markup.Name(button));
        Assert.Equal("submit", Markup.Attribute(button, "type"));
        var form = Markup.EnclosingForm(html, testId);
        Assert.Equal("post", Markup.Attribute(form, "method"));
        Assert.Equal(action, Markup.Attribute(form, "action"));
    }

    private static async Task AssertClosedAsync(HttpClient client, string sessionId, string sentence)
    {
        using var response = await client.GetAsync($"/checkout/{sessionId}", Ct);
        var html = await response.Content.ReadAsStringAsync(Ct);

        Assert.Equal(HttpStatusCode.Conflict, response.StatusCode);
        Assert.Equal("text/html", response.Content.Headers.ContentType?.ToString());
        Assert.Equal("p", Markup.Name(Markup.Tag(html, "fakepay-closed")));
        Assert.Equal(sentence, Markup.Text(html, "fakepay-closed"));
        Assert.DoesNotContain("data-testid=\"fakepay-pay\"", html, StringComparison.Ordinal);
    }

    private static string Render(string page) => page switch
    {
        "open" => CheckoutPage.Render(Session()),
        "declined" => CheckoutPage.Render(Session(), Declined),
        "complete" => CheckoutPage.Closed(Session(status: SessionStatus.Complete)),
        "expired" => CheckoutPage.Closed(Session(status: SessionStatus.Expired)),
        _ => throw new ArgumentOutOfRangeException(nameof(page), page, "No such page."),
    };

    /// <summary>A session as Payments creates it: absolute return URLs, which the page must not print, and the order id in the metadata.</summary>
    private static CheckoutSession Session(
        string id = "cs_test",
        decimal amount = 12.50m,
        Dictionary<string, string>? metadata = null,
        SessionStatus status = SessionStatus.Open) =>
        new(
            id,
            amount,
            SuccessUrl: "http://shop.test/done",
            CancelUrl: "http://shop.test/cancel",
            ExpiresAt: new DateTimeOffset(2026, 12, 22, 14, 32, 0, TimeSpan.Zero),
            Metadata: metadata ?? new Dictionary<string, string> { ["orderId"] = "o-1" },
            status);
}
