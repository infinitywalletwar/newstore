using Microsoft.EntityFrameworkCore;

using NewStore.Community.Videos;

namespace NewStore.Community.Views;

/// <summary>What one pass of the flush did.</summary>
public enum ViewFlushOutcome
{
    /// <summary>Nothing was pending: PostgreSQL was not touched.</summary>
    Empty,

    /// <summary>Another copy's pass holds the lock; the batch is its to finish.</summary>
    Busy,

    /// <summary>The batch's counts and id committed, and the batch was cleared from Redis.</summary>
    Applied,

    /// <summary>The batch's id was committed before, by a pass that did not clear it: only the Redis key was cleared.</summary>
    AlreadyApplied,
}

/// <summary>A pass's outcome, and for an applied batch how many public videos and views it added.</summary>
public readonly record struct ViewFlushResult(ViewFlushOutcome Outcome, int Videos = 0, long Views = 0);

/// <summary>
/// One pass of the view flush (ADR 0041), on a static type so the loop and a reader of the code see one place.
/// <list type="number">
/// <item>Take the batch from Redis: the one an earlier pass left, or the pending counts, renamed with the id their buffer was
/// made with. Nothing pending, nothing else happens.</item>
/// <item>In one PostgreSQL transaction: the flush's advisory lock, so one copy writes at a time; the batch's id into
/// <c>view_flushes</c>; the views of its public videos into <c>video_stats</c>, then into today's <c>video_daily_stats</c>.</item>
/// <item>After the commit, clear the batch in Redis. A crash before the clear leaves the batch there with its id, and a Redis that
/// comes back from an older snapshot brings back the buffer or the batch with theirs; either way the next pass finds the id
/// committed and only clears it, so no count is added twice.</item>
/// </list>
/// </summary>
public static class ViewFlush
{
    public static async Task<ViewFlushResult> RunAsync(CommunityDbContext db, ViewBuffer buffer, DateTimeOffset now, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(db);
        ArgumentNullException.ThrowIfNull(buffer);

        // Before the lock: the take is one atomic script, so two copies that take at once get the same batch and the same id, and
        // a pass with nothing to do sends PostgreSQL nothing. The new id names only a buffer that has none.
        var batch = await buffer.TakeAsync(Guid.CreateVersion7(now));
        if (batch is null)
        {
            return new(ViewFlushOutcome.Empty);
        }

        var result = await ApplyAsync(db, batch, now, ct);
        if (result.Outcome != ViewFlushOutcome.Busy)
        {
            // PostgreSQL holds the batch's counts, from this pass or an earlier one.
            await buffer.ClearAsync(batch.Id);
        }

        return result;
    }

    private static async Task<ViewFlushResult> ApplyAsync(CommunityDbContext db, ViewBatch batch, DateTimeOffset now, CancellationToken ct)
    {
        await using var transaction = await db.Database.BeginTransactionAsync(ct);

        // Another copy's pass may hold the batch: this one skips the tick instead of waiting. The lock goes at the end of the
        // transaction, on commit or rollback, so a crashed pass cannot leave it held.
        var locked = await db.Database
            .SqlQuery<bool>($"SELECT pg_try_advisory_xact_lock({AdvisoryLocks.ViewFlush}, 0) AS \"Value\"")
            .SingleAsync(ct);
        if (!locked)
        {
            return new(ViewFlushOutcome.Busy);
        }

        // The claim and the check in one statement: no row back means an earlier pass committed this batch.
        var claimed = await db.Database.SqlQuery<int>(
            $"""
            INSERT INTO view_flushes (id, flushed_at) VALUES ({batch.Id}, {now})
            ON CONFLICT (id) DO NOTHING
            RETURNING 1 AS "Value"
            """).ToListAsync(ct);
        if (claimed.Count == 0)
        {
            // Nothing written: disposing the transaction rolls it back and releases the lock.
            return new(ViewFlushOutcome.AlreadyApplied);
        }

        // The public rule, read by its one copy (Video.IsPublic); the statements below take only the ids it approved. A count of a
        // draft, a private video or an id Community has never heard of is dropped here, and the clear removes it from Redis.
        var ids = batch.Counts.Keys.ToList();
        var publicIds = await db.Videos.Where(Video.IsPublic)
            .Where(v => ids.Contains(v.VideoId))
            .Select(v => v.VideoId)
            .ToArrayAsync(ct);
        var views = publicIds.Select(id => batch.Counts[id]).ToArray();
        if (publicIds.Length > 0)
        {
            await AddViewsAsync(db, publicIds, views, now, ct);
        }

        await transaction.CommitAsync(ct);
        return new(ViewFlushOutcome.Applied, publicIds.Length, views.Sum());
    }

    /// <summary>
    /// Adds each video's views to its total and to today's row (UTC), and marks the total for publishing, as a like does
    /// (<c>ReactionWriter</c>): <c>changed_at</c> is the pass's start.
    /// <para>
    /// The rule for every writer of many counter rows (ADR 0041; A8's publisher is the next): take them in ascending
    /// <c>video_id</c>, all the totals before any day row. Two such writers then wait for each other's rows in one order and cannot
    /// form a cycle. With a like, which takes one video's total and then its day row, no cycle can form either: while this pass
    /// waits for a total a like holds, it holds no day row yet, and a day row is all the like still needs; when it waits for a day
    /// row a like holds, that like has taken its last row and needs nothing more.
    /// </para>
    /// </summary>
    private static async Task AddViewsAsync(CommunityDbContext db, Guid[] videoIds, long[] views, DateTimeOffset now, CancellationToken ct)
    {
        // Ascending video_id, totals first. With ORDER BY and FOR UPDATE, "ORDER BY is applied first. The command sorts the result,
        // but might then block trying to obtain a lock on one or more of the rows"
        // (https://www.postgresql.org/docs/18/sql-select.html#SQL-FOR-UPDATE-SHARE): the rows are locked as sorted. The upsert below
        // then holds every existing total already, and only adds the rows no one has yet. ToListAsync reads every row, so each is
        // locked before the next statement.
        await db.Database.SqlQuery<int>(
            $"""
            SELECT 1 AS "Value" FROM video_stats WHERE video_id = ANY({videoIds})
            ORDER BY video_id FOR UPDATE
            """).ToListAsync(ct);
        await db.Database.ExecuteSqlAsync(
            $"""
            INSERT INTO video_stats (video_id, views, changed_at)
            SELECT batch.video_id, batch.views, {now} FROM unnest({videoIds}, {views}) AS batch (video_id, views)
            ON CONFLICT (video_id) DO UPDATE SET
                views = video_stats.views + excluded.views,
                changed_at = excluded.changed_at
            """,
            ct);

        // Then the day rows, in the same order.
        var today = DateOnly.FromDateTime(now.UtcDateTime);
        await db.Database.SqlQuery<int>(
            $"""
            SELECT 1 AS "Value" FROM video_daily_stats WHERE video_id = ANY({videoIds}) AND day = {today}
            ORDER BY video_id FOR UPDATE
            """).ToListAsync(ct);
        await db.Database.ExecuteSqlAsync(
            $"""
            INSERT INTO video_daily_stats (video_id, day, views)
            SELECT batch.video_id, {today}, batch.views FROM unnest({videoIds}, {views}) AS batch (video_id, views)
            ON CONFLICT (video_id, day) DO UPDATE SET views = video_daily_stats.views + excluded.views
            """,
            ct);
    }
}
