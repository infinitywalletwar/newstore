using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Diagnostics.HealthChecks;

using NewStore.Community.Videos;
using NewStore.Contracts.Catalog;
using NewStore.Messaging;
using NewStore.Messaging.Inbox;

namespace NewStore.Community.Tests;

/// <summary>
/// Community keeps a copy of Catalog's videos and channels from the snapshots on <see cref="CatalogEvents.Topic"/>. A test produces
/// snapshots to the assembly's Kafka as Catalog's relay does, waits until the app's inbox holds the last one, and reads the rows.
/// Every test uses new ids, so it sees only its own rows; the assembly's other Community apps read the same topic into databases of
/// their own.
/// </summary>
public sealed class SnapshotHandlerTests(CommunityAppFactory factory, KafkaServer kafka) : IClassFixture<CommunityAppFactory>
{
    // Whole seconds: published_at keeps microseconds, so the value read back from the row equals this one.
    private static readonly DateTimeOffset s_publishedAt = new(2026, 12, 1, 10, 0, 0, TimeSpan.Zero);

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public async Task A_video_snapshot_creates_the_row()
    {
        var snapshot = PublishedVideo();

        await DeliverAsync(snapshot.VideoId, snapshot);

        AssertStored(snapshot, await VideoAsync(snapshot.VideoId));
    }

    [Fact]
    public async Task A_newer_snapshot_replaces_it()
    {
        // Every field changes, even those Catalog never changes, so a column that an upsert's SET list misses fails here.
        var video = DraftVideo();
        var newerVideo = video with
        {
            EventId = Guid.NewGuid(),
            ChannelId = Guid.NewGuid(),
            CreatorId = Guid.NewGuid(),
            Title = "Second title",
            ThumbnailPath = "hls/v/second/thumbnail.jpg",
            DurationSeconds = 95,
            Status = "Published",
            Visibility = "Unlisted",
            CommentsEnabled = false,
            PublishedAt = s_publishedAt,
            Version = 2,
        };
        var channel = NewChannel();
        var newerChannel = channel with
        {
            EventId = Guid.NewGuid(),
            OwnerId = Guid.NewGuid(),
            Slug = channel.Slug + "-second",
            Name = "Second name",
            AvatarPath = "avatars/second.jpg",
            Version = 2,
        };
        await DeliverAsync(video.VideoId, video);
        await DeliverAsync(channel.ChannelId, channel);

        await DeliverAsync(newerVideo.VideoId, newerVideo);
        await DeliverAsync(newerChannel.ChannelId, newerChannel);

        AssertStored(newerVideo, await VideoAsync(video.VideoId));
        AssertStored(newerChannel, await ChannelAsync(channel.ChannelId));
    }

    [Fact]
    public async Task An_older_snapshot_changes_nothing()
    {
        var video = DraftVideo() with { Title = "Third title", Version = 3 };
        var olderVideo = video with { EventId = Guid.NewGuid(), Title = "Second title", Version = 2 };
        var channel = NewChannel() with { Name = "Third name", Version = 3 };
        var olderChannel = channel with { EventId = Guid.NewGuid(), Name = "Second name", Version = 2 };
        await DeliverAsync(video.VideoId, video);
        await DeliverAsync(channel.ChannelId, channel);

        // Each arrives after the newer one, as a snapshot the relay sends again on a later loop can (ADR 0042).
        await DeliverAsync(olderVideo.VideoId, olderVideo);
        await DeliverAsync(olderChannel.ChannelId, olderChannel);

        AssertStored(video, await VideoAsync(video.VideoId));
        AssertStored(channel, await ChannelAsync(channel.ChannelId));
    }

    [Fact]
    public async Task The_same_snapshot_twice_changes_nothing()
    {
        var video = PublishedVideo();
        var channel = NewChannel(video.ChannelId);
        await DeliverAsync(video.VideoId, video);
        await DeliverAsync(channel.ChannelId, channel);
        var videoWritten = await VideoRowVersionAsync(video.VideoId);
        var channelWritten = await ChannelRowVersionAsync(channel.ChannelId);

        // The same messages again, as the relay can send one twice (ADR 0008). The inbox skips them, which its own test proves
        // (Handler_runs_once_for_a_duplicate_message in Messaging.Tests): this step alone cannot, because the version guard would
        // leave the rows as they are too.
        await PublishAsync(video.VideoId, video);
        await PublishAsync(channel.ChannelId, channel);
        // The same content under new ids, as Catalog's replay sends it (ADR 0042). The inbox lets them through, so this step is the
        // version guard's: the inbox rows show the handlers ran, and xmin shows they wrote nothing. Each has the key of the message
        // above it, so it is read after that message, and its inbox row means both were handled.
        var resentVideo = video with { EventId = Guid.NewGuid() };
        var resentChannel = channel with { EventId = Guid.NewGuid() };
        await DeliverAsync(resentVideo.VideoId, resentVideo);
        await DeliverAsync(resentChannel.ChannelId, resentChannel);

        // An UPDATE writes a new version of the row even when the values are the same, and the new version has a new xmin.
        Assert.Equal(
            (videoWritten, channelWritten),
            (await VideoRowVersionAsync(video.VideoId), await ChannelRowVersionAsync(channel.ChannelId)));
        AssertStored(video, await VideoAsync(video.VideoId));
        AssertStored(channel, await ChannelAsync(channel.ChannelId));
    }

    [Fact]
    public async Task A_publish_time_with_an_offset_is_stored_as_the_same_instant()
    {
        // Catalog sends UTC today, but the contract allows any offset: 12:00 at +02:00 is 10:00 UTC.
        var snapshot = PublishedVideo() with { PublishedAt = new DateTimeOffset(2026, 12, 1, 12, 0, 0, TimeSpan.FromHours(2)) };

        await DeliverAsync(snapshot.VideoId, snapshot);

        Assert.Equal(snapshot.PublishedAt?.UtcDateTime, (await VideoAsync(snapshot.VideoId))?.PublishedAt?.UtcDateTime);
    }

    [Fact]
    public async Task A_video_snapshot_before_its_channel_is_kept()
    {
        var video = PublishedVideo();

        await DeliverAsync(video.VideoId, video);

        AssertStored(video, await VideoAsync(video.VideoId));
        Assert.Null(await ChannelAsync(video.ChannelId));

        var channel = NewChannel(video.ChannelId) with { OwnerId = video.CreatorId };
        await DeliverAsync(channel.ChannelId, channel);

        AssertStored(channel, await ChannelAsync(video.ChannelId));
        AssertStored(video, await VideoAsync(video.VideoId));
    }

    [Fact]
    public async Task A_status_this_build_does_not_know_is_stored_and_is_not_public()
    {
        // Catalog's statuses are Draft and Published today; the design adds Removed later.
        var removed = PublishedVideo() with { Status = "Removed" };

        await DeliverAsync(removed.VideoId, removed);

        Assert.Equal("Removed", (await VideoAsync(removed.VideoId))?.Status);
        Assert.False(await IsPublicAsync(removed.VideoId));
    }

    [Fact]
    public async Task A_draft_and_a_private_video_are_not_public()
    {
        var published = PublishedVideo();
        var draft = DraftVideo();
        var hidden = PublishedVideo() with { Visibility = "Private" };
        // Unlisted too: a rule that only left out Private would pass with the draft and the private video alone.
        var unlisted = PublishedVideo() with { Visibility = "Unlisted" };
        foreach (var video in new[] { published, draft, hidden, unlisted })
        {
            await DeliverAsync(video.VideoId, video);
        }

        // The published public video is the control: a rule that answered false for every video would fail here.
        Assert.Equal(
            (true, false, false, false),
            (await IsPublicAsync(published.VideoId), await IsPublicAsync(draft.VideoId), await IsPublicAsync(hidden.VideoId),
                await IsPublicAsync(unlisted.VideoId)));
    }

    /// <summary>A new video as Catalog's first snapshot of it reads.</summary>
    private static VideoSnapshot DraftVideo() => new()
    {
        EventId = Guid.NewGuid(),
        OccurredAt = DateTimeOffset.UtcNow,
        VideoId = Guid.NewGuid(),
        ChannelId = Guid.NewGuid(),
        CreatorId = Guid.NewGuid(),
        Title = "First title",
        ThumbnailPath = null,
        DurationSeconds = 0,
        Status = "Draft",
        Visibility = "Public",
        CommentsEnabled = true,
        PublishedAt = null,
        Version = 1,
    };

    /// <summary>A new video that is public: published, with every field filled.</summary>
    private static VideoSnapshot PublishedVideo() => DraftVideo() with
    {
        ThumbnailPath = "hls/v/first/thumbnail.jpg",
        DurationSeconds = 60,
        Status = "Published",
        PublishedAt = s_publishedAt,
    };

    private static ChannelSnapshot NewChannel(Guid? channelId = null)
    {
        var id = channelId ?? Guid.NewGuid();
        return new()
        {
            EventId = Guid.NewGuid(),
            OccurredAt = DateTimeOffset.UtcNow,
            ChannelId = id,
            OwnerId = Guid.NewGuid(),
            Slug = $"channel-{id:N}",
            Name = "First name",
            AvatarPath = null,
            Version = 1,
        };
    }

    private static void AssertStored(VideoSnapshot expected, Video? row)
    {
        Assert.NotNull(row);
        Assert.Equal(
            (expected.ChannelId, expected.CreatorId, expected.Title, expected.ThumbnailPath, expected.DurationSeconds),
            (row.ChannelId, row.CreatorId, row.Title, row.ThumbnailPath, row.DurationSeconds));
        Assert.Equal(
            (expected.Status, expected.Visibility, expected.CommentsEnabled, expected.PublishedAt, expected.Version),
            (row.Status, row.Visibility, row.CommentsEnabled, row.PublishedAt, row.Version));
    }

    private static void AssertStored(ChannelSnapshot expected, Channel? row)
    {
        Assert.NotNull(row);
        Assert.Equal(
            (expected.OwnerId, expected.Slug, expected.Name, expected.AvatarPath, expected.Version),
            (row.OwnerId, row.Slug, row.Name, row.AvatarPath, row.Version));
    }

    private async Task DeliverAsync<TEvent>(Guid key, TEvent snapshot)
        where TEvent : IIntegrationEvent
    {
        await PublishAsync(key, snapshot);
        await WaitUntilHandledAsync(snapshot.EventId);
    }

    /// <summary>Produces a snapshot with its row's id as the key, as Catalog's relay does.</summary>
    private async Task PublishAsync<TEvent>(Guid key, TEvent snapshot)
        where TEvent : IIntegrationEvent
    {
        // Starts the app and waits until it has made its topics. A producer that came first would, by default, have the broker create
        // the missing topic with the broker's partition count (librdkafka's allow.auto.create.topics, Kafka's num.partitions).
        await factory.Services.WaitForCheckAsync("topics", HealthStatus.Healthy);
        await kafka.PublishAsync(CatalogEvents.Topic, key.ToString(), snapshot, Ct);
    }

    /// <summary>Waits until the app's inbox holds the message: its handler's transaction has committed.</summary>
    private async Task WaitUntilHandledAsync(Guid eventId)
    {
        var deadline = DateTime.UtcNow.AddSeconds(30);
        while (DateTime.UtcNow < deadline)
        {
            if (await QueryAsync(db => db.Set<InboxMessage>().AnyAsync(m => m.MessageId == eventId, Ct)))
            {
                return;
            }

            await Task.Delay(TimeSpan.FromMilliseconds(100), Ct);
        }

        Assert.Fail($"Message {eventId} was not handled within 30 seconds.");
    }

    private Task<Video?> VideoAsync(Guid videoId) =>
        QueryAsync(db => db.Videos.AsNoTracking().SingleOrDefaultAsync(v => v.VideoId == videoId, Ct));

    private Task<Channel?> ChannelAsync(Guid channelId) =>
        QueryAsync(db => db.Channels.AsNoTracking().SingleOrDefaultAsync(c => c.ChannelId == channelId, Ct));

    /// <summary>The public rule, asked as a later task asks it: inside a query, so PostgreSQL evaluates it.</summary>
    private Task<bool> IsPublicAsync(Guid videoId) =>
        QueryAsync(db => db.Videos.Where(Video.IsPublic).AnyAsync(v => v.VideoId == videoId, Ct));

    /// <summary>The id of the transaction that wrote the video row's current version: PostgreSQL's system column <c>xmin</c>.</summary>
    private Task<string> VideoRowVersionAsync(Guid videoId) =>
        QueryAsync(db => db.Database
            .SqlQuery<string>($"SELECT xmin::text AS \"Value\" FROM videos WHERE video_id = {videoId}")
            .SingleAsync(Ct));

    /// <summary>The same for a channel row.</summary>
    private Task<string> ChannelRowVersionAsync(Guid channelId) =>
        QueryAsync(db => db.Database
            .SqlQuery<string>($"SELECT xmin::text AS \"Value\" FROM channels WHERE channel_id = {channelId}")
            .SingleAsync(Ct));

    private async Task<T> QueryAsync<T>(Func<CommunityDbContext, Task<T>> query)
    {
        await using var scope = factory.Services.CreateAsyncScope();
        return await query(scope.ServiceProvider.GetRequiredService<CommunityDbContext>());
    }
}
