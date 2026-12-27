using StackExchange.Redis;

namespace NewStore.Community.Views;

/// <summary>
/// The Redis side of views (ADR 0041): each viewer's 30-minute memory of a video, <c>view:{video}:{viewer}</c>, and the counts
/// that wait for the flush, the hash <c>views:pending</c> with one field per video and the field <c>id</c>, the buffer's flush id,
/// set when the hash is made. A view never touches PostgreSQL here. The flush renames the buffer to <c>views:flushing</c>, its
/// batch, and the id goes with it into PostgreSQL. So a copy of the buffer that comes back from a Redis snapshot after it was
/// applied carries the id PostgreSQL already holds, and is deleted without being counted again.
/// </summary>
public sealed class ViewBuffer(IConnectionMultiplexer redis, TimeProvider time)
{
    /// <summary>How long a counted viewer is remembered: one view per viewer per video per 30 minutes.</summary>
    public static readonly TimeSpan Memory = TimeSpan.FromMinutes(30);

    private const string PendingKey = "views:pending";
    private const string BatchKey = "views:flushing";
    private const string IdField = "id";

    /// <summary>
    /// The commands in one script, so they are one call to Redis and nothing runs between them. <c>SET … NX</c> answers OK only
    /// when it set the key, and nil when the key was there; in Lua the first is a table and the second <c>false</c>, so the
    /// <c>if</c> holds only for a viewer Redis did not remember. <c>HSETNX</c> gives the buffer ARGV[3] as its id only when it has
    /// none, so the view that makes the hash names it and every later one leaves the name alone; <c>HINCRBY</c> adds the view. Both
    /// make the hash when it is missing. KEYS[1] is the viewer's memory, KEYS[2] the pending counts; ARGV[1] the memory in seconds,
    /// ARGV[2] the video id, ARGV[3] a new flush id.
    /// </summary>
    private const string RecordScript = """
        if redis.call('SET', KEYS[1], '1', 'NX', 'EX', ARGV[1]) then
            redis.call('HSETNX', KEYS[2], 'id', ARGV[3])
            redis.call('HINCRBY', KEYS[2], ARGV[2], 1)
            return 1
        end
        return 0
        """;

    /// <summary>
    /// The batch a pass left behind, or else the pending counts renamed into the batch, their id with them. Redis runs a script
    /// whole, with every other command blocked meanwhile, so a view's increment lands either before the rename, in the batch, or
    /// after it, in a new <c>views:pending</c> with a new id: none is lost and none is taken twice. A batch that exists is never
    /// replaced, so counts a pass committed and did not clear are taken again with their id. <c>RENAME</c> fails on a missing key,
    /// hence the <c>EXISTS</c>. The <c>HSETNX</c> names only a buffer that has no id, one made before ids came with the buffer; it
    /// changes no id that exists. KEYS[1] is the pending counts, KEYS[2] the batch; ARGV[1] a new id for that case.
    /// </summary>
    private const string TakeScript = """
        if redis.call('EXISTS', KEYS[2]) == 0 then
            if redis.call('EXISTS', KEYS[1]) == 0 then
                return {}
            end
            redis.call('RENAME', KEYS[1], KEYS[2])
        end
        redis.call('HSETNX', KEYS[2], 'id', ARGV[1])
        return redis.call('HGETALL', KEYS[2])
        """;

    /// <summary>
    /// Deletes the batch only when its id is ARGV[1], as Redis's own unlock script deletes a lock only when its value is the
    /// holder's: a pass that clears late cannot delete a newer batch that another pass took meanwhile. KEYS[1] is the batch.
    /// </summary>
    private const string ClearScript = """
        if redis.call('HGET', KEYS[1], 'id') == ARGV[1] then
            return redis.call('DEL', KEYS[1])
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
            // A new id each call; only the view that makes the buffer keeps it.
            var counted = await redis.GetDatabase().ScriptEvaluateAsync(
                RecordScript,
                [$"view:{video}:{viewer}", PendingKey],
                [(long)Memory.TotalSeconds, video, Guid.CreateVersion7(time.GetUtcNow()).ToString()]);
            return (long)counted == 1 ? ViewOutcome.Counted : ViewOutcome.Repeated;
        }
        catch (Exception ex) when (ex is RedisException or TimeoutException)
        {
            // RedisTimeoutException is a TimeoutException, not a RedisException; the readiness check catches the same two.
            return ViewOutcome.Dropped;
        }
    }

    /// <summary>
    /// The batch to flush, or null when nothing is pending. The batch keeps the id its buffer was made with; <paramref name="newId"/>
    /// names only a buffer that has none. Redis errors propagate: the flush tries again on its next tick.
    /// </summary>
    public async Task<ViewBatch?> TakeAsync(Guid newId)
    {
        var fields = (RedisResult[])(await redis.GetDatabase().ScriptEvaluateAsync(TakeScript, [PendingKey, BatchKey], [newId.ToString()]))!;
        if (fields.Length == 0)
        {
            return null;
        }

        // HGETALL answers field, value, field, value. Every field but the id is a video id the view call parsed; the id is never
        // counted as a video.
        Guid? id = null;
        var counts = new Dictionary<Guid, long>();
        for (var i = 0; i < fields.Length; i += 2)
        {
            var field = (string)fields[i]!;
            if (field == IdField)
            {
                id = Guid.Parse((string)fields[i + 1]!);
            }
            else
            {
                counts[Guid.Parse(field)] = (long)fields[i + 1];
            }
        }

        return new ViewBatch(id ?? throw new InvalidOperationException($"The batch {BatchKey} has no {IdField}."), counts);
    }

    /// <summary>Deletes the batch once PostgreSQL holds its counts, unless another batch has taken its place.</summary>
    public Task ClearAsync(Guid batchId) =>
        redis.GetDatabase().ScriptEvaluateAsync(ClearScript, [BatchKey], [batchId.ToString()]);
}

/// <summary>One batch of pending views: its id, and the views of each video since the batch before it.</summary>
public sealed record ViewBatch(Guid Id, IReadOnlyDictionary<Guid, long> Counts);
