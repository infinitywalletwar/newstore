using System.Net.Http.Json;

using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

using NewStore.Catalog.Videos;

namespace NewStore.Catalog.Tests;

/// <summary>
/// The search box's suggestions, <c>GET /search/suggest?q=</c> (docs/requirements.md, V-6). The class shares one empty
/// database, so each test's titles start with a word no other test here uses.
/// </summary>
public sealed class SuggestTests(EmptyCatalogAppFactory factory) : IClassFixture<EmptyCatalogAppFactory>
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public async Task Titles_that_start_with_the_text_ignoring_case()
    {
        await PublishAsync("Kayak trip", "KAYAKING basics", "kayak", "Kayaks", "A kayak story", "Éclair at home", "ÉCLAIRS");

        // In the order of the lower-cased titles, code point by code point: "kayak", "kayak trip", "kayaking basics", "kayaks".
        Assert.Equal(["kayak", "Kayak trip", "KAYAKING basics", "Kayaks"], await SuggestAsync("kAY"));
        // Beyond ASCII too: the collation folds É to é whatever the database's locale is.
        Assert.Equal(["Éclair at home", "ÉCLAIRS"], await SuggestAsync("éCL"));
    }

    [Fact]
    public async Task At_most_eight_and_each_title_once()
    {
        // Two videos share a title; a title that differs only in case is another title, after it.
        await PublishAsync([.. Enumerable.Range(1, 10).Select(i => $"Bread {i:D2}"), "Bread 01", "bread 01"]);

        Assert.Equal(
            ["Bread 01", "bread 01", "Bread 02", "Bread 03", "Bread 04", "Bread 05", "Bread 06", "Bread 07"],
            await SuggestAsync("bread"));
    }

    [Fact]
    public async Task One_character_suggests_nothing()
    {
        await PublishAsync("Xylophone");
        using var client = factory.CreateClient();

        foreach (var query in new[] { "?q=x", "?q=%20x%20", "?q=", "" })
        {
            var response = await client.GetAsync($"/search/suggest{query}", Ct);
            Assert.Equal(HttpStatusCode.OK, response.StatusCode);
            Assert.Equal("[]", await response.Content.ReadAsStringAsync(Ct));
        }

        Assert.Equal(["Xylophone"], await SuggestAsync(" xy "));
    }

    [Fact]
    public async Task A_percent_sign_is_text_not_a_pattern()
    {
        await PublishAsync("50% off", "500 reasons", "5_0 things", "5x0 ways");

        // As the list's search treats them (both escape with VideoQueries.EscapeLike): % and _ are the characters typed, not wildcards.
        Assert.Equal(["50% off"], await SuggestAsync("50%"));
        Assert.Equal(["5_0 things"], await SuggestAsync("5_0"));
    }

    [Fact]
    public async Task A_draft_is_never_suggested()
    {
        await PublishAsync("Zebra crossing");
        await CatalogRows.DraftAsync(factory, await CatalogRows.ChannelAsync(factory), "Zebra draft");

        Assert.Equal(["Zebra crossing"], await SuggestAsync("zebra"));
    }

    [Fact]
    public async Task Text_longer_than_any_title_suggests_nothing()
    {
        // A title holds at most 120 characters, so 121 start none; 120 still find the title they spell.
        var longest = "Quiet " + new string('q', 114);
        await PublishAsync(longest);

        Assert.Equal([longest], await SuggestAsync(longest));
        Assert.Empty(await SuggestAsync(longest + "q"));
    }

    [Fact]
    public async Task Text_too_short_or_too_long_asks_the_database_nothing()
    {
        // CommandRecorder (QueryPlans.cs, shared with the plan tests) keeps every query this context sends.
        var recorder = new CommandRecorder();
        await using var db = await RecordingContextAsync(recorder);

        Assert.Empty(await VideoQueries.SuggestAsync(db, "q", Ct));
        Assert.Empty(await VideoQueries.SuggestAsync(db, new string('q', 121), Ct));
        Assert.Empty(recorder.Commands);

        // A text that may start a title does reach the database, so the recorder would have seen the two above.
        await VideoQueries.SuggestAsync(db, "qq", Ct);
        Assert.Single(recorder.Commands);
    }

    [Fact]
    public async Task A_NUL_character_suggests_nothing()
    {
        await PublishAsync("Null island");

        // Trim leaves U+0000 alone, so "%00%00" is two characters; PostgreSQL's text cannot hold one, so no title starts with it.
        Assert.Empty(await SuggestAsync("\0\0"));
        Assert.Empty(await SuggestAsync("Nu\0"));
    }

    private async Task PublishAsync(params string[] titles)
    {
        var channelId = await CatalogRows.ChannelAsync(factory);
        foreach (var title in titles)
        {
            await CatalogRows.PublishedAsync(factory, channelId, title);
        }
    }

    /// <summary>A context on the app's database that records its queries; the app has migrated the database when it started.</summary>
    private async Task<CatalogDbContext> RecordingContextAsync(CommandRecorder recorder)
    {
        // Asking the app for a context starts it, and starting it migrates the database. The connection string is the
        // factory's own setting: the one a context gives back has no password (Npgsql's Persist Security Info is off).
        await using var scope = factory.Services.CreateAsyncScope();
        _ = scope.ServiceProvider.GetRequiredService<CatalogDbContext>();
        return new CatalogDbContext(new DbContextOptionsBuilder<CatalogDbContext>()
            .UseNpgsql(factory.Settings["ConnectionStrings:Catalog"])
            .UseSnakeCaseNamingConvention()
            .AddInterceptors(recorder)
            .Options);
    }

    private async Task<List<string>> SuggestAsync(string q)
    {
        using var client = factory.CreateClient();
        return (await client.GetFromJsonAsync<List<string>>($"/search/suggest?q={Uri.EscapeDataString(q)}", Ct))!;
    }
}
