using System.Net.Http.Json;

using NewStore.Catalog.Channels;
using NewStore.Catalog.Videos;

namespace NewStore.Catalog.Tests;

public class VideoEditTests(SeededCatalogAppFactory factory) : IClassFixture<SeededCatalogAppFactory>
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static Task<HttpResponseMessage> PatchAsync(HttpClient client, Guid id, object body) =>
        client.PatchAsJsonAsync($"/videos/{id}", body, Ct);

    private static async Task<PagedResult<VideoSummary>> SearchAsync(HttpClient client, string q) =>
        (await client.GetFromJsonAsync<PagedResult<VideoSummary>>($"/videos?q={q}", Ct))!;

    [Fact]
    public async Task My_draft_is_found_by_id_with_its_description_while_the_public_page_stays_404()
    {
        var studio = await Studio.OpenAsync(factory);
        var draft = await studio.AddVideoAsync("Rough cut", "Not ready yet.");

        var mine = (await studio.Client.GetFromJsonAsync<MyVideoDetails>($"/me/videos/{draft.Id}", Ct))!;

        Assert.Equal(new MyVideoDetails(draft.Id, "Rough cut", "Not ready yet.", "Draft", draft.CreatedAt, null, 0, null, null, true), mine);
        Assert.Equal(HttpStatusCode.NotFound, (await studio.Client.GetAsync($"/videos/{draft.Id}", Ct)).StatusCode);
    }

    [Fact]
    public async Task My_published_video_by_id_has_its_playback_and_thumbnail()
    {
        var studio = await Studio.OpenAsync(factory);
        var video = await studio.AddVideoAsync("Final cut");
        await Studio.PublishAsync(factory, video.Id);

        var mine = (await studio.Client.GetFromJsonAsync<MyVideoDetails>($"/me/videos/{video.Id}", Ct))!;

        Assert.Equal(("Published", 42), (mine.Status, mine.DurationSeconds));
        Assert.NotNull(mine.PublishedAt);
        Assert.Equal($"{KafkaSettings.MediaBaseUrl}/hls/{video.Id}/master.m3u8", mine.PlaybackUrl);
        Assert.Equal($"{KafkaSettings.MediaBaseUrl}/hls/{video.Id}/thumbnail.jpg", mine.ThumbnailUrl);
    }

    [Fact]
    public async Task Another_creators_video_is_the_same_404_as_an_unknown_one_on_my_read()
    {
        var owner = await Studio.OpenAsync(factory);
        var draft = await owner.AddVideoAsync("Secret draft");
        var published = await owner.AddVideoAsync("Public video");
        await Studio.PublishAsync(factory, published.Id);
        var other = await Studio.OpenAsync(factory);

        var unknown = await other.Client.GetAsync($"/me/videos/{Guid.NewGuid()}", Ct);
        var someoneElsesDraft = await other.Client.GetAsync($"/me/videos/{draft.Id}", Ct);
        var someoneElsesPublished = await other.Client.GetAsync($"/me/videos/{published.Id}", Ct);
        var malformed = await other.Client.GetAsync("/me/videos/not-a-guid", Ct);

        var expected = new ProblemReply("urn:newstore:problem:not-found", "Video not found.", 404);
        Assert.Equal(expected, await unknown.Content.ReadFromJsonAsync<ProblemReply>(Ct));
        Assert.Equal(expected, await someoneElsesDraft.Content.ReadFromJsonAsync<ProblemReply>(Ct));
        Assert.Equal(expected, await someoneElsesPublished.Content.ReadFromJsonAsync<ProblemReply>(Ct));
        Assert.Equal(expected, await malformed.Content.ReadFromJsonAsync<ProblemReply>(Ct));
    }

    [Fact]
    public async Task Anonymous_cannot_read_or_edit_a_video_as_mine()
    {
        using var anonymous = factory.CreateClient();
        var id = Guid.NewGuid();

        Assert.Equal(HttpStatusCode.Unauthorized, (await anonymous.GetAsync($"/me/videos/{id}", Ct)).StatusCode);
        Assert.Equal(HttpStatusCode.Unauthorized, (await PatchAsync(anonymous, id, new { title = "Nope" })).StatusCode);
    }

    [Fact]
    public async Task Creator_edits_the_title_and_description_of_a_draft()
    {
        var studio = await Studio.OpenAsync(factory);
        var draft = await studio.AddVideoAsync("Typo in teh title", "Old text.");

        var response = await PatchAsync(studio.Client, draft.Id, new { title = "  Typo in the title ", description = "New text." });

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var edited = (await response.Content.ReadFromJsonAsync<MyVideoDetails>(Ct))!;
        Assert.Equal(("Typo in the title", "New text.", "Draft"), (edited.Title, edited.Description, edited.Status));
        Assert.Equal(edited, await studio.Client.GetFromJsonAsync<MyVideoDetails>($"/me/videos/{draft.Id}", Ct));
        Assert.Equal("Typo in the title", Assert.Single((await studio.Client.GetFromJsonAsync<MyVideo[]>("/me/videos", Ct))!).Title);
    }

    [Fact]
    public async Task A_field_left_out_keeps_its_value()
    {
        var studio = await Studio.OpenAsync(factory);
        var draft = await studio.AddVideoAsync("Kept title", "Old text.");
        // Comments are on, and an edit that leaves the field out keeps them on: writing false whenever the field is absent fails here.
        var titleOnly = (await (await PatchAsync(studio.Client, draft.Id, new { title = "Kept title" })).Content.ReadFromJsonAsync<MyVideoDetails>(Ct))!;
        Assert.True(titleOnly.CommentsEnabled);
        (await PatchAsync(studio.Client, draft.Id, new { commentsEnabled = false })).EnsureSuccessStatusCode();

        var onlyDescription = (await (await PatchAsync(studio.Client, draft.Id, new { description = "" })).Content.ReadFromJsonAsync<MyVideoDetails>(Ct))!;
        var onlyTitle = (await (await PatchAsync(studio.Client, draft.Id, new { title = "New title" })).Content.ReadFromJsonAsync<MyVideoDetails>(Ct))!;

        // A left-out commentsEnabled binds as null, not false, and null writes nothing: the comments stay off through both edits.
        Assert.Equal(("Kept title", "", false), (onlyDescription.Title, onlyDescription.Description, onlyDescription.CommentsEnabled));
        Assert.Equal(("New title", "", false), (onlyTitle.Title, onlyTitle.Description, onlyTitle.CommentsEnabled));
    }

    [Fact]
    public async Task Edit_of_a_published_video_reaches_its_page_its_channel_page_and_search()
    {
        var studio = await Studio.OpenAsync(factory);
        var oldWord = $"oldword{Guid.NewGuid():N}";
        var newWord = $"newword{Guid.NewGuid():N}";
        var descriptionWord = $"trim{Guid.NewGuid():N}";
        var video = await studio.AddVideoAsync($"Throwing {oldWord}");
        await Studio.PublishAsync(factory, video.Id);
        using var anonymous = factory.CreateClient();
        // The video page and the channel page are now cached for 60 seconds; search is never cached (ADR 0009).
        Assert.Equal($"Throwing {oldWord}", (await anonymous.GetFromJsonAsync<VideoDetails>($"/videos/{video.Id}", Ct))!.Title);
        Assert.Equal($"Throwing {oldWord}", Assert.Single((await anonymous.GetFromJsonAsync<ChannelPage>($"/channels/{studio.Slug}", Ct))!.Videos.Items).Title);
        Assert.Equal(video.Id, Assert.Single((await SearchAsync(anonymous, oldWord)).Items).Id);

        (await PatchAsync(studio.Client, video.Id, new { title = $"Throwing {newWord}", description = $"Then {descriptionWord}." })).EnsureSuccessStatusCode();

        var page = (await anonymous.GetFromJsonAsync<VideoDetails>($"/videos/{video.Id}", Ct))!;
        Assert.Equal(($"Throwing {newWord}", $"Then {descriptionWord}."), (page.Title, page.Description));
        Assert.Equal($"Throwing {newWord}", Assert.Single((await anonymous.GetFromJsonAsync<ChannelPage>($"/channels/{studio.Slug}", Ct))!.Videos.Items).Title);
        Assert.Equal(video.Id, Assert.Single((await SearchAsync(anonymous, newWord)).Items).Id);
        Assert.Equal(video.Id, Assert.Single((await SearchAsync(anonymous, descriptionWord)).Items).Id);
        Assert.Empty((await SearchAsync(anonymous, oldWord)).Items);
    }

    [Fact]
    public async Task Another_creators_video_is_403_not_your_video_and_stays_unchanged()
    {
        var owner = await Studio.OpenAsync(factory);
        var draft = await owner.AddVideoAsync("Owner's draft", "Owner's words.");
        var published = await owner.AddVideoAsync("Owner's video", "Owner's words.");
        await Studio.PublishAsync(factory, published.Id);
        var other = await Studio.OpenAsync(factory);
        using var withoutChannel = factory.CreateClient().WithBearer(TestTokens.User(Guid.NewGuid(), "catalog"));

        foreach (var (client, id) in new[] { (other.Client, draft.Id), (other.Client, published.Id), (withoutChannel, published.Id) })
        {
            var response = await PatchAsync(client, id, new { title = "Hijacked" });

            Assert.Equal(HttpStatusCode.Forbidden, response.StatusCode);
            Assert.Equal("urn:newstore:problem:not-your-video", (await response.Content.ReadFromJsonAsync<ProblemReply>(Ct))!.Type);
            var mine = (await owner.Client.GetFromJsonAsync<MyVideoDetails>($"/me/videos/{id}", Ct))!;
            Assert.NotEqual("Hijacked", mine.Title);
        }
    }

    [Fact]
    public async Task Turning_comments_off_is_a_valid_edit_on_its_own()
    {
        var studio = await Studio.OpenAsync(factory);
        var video = await studio.AddVideoAsync("Quiet please", "No talking.");
        await Studio.PublishAsync(factory, video.Id);

        var response = await PatchAsync(studio.Client, video.Id, new { commentsEnabled = false });

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var edited = (await response.Content.ReadFromJsonAsync<MyVideoDetails>(Ct))!;
        Assert.Equal(("Quiet please", "No talking.", "Published", false), (edited.Title, edited.Description, edited.Status, edited.CommentsEnabled));
        Assert.Equal(edited, await studio.Client.GetFromJsonAsync<MyVideoDetails>($"/me/videos/{video.Id}", Ct));
    }

    [Fact]
    public async Task My_video_says_whether_comments_are_on()
    {
        var studio = await Studio.OpenAsync(factory);
        var draft = await studio.AddVideoAsync("Talk to me");
        var states = new List<bool>();

        states.Add((await studio.Client.GetFromJsonAsync<MyVideoDetails>($"/me/videos/{draft.Id}", Ct))!.CommentsEnabled);
        foreach (var commentsEnabled in new[] { false, true })
        {
            (await PatchAsync(studio.Client, draft.Id, new { commentsEnabled })).EnsureSuccessStatusCode();
            states.Add((await studio.Client.GetFromJsonAsync<MyVideoDetails>($"/me/videos/{draft.Id}", Ct))!.CommentsEnabled);
        }

        // On for a new video, then off, then on again: each answer is the row as the last edit left it.
        Assert.Equal([true, false, true], states);
    }

    [Fact]
    public async Task Another_creator_cannot_turn_my_comments_off()
    {
        var owner = await Studio.OpenAsync(factory);
        var video = await owner.AddVideoAsync("Owner's talk");
        await Studio.PublishAsync(factory, video.Id);
        var other = await Studio.OpenAsync(factory);
        using var withoutChannel = factory.CreateClient().WithBearer(TestTokens.User(Guid.NewGuid(), "catalog"));

        foreach (var client in new[] { other.Client, withoutChannel })
        {
            var response = await PatchAsync(client, video.Id, new { commentsEnabled = false });

            Assert.Equal(HttpStatusCode.Forbidden, response.StatusCode);
            Assert.Equal("urn:newstore:problem:not-your-video", (await response.Content.ReadFromJsonAsync<ProblemReply>(Ct))!.Type);
            Assert.True((await owner.Client.GetFromJsonAsync<MyVideoDetails>($"/me/videos/{video.Id}", Ct))!.CommentsEnabled);
        }
    }

    [Fact]
    public async Task Editing_an_unknown_video_is_404_not_found()
    {
        var studio = await Studio.OpenAsync(factory);

        var unknown = await PatchAsync(studio.Client, Guid.NewGuid(), new { title = "Nothing" });
        var malformed = await studio.Client.PatchAsJsonAsync("/videos/not-a-guid", new { title = "Nothing" }, Ct);

        foreach (var response in new[] { unknown, malformed })
        {
            Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
            Assert.Equal("urn:newstore:problem:not-found", (await response.Content.ReadFromJsonAsync<ProblemReply>(Ct))!.Type);
        }
    }

    public static TheoryData<string> InvalidEdits => new()
    {
        """{}""",
        """{"title":null,"description":null}""",
        """{"title":""}""",
        """{"title":"   "}""",
        $$"""{"title":"{{new string('t', Video.TitleMaxLength + 1)}}"}""",
        $$"""{"description":"{{new string('d', Video.DescriptionMaxLength + 1)}}"}""",
    };

    [Theory]
    [MemberData(nameof(InvalidEdits))]
    public async Task Invalid_edit_is_400_validation_and_changes_nothing(string body)
    {
        var studio = await Studio.OpenAsync(factory);
        var draft = await studio.AddVideoAsync("Steady", "Unchanged.");

        var response = await studio.Client.PatchAsync($"/videos/{draft.Id}", new StringContent(body, System.Text.Encoding.UTF8, "application/json"), Ct);

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        Assert.Equal("urn:newstore:problem:validation", (await response.Content.ReadFromJsonAsync<ProblemReply>(Ct))!.Type);
        var mine = (await studio.Client.GetFromJsonAsync<MyVideoDetails>($"/me/videos/{draft.Id}", Ct))!;
        Assert.Equal(("Steady", "Unchanged."), (mine.Title, mine.Description));
    }

    [Fact]
    public async Task An_edit_at_the_limits_is_accepted()
    {
        var studio = await Studio.OpenAsync(factory);
        var draft = await studio.AddVideoAsync("Short");

        var response = await PatchAsync(
            studio.Client, draft.Id, new { title = new string('t', Video.TitleMaxLength), description = new string('d', Video.DescriptionMaxLength) });

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
    }

    [Fact]
    public async Task Concurrent_edits_of_the_title_and_the_description_both_survive()
    {
        var studio = await Studio.OpenAsync(factory);
        var draft = await studio.AddVideoAsync("Start");

        // Each request sets only the columns it names, in one UPDATE, so neither overwrites the other's field.
        for (var round = 0; round < 10; round++)
        {
            var responses = await Task.WhenAll(
                PatchAsync(studio.Client, draft.Id, new { title = $"Title {round}" }),
                PatchAsync(studio.Client, draft.Id, new { description = $"Description {round}" }));
            Assert.All(responses, r => Assert.Equal(HttpStatusCode.OK, r.StatusCode));

            var mine = (await studio.Client.GetFromJsonAsync<MyVideoDetails>($"/me/videos/{draft.Id}", Ct))!;
            Assert.Equal(($"Title {round}", $"Description {round}"), (mine.Title, mine.Description));
        }
    }

    [Fact]
    public async Task Concurrent_edits_of_the_same_title_end_with_one_of_them_whole()
    {
        var studio = await Studio.OpenAsync(factory);
        var video = await studio.AddVideoAsync("Start");
        await Studio.PublishAsync(factory, video.Id);
        using var anonymous = factory.CreateClient();

        // Last write wins: both requests succeed, and the title is one of the two, never a mix and never the old one.
        var responses = await Task.WhenAll(
            PatchAsync(studio.Client, video.Id, new { title = "Left", description = "Left text." }),
            PatchAsync(studio.Client, video.Id, new { title = "Right", description = "Right text." }));

        Assert.All(responses, r => Assert.Equal(HttpStatusCode.OK, r.StatusCode));
        var mine = (await studio.Client.GetFromJsonAsync<MyVideoDetails>($"/me/videos/{video.Id}", Ct))!;
        Assert.Contains((mine.Title, mine.Description), new[] { ("Left", "Left text."), ("Right", "Right text.") });
        var page = (await anonymous.GetFromJsonAsync<VideoDetails>($"/videos/{video.Id}", Ct))!;
        Assert.Equal((mine.Title, mine.Description), (page.Title, page.Description));
    }
}
