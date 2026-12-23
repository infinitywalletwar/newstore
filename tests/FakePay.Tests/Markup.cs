using System.Text.RegularExpressions;

namespace NewStore.FakePay.Tests;

/// <summary>
/// Reads the checkout page's markup the way the browser tests find it: by <c>data-testid</c>. Regular expressions are enough for
/// a page FakePay writes itself, and they keep the test project free of an HTML parser package.
/// </summary>
internal static class Markup
{
    /// <summary>The opening tag of the one element with this test id, such as <c>&lt;button type="submit" data-testid="fakepay-pay"&gt;</c>.</summary>
    public static string Tag(string html, string testId) =>
        Assert.Single(Regex.Matches(html, $@"<[a-z]+\b[^>]*\sdata-testid=""{testId}""[^>]*>")).Value;

    /// <summary>The element's name: <c>button</c> for <c>&lt;button …&gt;</c>.</summary>
    public static string Name(string tag) => Regex.Match(tag, "^<([a-z]+)").Groups[1].Value;

    /// <summary>The value of the tag's attribute, as written (still HTML-encoded), or null when the tag has none.</summary>
    public static string? Attribute(string tag, string name)
    {
        var match = Regex.Match(tag, $@"\s{name}=""([^""]*)""");
        return match.Success ? match.Groups[1].Value : null;
    }

    /// <summary>The text of the element with this test id, as written. The element must hold only text, no child element.</summary>
    public static string Text(string html, string testId)
    {
        var tag = Tag(html, testId);
        var start = html.IndexOf(tag, StringComparison.Ordinal) + tag.Length;
        var end = html.IndexOf('<', start);
        Assert.Equal($"</{Name(tag)}>", html.Substring(end, Name(tag).Length + 3));
        return html[start..end];
    }

    /// <summary>The opening tag of the form that holds the element with this test id. Forms cannot nest, so it is the last one opened before it.</summary>
    public static string EnclosingForm(string html, string testId)
    {
        var at = Position(html, testId);
        var start = html.LastIndexOf("<form", at, StringComparison.Ordinal);
        Assert.True(start >= 0 && html.IndexOf("</form>", start, StringComparison.Ordinal) > at, $"{testId} is not inside a form.");
        return html[start..(html.IndexOf('>', start) + 1)];
    }

    /// <summary>Where the element with this test id starts, to compare the order of two elements in the document.</summary>
    public static int Position(string html, string testId) => html.IndexOf(Tag(html, testId), StringComparison.Ordinal);
}
