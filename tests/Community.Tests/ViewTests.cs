using Microsoft.Extensions.Diagnostics.HealthChecks;

namespace NewStore.Community.Tests;

/// <summary>
/// The view call: one view counts per viewer per video per 30 minutes, remembered in Redis, and the counted ones wait in
/// <c>views:pending</c>. The call never reads PostgreSQL, so a test needs no video in Community's copy: a new id is a video no other
/// test touches. Every answer is 202 with no body, counted or not. The app's clock stands still, so no flush takes the pending
/// counts away while a test reads them.
/// </summary>
[Collection(ViewsCollectionDefinition.Name)]
public sealed class ViewTests(ViewsAppFactory factory, PostgresServer postgres, KafkaServer kafka) : IClassFixture<ViewsAppFactory>
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public async Task A_view_is_remembered_for_30_minutes()
    {
        var video = Guid.NewGuid();
        var key = ViewApi.NewKey();
        using var client = factory.CreateClient();

        using var response = await client.PostViewAsync(video, key: key);

        await response.AssertAcceptedAsync();
        var ttl = await factory.Redis().KeyTimeToLiveAsync(ViewApi.MemoryKey(video, key));
        Assert.NotNull(ttl);
        Assert.InRange(ttl.Value.TotalSeconds, 1_790.001, 1_800);
        Assert.Equal(1, await factory.PendingAsync(video));
    }

    [Fact]
    public async Task The_same_viewer_twice_counts_once()
    {
        var video = Guid.NewGuid();
        var key = ViewApi.NewKey();
        using var client = factory.CreateClient();
        using var recorder = new MetricRecorder("NewStore.Community");

        using var first = await client.PostViewAsync(video, key: key);
        using var second = await client.PostViewAsync(video, key: key);

        await first.AssertAcceptedAsync();
        await second.AssertAcceptedAsync();
        Assert.Equal(1, await factory.PendingAsync(video));
        Assert.Equal(["counted", "repeated"], Outcomes(recorder));
    }

    [Fact]
    public async Task Two_viewers_count_twice()
    {
        var video = Guid.NewGuid();
        using var client = factory.CreateClient();

        using var first = await client.PostViewAsync(video, key: ViewApi.NewKey());
        using var second = await client.PostViewAsync(video, key: ViewApi.NewKey());

        await first.AssertAcceptedAsync();
        await second.AssertAcceptedAsync();
        Assert.Equal(2, await factory.PendingAsync(video));
    }

    [Fact]
    public async Task After_the_memory_ends_the_viewer_counts_again()
    {
        var video = Guid.NewGuid();
        var key = ViewApi.NewKey();
        using var client = factory.CreateClient();
        (await client.PostViewAsync(video, key: key)).Dispose();

        // What Redis does when the 30 minutes are over.
        Assert.True(await factory.Redis().KeyDeleteAsync(ViewApi.MemoryKey(video, key)));
        using var again = await client.PostViewAsync(video, key: key);

        await again.AssertAcceptedAsync();
        Assert.Equal(2, await factory.PendingAsync(video));
    }

    [Fact]
    public async Task A_signed_in_viewer_is_their_sub_whatever_the_header_says()
    {
        var video = Guid.NewGuid();
        var viewer = Viewer.New();
        var (key, otherKey) = (ViewApi.NewKey(), ViewApi.NewKey());
        using var client = factory.CreateClient();

        using var first = await client.PostViewAsync(video, viewer, key);
        // Another key with the same token is still the same viewer.
        using var second = await client.PostViewAsync(video, viewer, otherKey);

        await first.AssertAcceptedAsync();
        await second.AssertAcceptedAsync();
        Assert.True(await factory.Redis().KeyExistsAsync(ViewApi.MemoryKey(video, viewer.Id.ToString())));
        Assert.False(await factory.Redis().KeyExistsAsync(ViewApi.MemoryKey(video, key)));
        Assert.False(await factory.Redis().KeyExistsAsync(ViewApi.MemoryKey(video, otherKey)));
        Assert.Equal(1, await factory.PendingAsync(video));
    }

    [Fact]
    public async Task An_anonymous_viewer_is_the_gateways_key()
    {
        var video = Guid.NewGuid();
        var key = ViewApi.NewKey();
        using var client = factory.CreateClient();

        using var response = await client.PostViewAsync(video, key: key);

        await response.AssertAcceptedAsync();
        Assert.True(await factory.Redis().KeyExistsAsync(ViewApi.MemoryKey(video, key)));
        Assert.Equal(1, await factory.PendingAsync(video));
    }

    [Theory]
    [InlineData("0123456789abcdef0123456789abcde")] // 31 characters
    [InlineData("0123456789abcdef0123456789abcdef0")] // 33 characters
    [InlineData("0123456789ABCDEF0123456789ABCDEF")] // upper case
    [InlineData("0123456789abcdef0123456789abcdeg")] // a letter that is not hex
    [InlineData("0123456789abcdef 123456789abcdef")] // a space
    [InlineData("")]
    public async Task A_key_that_is_not_32_hex_characters_is_dropped(string key)
    {
        var video = Guid.NewGuid();
        using var client = factory.CreateClient();
        using var recorder = new MetricRecorder("NewStore.Community");

        using var response = await client.PostViewAsync(video, key: key);

        await response.AssertAcceptedAsync();
        Assert.Null(await factory.PendingAsync(video));
        Assert.Equal(["dropped"], Outcomes(recorder));
    }

    [Fact]
    public async Task No_viewer_is_dropped()
    {
        var video = Guid.NewGuid();
        using var client = factory.CreateClient();
        using var recorder = new MetricRecorder("NewStore.Community");

        using var response = await client.PostViewAsync(video);

        await response.AssertAcceptedAsync();
        Assert.Null(await factory.PendingAsync(video));
        Assert.Equal(["dropped"], Outcomes(recorder));
    }

    [Fact]
    public async Task Redis_down_answers_202_and_drops_the_view()
    {
        // An app of its own, so the test stops only the Redis container it started.
        await using var app = new CommunityAppFactory(postgres, kafka);
        await app.InitializeAsync();
        using var client = app.CreateClient();
        var video = Guid.NewGuid();
        // A first view while Redis is up, so the app's connection has been made before Redis goes.
        (await client.PostViewAsync(video, key: ViewApi.NewKey())).Dispose();
        Assert.Equal(1, await app.PendingAsync(video));
        await app.Redis.StopAsync(Ct);
        using var recorder = new MetricRecorder("NewStore.Community");

        using var response = await client.PostViewAsync(video, key: ViewApi.NewKey());

        await response.AssertAcceptedAsync();
        Assert.Equal(["dropped"], Outcomes(recorder));
        // Readiness answers 200: Redis is a Degraded check, never an Unhealthy one (ADR 0039).
        await app.Services.WaitForCheckAsync("redis", HealthStatus.Degraded);
        await client.WaitForReadinessAsync(HealthStatus.Degraded);
    }

    /// <summary>The <c>outcome</c> of every view this test's calls recorded, in order.</summary>
    private static string[] Outcomes(MetricRecorder recorder) =>
        [.. recorder.Measurements("community.views").Select(m => (string)m.Tags["outcome"]!)];
}
