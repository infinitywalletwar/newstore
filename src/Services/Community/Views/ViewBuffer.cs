using StackExchange.Redis;

namespace NewStore.Community.Views;

/// <summary>
/// The Redis side of views (ADR 0041): each viewer's 30-minute memory of a video, <c>view:{video}:{viewer}</c>, and the counts
/// that wait for the flush, the hash <c>views:pending</c> with one field per video. A view never touches PostgreSQL here.
/// </summary>
public sealed class ViewBuffer(IConnectionMultiplexer redis)
{
    /// <summary>How long a counted viewer is remembered: one view per viewer per video per 30 minutes.</summary>
    public static readonly TimeSpan Memory = TimeSpan.FromMinutes(30);

    private const string PendingKey = "views:pending";

    /// <summary>
    /// The two commands in one script, so they are one call to Redis and nothing runs between them. <c>SET … NX</c> answers OK only
    /// when it set the key, and nil when the key was there; in Lua the first is a table and the second <c>false</c>, so the
    /// <c>if</c> holds only for a viewer Redis did not remember. <c>HINCRBY</c> makes the hash and the field when they are missing.
    /// KEYS[1] is the viewer's memory, KEYS[2] the pending counts; ARGV[1] the memory in seconds, ARGV[2] the video id.
    /// </summary>
    private const string RecordScript = """
        if redis.call('SET', KEYS[1], '1', 'NX', 'EX', ARGV[1]) then
            redis.call('HINCRBY', KEYS[2], ARGV[2], 1)
            return 1
        end
        return 0
        """;

    /// <summary>
    /// Counts the view when the viewer has no memory of the video, and remembers them for <see cref="Memory"/>. Redis down is
    /// <see cref="ViewOutcome.Dropped"/>, never an exception: a lost view is accepted (ADR 0041), a failed play is not.
    /// </summary>
    public async Task<ViewOutcome> RecordAsync(Guid videoId, string viewer)
    {
        var video = videoId.ToString();
        try
        {
            var counted = await redis.GetDatabase().ScriptEvaluateAsync(
                RecordScript,
                [$"view:{video}:{viewer}", PendingKey],
                [(long)Memory.TotalSeconds, video]);
            return (long)counted == 1 ? ViewOutcome.Counted : ViewOutcome.Repeated;
        }
        catch (Exception ex) when (ex is RedisException or TimeoutException)
        {
            // RedisTimeoutException is a TimeoutException, not a RedisException; the readiness check catches the same two.
            return ViewOutcome.Dropped;
        }
    }
}
