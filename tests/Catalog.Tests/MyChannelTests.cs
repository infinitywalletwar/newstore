using System.Net.Http.Json;

using NewStore.Catalog.Channels;
using NewStore.Catalog.Videos;

namespace NewStore.Catalog.Tests;

public class MyChannelTests(SeededCatalogAppFactory factory) : IClassFixture<SeededCatalogAppFactory>
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static Task<HttpResponseMessage> PatchAsync(HttpClient client, object body) =>
        client.PatchAsJsonAsync("/me/channel", body, Ct);

    [Fact]
    public async Task My_channel_is_404_no_channel_when_I_have_none()
    {
        using var client = factory.CreateClient().WithBearer(TestTokens.User(Guid.NewGuid(), "catalog"));

        var response = await client.GetAsync("/me/channel", Ct);

        Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
        Assert.Equal("application/problem+json", response.Content.Headers.ContentType?.MediaType);
        Assert.Equal("urn:newstore:problem:no-channel", (await response.Content.ReadFromJsonAsync<ProblemReply>(Ct))!.Type);
    }

    [Fact]
    public async Task My_channel_is_the_one_I_opened()
    {
        var studio = await Studio.OpenAsync(factory, "Clay Corner", "Pots and bowls.");

        var channel = (await studio.Client.GetFromJsonAsync<MyChannel>("/me/channel", Ct))!;

        Assert.Equal(("Clay Corner", studio.Slug, "Pots and bowls."), (channel.Name, channel.Slug, channel.Description));
        Assert.True(channel.CreatedAt > DateTimeOffset.UtcNow.AddMinutes(-1));
        var page = (await factory.CreateClient().GetFromJsonAsync<ChannelPage>($"/channels/{studio.Slug}", Ct))!;
        Assert.Equal(page.Id, channel.Id);
    }

    [Fact]
    public async Task Anonymous_cannot_read_or_edit_a_channel_as_mine()
    {
        using var anonymous = factory.CreateClient();

        Assert.Equal(HttpStatusCode.Unauthorized, (await anonymous.GetAsync("/me/channel", Ct)).StatusCode);
        Assert.Equal(HttpStatusCode.Unauthorized, (await PatchAsync(anonymous, new { name = "Nope" })).StatusCode);
    }

    [Fact]
    public async Task Editing_my_channel_changes_its_name_and_description_and_never_its_slug()
    {
        var studio = await Studio.OpenAsync(factory, "Old Name", "Old words.");

        // A slug in the body is not a field of the request, so it changes nothing.
        var response = await PatchAsync(studio.Client, new { name = "  New Name ", description = "New words.", slug = "taken-over" });

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var edited = (await response.Content.ReadFromJsonAsync<MyChannel>(Ct))!;
        Assert.Equal(("New Name", studio.Slug, "New words."), (edited.Name, edited.Slug, edited.Description));
        Assert.Equal(edited, await studio.Client.GetFromJsonAsync<MyChannel>("/me/channel", Ct));
        Assert.Equal(HttpStatusCode.NotFound, (await studio.Client.GetAsync("/channels/taken-over", Ct)).StatusCode);
    }

    [Fact]
    public async Task A_field_left_out_keeps_its_value()
    {
        var studio = await Studio.OpenAsync(factory, "Kept Name", "Old words.");

        var onlyDescription = (await (await PatchAsync(studio.Client, new { description = "" })).Content.ReadFromJsonAsync<MyChannel>(Ct))!;
        var onlyName = (await (await PatchAsync(studio.Client, new { name = "Renamed" })).Content.ReadFromJsonAsync<MyChannel>(Ct))!;

        Assert.Equal(("Kept Name", ""), (onlyDescription.Name, onlyDescription.Description));
        Assert.Equal(("Renamed", ""), (onlyName.Name, onlyName.Description));
    }

    [Fact]
    public async Task Editing_a_channel_I_do_not_have_is_404_no_channel()
    {
        using var client = factory.CreateClient().WithBearer(TestTokens.User(Guid.NewGuid(), "catalog"));

        var response = await PatchAsync(client, new { name = "Ghost" });

        Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
        Assert.Equal("urn:newstore:problem:no-channel", (await response.Content.ReadFromJsonAsync<ProblemReply>(Ct))!.Type);
    }

    public static TheoryData<string> InvalidEdits => new()
    {
        """{}""",
        """{"name":null,"description":null}""",
        """{"name":""}""",
        """{"name":"   "}""",
        $$"""{"name":"{{new string('n', Channel.NameMaxLength + 1)}}"}""",
        $$"""{"description":"{{new string('d', Channel.DescriptionMaxLength + 1)}}"}""",
    };

    [Theory]
    [MemberData(nameof(InvalidEdits))]
    public async Task Invalid_edit_is_400_validation_and_changes_nothing(string body)
    {
        var studio = await Studio.OpenAsync(factory, "Steady", "Unchanged.");

        var response = await studio.Client.PatchAsync("/me/channel", new StringContent(body, System.Text.Encoding.UTF8, "application/json"), Ct);

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        Assert.Equal("urn:newstore:problem:validation", (await response.Content.ReadFromJsonAsync<ProblemReply>(Ct))!.Type);
        var channel = (await studio.Client.GetFromJsonAsync<MyChannel>("/me/channel", Ct))!;
        Assert.Equal(("Steady", "Unchanged."), (channel.Name, channel.Description));
    }

    [Fact]
    public async Task An_edit_at_the_limits_is_accepted()
    {
        var studio = await Studio.OpenAsync(factory);
        var name = new string('n', Channel.NameMaxLength);
        var description = new string('d', Channel.DescriptionMaxLength);

        var response = await PatchAsync(studio.Client, new { name, description });

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
    }

    [Fact]
    public async Task Editing_my_channel_drops_its_cached_page_and_its_videos_pages()
    {
        var studio = await Studio.OpenAsync(factory, "Before Rename", "Before.");
        var video = await studio.AddVideoAsync("Glazing basics");
        await Studio.PublishAsync(factory, video.Id);
        using var anonymous = factory.CreateClient();
        // Both answers are now cached for 60 seconds, and both carry the channel's name.
        Assert.Equal("Before Rename", (await anonymous.GetFromJsonAsync<ChannelPage>($"/channels/{studio.Slug}", Ct))!.Name);
        Assert.Equal("Before Rename", (await anonymous.GetFromJsonAsync<VideoDetails>($"/videos/{video.Id}", Ct))!.Channel.Name);

        (await PatchAsync(studio.Client, new { name = "After Rename", description = "After." })).EnsureSuccessStatusCode();

        var page = (await anonymous.GetFromJsonAsync<ChannelPage>($"/channels/{studio.Slug}", Ct))!;
        Assert.Equal(("After Rename", "After."), (page.Name, page.Description));
        Assert.Equal("After Rename", Assert.Single(page.Videos.Items).Channel.Name);
        Assert.Equal("After Rename", (await anonymous.GetFromJsonAsync<VideoDetails>($"/videos/{video.Id}", Ct))!.Channel.Name);
    }

    [Fact]
    public async Task Concurrent_edits_of_the_name_and_the_description_both_survive()
    {
        var studio = await Studio.OpenAsync(factory);

        // Each request sets only the columns it names, in one UPDATE, so neither overwrites the other's field.
        for (var round = 0; round < 10; round++)
        {
            var responses = await Task.WhenAll(
                PatchAsync(studio.Client, new { name = $"Name {round}" }),
                PatchAsync(studio.Client, new { description = $"Description {round}" }));
            Assert.All(responses, r => Assert.Equal(HttpStatusCode.OK, r.StatusCode));

            var channel = (await studio.Client.GetFromJsonAsync<MyChannel>("/me/channel", Ct))!;
            Assert.Equal(($"Name {round}", $"Description {round}"), (channel.Name, channel.Description));
        }
    }
}
