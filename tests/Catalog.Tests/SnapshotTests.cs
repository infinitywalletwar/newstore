using System.Net.Http.Json;
using System.Text;
using System.Text.Json;

using Confluent.Kafka;

using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Diagnostics.HealthChecks;

using NewStore.Catalog.Channels;
using NewStore.Catalog.Videos;
using NewStore.Contracts.Catalog;
using NewStore.Contracts.Media;
using NewStore.Messaging;
using NewStore.Messaging.Kafka;
using NewStore.Messaging.Outbox;

namespace NewStore.Catalog.Tests;

/// <summary>
/// Every write to a video or a channel enqueues the row's snapshot in the write's own transaction (ADR 0042). A test reads the
/// outbox table, which is what the write committed, and where it matters the topic, which is what the relay sent. Its
/// <see cref="VideoPublished"/> messages name videos only this class's app has, so it runs on a broker of its own.
/// </summary>
public sealed class SnapshotTests(OwnKafkaCatalogAppFactory factory) : IClassFixture<OwnKafkaCatalogAppFactory>
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public async Task Creating_a_video_enqueues_a_draft_snapshot()
    {
        var studio = await Studio.OpenAsync(factory);

        var video = await studio.AddVideoAsync("First cut");

        var snapshot = Assert.Single(await VideoSnapshotsAsync(video.Id));
        Assert.Equal((video.Id, await ChannelIdAsync(studio), studio.UserId), (snapshot.VideoId, snapshot.ChannelId, snapshot.CreatorId));
        Assert.Equal(("First cut", "Draft", "Public", true, 1L), (snapshot.Title, snapshot.Status, snapshot.Visibility, snapshot.CommentsEnabled, snapshot.Version));
        Assert.Equal((null, 0, null), (snapshot.ThumbnailPath, snapshot.DurationSeconds, snapshot.PublishedAt));
        Assert.Equal([snapshot], await FromTopicAsync<VideoSnapshot>(video.Id, 1));
    }

    [Fact]
    public async Task Editing_a_title_enqueues_the_next_version()
    {
        var studio = await Studio.OpenAsync(factory);
        var video = await studio.AddVideoAsync("Old title");

        var response = await studio.Client.PatchAsJsonAsync($"/videos/{video.Id}", new UpdateVideoRequest("New title", null), Ct);

        response.EnsureSuccessStatusCode();
        var snapshots = await VideoSnapshotsAsync(video.Id);
        Assert.Equal([(1L, "Old title"), (2L, "New title")], snapshots.Select(s => (s.Version, s.Title)));
        Assert.Equal(snapshots, (await FromTopicAsync<VideoSnapshot>(video.Id, 2)).OrderBy(s => s.Version));
        Assert.Equal((2L, 2L), await VersionsAsync(video.Id));
    }

    [Fact]
    public async Task Turning_comments_off_enqueues_the_next_version_that_says_so()
    {
        var studio = await Studio.OpenAsync(factory);
        var video = await studio.AddVideoAsync("Comments soon off");

        var response = await studio.Client.PatchAsJsonAsync($"/videos/{video.Id}", new { commentsEnabled = false }, Ct);

        response.EnsureSuccessStatusCode();
        var snapshots = await VideoSnapshotsAsync(video.Id);
        Assert.Equal([(1L, true), (2L, false)], snapshots.Select(s => (s.Version, s.CommentsEnabled)));
        Assert.All(snapshots, s => Assert.Equal("Comments soon off", s.Title));
        Assert.Equal(snapshots, (await FromTopicAsync<VideoSnapshot>(video.Id, 2)).OrderBy(s => s.Version));
        Assert.Equal((2L, 2L), await VersionsAsync(video.Id));
    }

    [Fact]
    public async Task Publishing_a_video_enqueues_a_published_snapshot()
    {
        var studio = await Studio.OpenAsync(factory);
        var video = await studio.AddVideoAsync("Ready soon");
        var published = Published(video.Id, "hls/v/one/thumbnail.jpg", 95);

        await factory.Kafka.PublishAsync(VideoPublished.Topic, video.Id.ToString(), published, Ct);

        await PollUntilAsync(async () => (await VideoSnapshotsAsync(video.Id)).Count == 2);
        var snapshot = (await VideoSnapshotsAsync(video.Id))[1];
        Assert.Equal((2L, "Published", "Ready soon"), (snapshot.Version, snapshot.Status, snapshot.Title));
        Assert.Equal((published.OccurredAt, "hls/v/one/thumbnail.jpg", 95), (snapshot.PublishedAt, snapshot.ThumbnailPath, snapshot.DurationSeconds));
    }

    [Fact]
    public async Task A_second_VideoPublished_enqueues_nothing()
    {
        var studio = await Studio.OpenAsync(factory);
        var video = await studio.AddVideoAsync("Published once");
        await factory.Kafka.PublishAsync(VideoPublished.Topic, video.Id.ToString(), Published(video.Id, "hls/v/a/thumbnail.jpg", 60), Ct);
        await PollUntilAsync(async () => (await VideoSnapshotsAsync(video.Id)).Count == 2);

        // A new message id, so the inbox lets it through and the handler runs; its UPDATE finds no draft and changes nothing.
        var second = Published(video.Id, "hls/v/b/thumbnail.jpg", 61);
        await factory.Kafka.PublishAsync(VideoPublished.Topic, video.Id.ToString(), second, Ct);
        await PollUntilAsync(async () => await InboxCountAsync(second.EventId) == 1);

        Assert.Equal([1L, 2L], (await VideoSnapshotsAsync(video.Id)).Select(s => s.Version));
        Assert.Equal((2L, 2L), await VersionsAsync(video.Id));
    }

    [Fact]
    public async Task Opening_and_renaming_a_channel_enqueue_channel_snapshots()
    {
        var studio = await Studio.OpenAsync(factory, name: "First name");
        var channelId = await ChannelIdAsync(studio);

        var response = await studio.Client.PatchAsJsonAsync("/me/channel", new UpdateChannelRequest("Second name", null), Ct);

        response.EnsureSuccessStatusCode();
        var snapshots = await ChannelSnapshotsAsync(channelId);
        Assert.Equal([(1L, "First name"), (2L, "Second name")], snapshots.Select(s => (s.Version, s.Name)));
        Assert.All(snapshots, s => Assert.Equal((channelId, studio.UserId, studio.Slug, (string?)null), (s.ChannelId, s.OwnerId, s.Slug, s.AvatarPath)));
        Assert.Equal(snapshots, (await FromTopicAsync<ChannelSnapshot>(channelId, 2)).OrderBy(s => s.Version));
    }

    [Fact]
    public async Task An_edit_that_fails_its_owner_check_enqueues_nothing()
    {
        var owner = await Studio.OpenAsync(factory);
        var video = await owner.AddVideoAsync("Mine");
        var other = await Studio.OpenAsync(factory);

        var response = await other.Client.PatchAsJsonAsync($"/videos/{video.Id}", new UpdateVideoRequest("Theirs now", null), Ct);

        Assert.Equal(HttpStatusCode.Forbidden, response.StatusCode);
        Assert.Equal([1L], (await VideoSnapshotsAsync(video.Id)).Select(s => s.Version));
        Assert.Equal((1L, 1L), await VersionsAsync(video.Id));
    }

    [Fact]
    public async Task A_snapshot_and_its_change_commit_together()
    {
        const string refused = "The outbox refuses this title";
        var studio = await Studio.OpenAsync(factory);
        var video = await studio.AddVideoAsync("Kept title");

        // The outbox insert of a snapshot with this title fails. The title's UPDATE runs before that insert, in the same transaction.
        // A constant, not a parameter: PostgreSQL takes no parameters in DDL.
        await ExecuteAsync("ALTER TABLE outbox_messages ADD CONSTRAINT ck_test_refused_title CHECK (payload->>'Title' IS DISTINCT FROM '" + refused + "')");
        HttpResponseMessage response;
        try
        {
            response = await studio.Client.PatchAsJsonAsync($"/videos/{video.Id}", new UpdateVideoRequest(refused, null), Ct);
        }
        finally
        {
            await ExecuteAsync("ALTER TABLE outbox_messages DROP CONSTRAINT ck_test_refused_title");
        }

        Assert.Equal(HttpStatusCode.InternalServerError, response.StatusCode);
        var mine = (await studio.Client.GetFromJsonAsync<MyVideoDetails>($"/me/videos/{video.Id}", Ct))!;
        Assert.Equal("Kept title", mine.Title);
        Assert.Equal([1L], (await VideoSnapshotsAsync(video.Id)).Select(s => s.Version));
        Assert.Equal((1L, 1L), await VersionsAsync(video.Id));
    }

    [Fact]
    public async Task Two_edits_at_once_get_versions_in_order()
    {
        var studio = await Studio.OpenAsync(factory);
        var video = await studio.AddVideoAsync("Edit 0");

        var responses = await Task.WhenAll(Enumerable.Range(1, 20).Select(i =>
            studio.Client.PatchAsJsonAsync($"/videos/{video.Id}", new UpdateVideoRequest($"Edit {i}", null), Ct)));

        Assert.All(responses, r => Assert.Equal(HttpStatusCode.OK, r.StatusCode));
        var snapshots = await VideoSnapshotsAsync(video.Id);
        Assert.Equal(Enumerable.Range(1, 21).Select(i => (long)i), snapshots.Select(s => s.Version));
        // The highest version is the row as it is now, so a consumer that keeps the highest one ends where the database ends.
        var mine = (await studio.Client.GetFromJsonAsync<MyVideoDetails>($"/me/videos/{video.Id}", Ct))!;
        Assert.Equal(mine.Title, snapshots[^1].Title);
        Assert.Equal((21L, 21L), await VersionsAsync(video.Id));
    }

    private static VideoPublished Published(Guid videoId, string thumbnailPath, int seconds) => new()
    {
        EventId = Guid.NewGuid(),
        // Whole seconds: published_at keeps microseconds, so the snapshot read back from the row equals this value.
        OccurredAt = new DateTimeOffset(2026, 12, 1, 10, 0, 0, TimeSpan.Zero),
        VideoId = videoId,
        UploadId = Guid.NewGuid(),
        PlaylistPath = thumbnailPath.Replace("thumbnail.jpg", "master.m3u8", StringComparison.Ordinal),
        ThumbnailPath = thumbnailPath,
        DurationSeconds = seconds,
    };

    private static async Task<Guid> ChannelIdAsync(Studio studio) =>
        (await studio.Client.GetFromJsonAsync<MyChannel>("/me/channel", Ct))!.Id;

    private async Task<List<VideoSnapshot>> VideoSnapshotsAsync(Guid videoId) =>
        [.. (await OutboxAsync<VideoSnapshot>(videoId)).OrderBy(s => s.Version)];

    private async Task<List<ChannelSnapshot>> ChannelSnapshotsAsync(Guid channelId) =>
        [.. (await OutboxAsync<ChannelSnapshot>(channelId)).OrderBy(s => s.Version)];

    /// <summary>The snapshots of one row that its writes committed to the outbox.</summary>
    private async Task<List<TEvent>> OutboxAsync<TEvent>(Guid key)
        where TEvent : IIntegrationEvent
    {
        await using var scope = factory.Services.CreateAsyncScope();
        var payloads = await scope.ServiceProvider.GetRequiredService<CatalogDbContext>().Set<OutboxMessage>()
            .Where(m => m.Topic == CatalogEvents.Topic && m.Key == key.ToString() && m.Type == typeof(TEvent).FullName)
            .Select(m => m.Payload)
            .ToListAsync(Ct);
        return [.. payloads.Select(p => JsonSerializer.Deserialize<TEvent>(p)!)];
    }

    /// <summary>The video row's <c>version</c> and <c>snapshot_version</c>.</summary>
    private async Task<(long Version, long SnapshotVersion)> VersionsAsync(Guid videoId)
    {
        await using var scope = factory.Services.CreateAsyncScope();
        var row = await scope.ServiceProvider.GetRequiredService<CatalogDbContext>().Videos
            .Where(v => v.Id == videoId)
            .Select(v => new { v.Version, v.SnapshotVersion })
            .SingleAsync(Ct);
        return (row.Version, row.SnapshotVersion);
    }

    private async Task<long> InboxCountAsync(Guid messageId)
    {
        await using var scope = factory.Services.CreateAsyncScope();
        return await scope.ServiceProvider.GetRequiredService<CatalogDbContext>().Database
            .SqlQuery<long>($"SELECT count(*) AS \"Value\" FROM inbox_messages WHERE message_id = {messageId}")
            .SingleAsync(Ct);
    }

    private async Task ExecuteAsync(string sql)
    {
        await using var scope = factory.Services.CreateAsyncScope();
        await scope.ServiceProvider.GetRequiredService<CatalogDbContext>().Database.ExecuteSqlRawAsync(sql, Ct);
    }

    /// <summary>
    /// Reads the topic from its start until <paramref name="count"/> messages with the row's key arrived, and checks that each
    /// carries the type a consumer picks its class by. The relay publishes about a second after the commit. The app's topic creator
    /// makes the topic in the background (#294), and Consume throws on a topic that does not exist yet, so this waits for it first.
    /// </summary>
    private async Task<List<TEvent>> FromTopicAsync<TEvent>(Guid key, int count)
    {
        await factory.Services.WaitForCheckAsync("topics", HealthStatus.Healthy);
        using var consumer = new ConsumerBuilder<string, string>(new ConsumerConfig
        {
            BootstrapServers = factory.Kafka.BootstrapServers,
            GroupId = $"snapshot-test-{Guid.NewGuid():N}",
            AutoOffsetReset = AutoOffsetReset.Earliest,
            EnableAutoCommit = false,
        }).Build();
        consumer.Subscribe(CatalogEvents.Topic);

        var found = new List<TEvent>();
        var deadline = DateTime.UtcNow.AddSeconds(30);
        while (found.Count < count && DateTime.UtcNow < deadline)
        {
            if (consumer.Consume(TimeSpan.FromMilliseconds(500)) is { } result && result.Message.Key == key.ToString())
            {
                Assert.Equal(typeof(TEvent).FullName, Encoding.UTF8.GetString(result.Message.Headers.GetLastBytes(MessageHeaders.Type)));
                found.Add(JsonSerializer.Deserialize<TEvent>(result.Message.Value)!);
            }
        }

        return found;
    }

    private static async Task PollUntilAsync(Func<Task<bool>> condition)
    {
        var deadline = DateTime.UtcNow.AddSeconds(15);
        while (DateTime.UtcNow < deadline)
        {
            if (await condition())
            {
                return;
            }

            await Task.Delay(TimeSpan.FromMilliseconds(100), Ct);
        }

        Assert.Fail("The condition did not hold within 15 seconds.");
    }
}
