using System.Net.Http.Json;
using System.Text.Json;

using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using Microsoft.Extensions.DependencyInjection;

using NewStore.Catalog.Videos;
using NewStore.Contracts.Catalog;
using NewStore.Messaging.Outbox;

namespace NewStore.Catalog.Tests;

/// <summary>A video's category and tags: how a creator sets them, what the database keeps and how search reads the tags.</summary>
public sealed class CategoryTests(SeededCatalogAppFactory factory, PostgresServer postgres, KafkaServer kafka)
    : IClassFixture<SeededCatalogAppFactory>
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public async Task A_new_video_is_Other()
    {
        var studio = await Studio.OpenAsync(factory);
        var video = await studio.AddVideoAsync("No category given");
        await Studio.PublishAsync(factory, video.Id);

        var details = (await studio.Client.GetFromJsonAsync<VideoDetails>($"/videos/{video.Id}", Ct))!;

        Assert.Equal(VideoCategories.Other, details.Category);
        Assert.Empty(details.Tags);
    }

    [Fact]
    public async Task A_category_outside_the_list_is_a_validation_problem()
    {
        var studio = await Studio.OpenAsync(factory);
        var video = await studio.AddVideoAsync("Categorised later");

        var unknown = await studio.Client.PostAsJsonAsync("/videos", new CreateVideoRequest("Cooking show", null, "Cooking"), Ct);
        // The list holds display names, compared exactly: the web app sends "Film and animation", never a slug or another case.
        var lowerCase = await studio.Client.PatchAsJsonAsync($"/videos/{video.Id}", new UpdateVideoRequest(null, null, "film and animation"), Ct);
        var displayName = await studio.Client.PostAsJsonAsync("/videos", new CreateVideoRequest("Short film", null, "Film and animation"), Ct);

        await ProblemAssert.ValidationAsync(unknown, "category");
        await ProblemAssert.ValidationAsync(lowerCase, "category");
        Assert.Equal(HttpStatusCode.Created, displayName.StatusCode);
        Assert.Equal("Film and animation", await CategoryAsync((await displayName.Content.ReadFromJsonAsync<MyVideo>(Ct))!.Id));
    }

    [Fact]
    public async Task Eleven_tags_or_a_tag_of_31_characters_is_a_validation_problem()
    {
        var studio = await Studio.OpenAsync(factory);
        string[] tenAtTheLimit = [.. Enumerable.Range(0, 10).Select(i => $"{i}".PadRight(Video.TagMaxLength, 't'))];

        var eleven = await studio.Client.PostAsJsonAsync(
            "/videos", new CreateVideoRequest("Too many tags", null, Tags: [.. tenAtTheLimit, "eleventh"]), Ct);
        var tooLong = await studio.Client.PostAsJsonAsync(
            "/videos", new CreateVideoRequest("Long tag", null, Tags: [new string('t', Video.TagMaxLength + 1)]), Ct);
        var limits = await studio.Client.PostAsJsonAsync("/videos", new CreateVideoRequest("Ten tags", null, Tags: tenAtTheLimit), Ct);

        await ProblemAssert.ValidationAsync(eleven, "tags");
        await ProblemAssert.ValidationAsync(tooLong, "tags");
        Assert.Equal(HttpStatusCode.Created, limits.StatusCode);
    }

    [Fact]
    public async Task Search_finds_a_video_by_its_tag()
    {
        var studio = await Studio.OpenAsync(factory);
        var response = await studio.Client.PostAsJsonAsync(
            "/videos", new CreateVideoRequest("Untitled reel", null, "Music", ["Xylophone Lessons"]), Ct);
        var video = (await response.Content.ReadFromJsonAsync<MyVideo>(Ct))!;
        await Studio.PublishAsync(factory, video.Id);
        // The video page is cached from this read on, so the read after the edit shows whether the edit dropped it.
        var before = (await studio.Client.GetFromJsonAsync<VideoDetails>($"/videos/{video.Id}", Ct))!;

        var byTag = await SearchAsync(studio.Client, "xylophone");
        (await studio.Client.PatchAsJsonAsync($"/videos/{video.Id}", new UpdateVideoRequest(null, null, "Education", ["quokka"]), Ct))
            .EnsureSuccessStatusCode();
        var after = (await studio.Client.GetFromJsonAsync<VideoDetails>($"/videos/{video.Id}", Ct))!;
        var byNewTag = await SearchAsync(studio.Client, "quokka");
        var byOldTag = await SearchAsync(studio.Client, "xylophone");

        Assert.Equal("Music", before.Category);
        Assert.Equal(["Xylophone Lessons"], before.Tags);
        Assert.Equal("Education", after.Category);
        Assert.Equal(["quokka"], after.Tags);
        Assert.Equal([video.Id], byTag.Items.Select(v => v.Id));
        Assert.Equal([video.Id], byNewTag.Items.Select(v => v.Id));
        Assert.Empty(byOldTag.Items);
    }

    [Fact]
    public async Task Changing_a_category_enqueues_a_snapshot()
    {
        var studio = await Studio.OpenAsync(factory);
        var video = await studio.AddVideoAsync("Becomes music");

        var response = await studio.Client.PatchAsJsonAsync($"/videos/{video.Id}", new UpdateVideoRequest(null, null, "Music"), Ct);

        response.EnsureSuccessStatusCode();
        var versions = await SnapshotVersionsAsync(video.Id);
        Assert.Equal("Music", await CategoryAsync(video.Id));
        Assert.Equal([1L, 2L], versions);
    }

    [Fact]
    public async Task The_migration_applies_to_a_database_with_videos()
    {
        // A database of its own, migrated by hand: the class's app has its database migrated and seeded already.
        await using var fresh = new PostgresCatalogAppFactory(postgres, kafka);
        await fresh.InitializeAsync();
        await using var scope = fresh.Services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<CatalogDbContext>();
        var migrator = db.GetService<IMigrator>();
        var channelId = Guid.NewGuid();
        var oldVideo = Guid.NewGuid();
        var oldCodesVideo = Guid.NewGuid();
        // One of the sample catalog's fixed ids (Pixel Forge's first video): the migration gives a seeded stack its categories.
        var sampleVideo = Guid.Parse("00000000-0000-7000-8001-000000000031");

        // The database as A3 left it, with a video in it.
        await migrator.MigrateAsync("20261223230429_Snapshots", Ct);
        await db.Database.ExecuteSqlAsync(
            $"""
            INSERT INTO channels (id, creator_id, name, slug, description, created_at)
            VALUES ({channelId}, {Guid.NewGuid()}, 'Old', 'old-channel', '', now());
            INSERT INTO videos (id, channel_id, title, description, duration_seconds, status, created_at, published_at)
            VALUES ({oldVideo}, {channelId}, 'Lighthouse keeping', '', 60, 'Published', now(), now()),
                   ({sampleVideo}, {channelId}, 'Lighthouse tilemaps', '', 60, 'Published', now(), now());
            """, Ct);

        await migrator.MigrateAsync(null, Ct);

        // Code from before this change (a rollback) names only the columns it knows; the defaults fill the new ones.
        await db.Database.ExecuteSqlAsync(
            $"""
            INSERT INTO videos (id, channel_id, title, description, duration_seconds, status, created_at, published_at)
            VALUES ({oldCodesVideo}, {channelId}, 'Lighthouse painting', '', 60, 'Published', now(), now());
            """, Ct);
        var rows = await db.Videos.AsNoTracking()
            .Where(v => v.ChannelId == channelId)
            .OrderBy(v => v.Title)
            .Select(v => new { v.Id, v.Category, v.Tags, Found = v.SearchVector.Matches(EF.Functions.WebSearchToTsQuery("simple", "lighthouse")) })
            .ToListAsync(Ct);
        Assert.Equal([oldVideo, oldCodesVideo, sampleVideo], rows.Select(r => r.Id));
        Assert.Equal([VideoCategories.Other, VideoCategories.Other, "Gaming"], rows.Select(r => r.Category));
        Assert.All(rows, r => Assert.Equal((0, true), (r.Tags.Count, r.Found)));
    }

    private static async Task<PagedResult<VideoSummary>> SearchAsync(HttpClient client, string q) =>
        (await client.GetFromJsonAsync<PagedResult<VideoSummary>>($"/videos?q={q}", Ct))!;

    private async Task<string> CategoryAsync(Guid videoId)
    {
        await using var scope = factory.Services.CreateAsyncScope();
        return await scope.ServiceProvider.GetRequiredService<CatalogDbContext>().Videos
            .Where(v => v.Id == videoId).Select(v => v.Category).SingleAsync(Ct);
    }

    /// <summary>The versions of the video's snapshots that its writes committed to the outbox, as SnapshotTests reads them.</summary>
    private async Task<long[]> SnapshotVersionsAsync(Guid videoId)
    {
        await using var scope = factory.Services.CreateAsyncScope();
        var payloads = await scope.ServiceProvider.GetRequiredService<CatalogDbContext>().Set<OutboxMessage>()
            .Where(m => m.Topic == CatalogEvents.Topic && m.Key == videoId.ToString() && m.Type == typeof(VideoSnapshot).FullName)
            .Select(m => m.Payload)
            .ToListAsync(Ct);
        return [.. payloads.Select(p => JsonSerializer.Deserialize<VideoSnapshot>(p)!.Version).Order()];
    }
}
