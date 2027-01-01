using System.Diagnostics;

using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Diagnostics.HealthChecks;

using StackExchange.Redis;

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

    /// <summary>
    /// The viewer is the token's <c>sub</c> only when the call carries a valid token. A token that expired an hour ago, or one whose
    /// signature belongs to another token, leaves the call anonymous: the endpoint allows anonymous callers, so it still answers
    /// 202, and the gateway's key decides, or nobody does.
    /// </summary>
    [Theory]
    [InlineData("expired", true)]
    [InlineData("expired", false)]
    [InlineData("forged", true)]
    [InlineData("forged", false)]
    public async Task A_token_that_is_not_valid_leaves_the_viewer_to_the_header(string token, bool withKey)
    {
        var video = Guid.NewGuid();
        var id = Guid.NewGuid();
        var viewer = new Viewer(id, token == "expired"
            ? TestTokens.User(id, "community", lifetime: TimeSpan.FromHours(-1))
            : Forged(TestTokens.User(id, "community")));
        var key = withKey ? ViewApi.NewKey() : null;
        using var client = factory.CreateClient();
        using var recorder = new MetricRecorder("NewStore.Community");

        using var response = await client.PostViewAsync(video, viewer, key);

        await response.AssertAcceptedAsync();
        Assert.False(await factory.Redis().KeyExistsAsync(ViewApi.MemoryKey(video, id.ToString())));
        if (key is not null)
        {
            Assert.True(await factory.Redis().KeyExistsAsync(ViewApi.MemoryKey(video, key)));
            Assert.Equal(1, await factory.PendingAsync(video));
            Assert.Equal(["counted"], Outcomes(recorder));
        }
        else
        {
            Assert.Null(await factory.PendingAsync(video));
            Assert.Equal(["dropped"], Outcomes(recorder));
        }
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

    /// <summary>
    /// The call waits for Redis at most as long as the app's client lets it: a command is given up after <c>AsyncTimeout</c>, and
    /// the client looks for commands past it on each heartbeat ("A heartbeat includes: Evaluating if any messages have timed
    /// out", <c>ConfigurationOptions.HeartbeatInterval</c>, StackExchange.Redis 2.7.27). <c>AsyncTimeout</c> is read from the app's
    /// own connection, whose configuration text carries it. The heartbeat interval is not in that text, so the test takes the
    /// library's default ("This defaults to 1000 milliseconds"), which the app does not change (<c>RedisExtensions.cs:30-35</c>);
    /// if the app ever sets it, the limit here must use the app's value. One second more is for a busy machine.
    /// </summary>
    [Fact]
    public async Task Redis_down_answers_202_and_drops_the_view()
    {
        // An app of its own, so the test stops only the Redis container it started; on the test clock, so its flush stays still.
        await using var app = new ViewsAppFactory(postgres, kafka);
        await app.InitializeAsync();
        using var client = app.CreateClient();
        var video = Guid.NewGuid();
        // A first view while Redis is up, so the app's connection has been made before Redis goes.
        (await client.PostViewAsync(video, key: ViewApi.NewKey())).Dispose();
        Assert.Equal(1, await app.PendingAsync(video));
        var asyncTimeout = ConfigurationOptions.Parse(app.Services.GetRequiredService<IConnectionMultiplexer>().Configuration).AsyncTimeout;
        var defaultHeartbeat = new ConfigurationOptions().HeartbeatInterval;
        var limit = TimeSpan.FromMilliseconds(asyncTimeout) + defaultHeartbeat + TimeSpan.FromSeconds(1);
        await app.Redis.StopAsync(Ct);
        using var recorder = new MetricRecorder("NewStore.Community");

        var waited = Stopwatch.StartNew();
        using var response = await client.PostViewAsync(video, key: ViewApi.NewKey());
        waited.Stop();

        await response.AssertAcceptedAsync();
        Assert.Equal(["dropped"], Outcomes(recorder));
        TestContext.Current.TestOutputHelper?.WriteLine($"The call with Redis down took {waited.ElapsedMilliseconds} ms; the limit is {limit.TotalMilliseconds} ms.");
        Assert.True(waited.Elapsed < limit, $"The call with Redis down took {waited.Elapsed.TotalMilliseconds:F0} ms; the limit is {limit.TotalMilliseconds:F0} ms.");
        // Readiness answers 200: Redis is a Degraded check, never an Unhealthy one (ADR 0039).
        await app.Services.WaitForCheckAsync("redis", HealthStatus.Degraded);
        await client.WaitForReadinessAsync(HealthStatus.Degraded);
    }

    /// <summary>
    /// Redis at its bound with nothing left it may evict (ADR 0043): it answers, and refuses every write that adds data with "OOM
    /// command not allowed when used memory &gt; 'maxmemory'". The record script's first write is refused, so the view is dropped
    /// and the call answers 202, as when Redis is down. A bound of one byte is below anything Redis holds, and the policy is
    /// Compose's: the first viewer's memory has a TTL and is evicted, the buffer has none and keeps its count.
    /// </summary>
    [Fact]
    public async Task A_full_redis_answers_202_and_drops_the_view()
    {
        // An app of its own, so the test bounds only the Redis container it started.
        await using var app = new ViewsAppFactory(postgres, kafka);
        await app.InitializeAsync();
        using var client = app.CreateClient();
        var video = Guid.NewGuid();
        var first = ViewApi.NewKey();
        (await client.PostViewAsync(video, key: first)).Dispose();
        Assert.Equal(1, await app.PendingAsync(video));
        await RedisCliAsync(app, "CONFIG", "SET", "maxmemory-policy", "volatile-ttl");
        await RedisCliAsync(app, "CONFIG", "SET", "maxmemory", "1");
        using var recorder = new MetricRecorder("NewStore.Community");

        var second = ViewApi.NewKey();
        using var response = await client.PostViewAsync(video, key: second);

        await response.AssertAcceptedAsync();
        Assert.Equal(["dropped"], Outcomes(recorder));
        Assert.False(await app.Redis().KeyExistsAsync(ViewApi.MemoryKey(video, second)));
        Assert.Equal(1, await app.PendingAsync(video));
        Assert.False(await app.Redis().KeyExistsAsync(ViewApi.MemoryKey(video, first)));
    }

    /// <summary>Runs <c>redis-cli</c> inside the app's own Redis container and expects OK.</summary>
    private static async Task RedisCliAsync(CommunityAppFactory app, params string[] arguments)
    {
        var result = await app.Redis.ExecAsync(["redis-cli", .. arguments], Ct);
        Assert.Equal("OK", result.Stdout.Trim());
    }

    /// <summary>The token's header and claims with another token's signature: well formed, signed by the test key, and not valid.</summary>
    private static string Forged(string token)
    {
        var other = TestTokens.User(Guid.NewGuid(), "community").Split('.');
        var parts = token.Split('.');
        return $"{parts[0]}.{parts[1]}.{other[2]}";
    }

    /// <summary>The <c>outcome</c> of every view this test's calls recorded, in order.</summary>
    private static string[] Outcomes(MetricRecorder recorder) =>
        [.. recorder.Measurements("community.views").Select(m => (string)m.Tags["outcome"]!)];
}
