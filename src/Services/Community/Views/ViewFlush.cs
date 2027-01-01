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
/// <c>view_flushes</c>, and the ids older than <see cref="FlushIdRetention"/> out of it; the views of its public videos into
/// <c>video_stats</c>, then into today's <c>video_daily_stats</c>.</item>
/// <item>After the commit, clear the batch in Redis. A crash before the clear leaves the batch there with its id, and a Redis that
/// comes back from an older snapshot brings back the buffer or the batch with theirs; either way the next pass finds the id
/// committed and only clears it, so no count is added twice.</item>
/// </list>
/// </summary>
public static class ViewFlush
{
    /// <summary>How long a pass keeps the id of an applied batch: 24 hours, the owner's number (2026-12-27; ADR 0041).</summary>
    public static readonly TimeSpan FlushIdRetention = TimeSpan.FromHours(24);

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

        await DeleteOldFlushIdsAsync(db, now, ct);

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
    /// Deletes the ids applied more than <see cref="FlushIdRetention"/> before <paramref name="now"/>; the index on
    /// <c>flushed_at</c> serves it. An id is needed while a Redis state saved before its batch was cleared can still be loaded
    /// (ADR 0041, "<c>view_flushes</c> is cleaned"). Two orders keep a batch that comes back from being counted twice:
    /// <list type="bullet">
    /// <item>It runs after the claim, so a batch still in Redis is checked against its row before any delete, and only in a pass
    /// that applied a batch: a take returns a batch left in Redis before any new one, so by then every earlier batch is cleared.</item>
    /// <item>The age is the flush's, <c>flushed_at</c>, not the id's: the id is made by the buffer's first view, which may be
    /// days before its flush.</item>
    /// </list>
    /// </summary>
    private static Task<int> DeleteOldFlushIdsAsync(CommunityDbContext db, DateTimeOffset now, CancellationToken ct) =>
        db.Database.ExecuteSqlAsync($"DELETE FROM view_flushes WHERE flushed_at < {now - FlushIdRetention}", ct);

    /// <summary>
    /// Adds each video's views to its total and to today's row (UTC), and marks the total for publishing, as a like does
    /// (<c>ReactionWriter</c>): <c>changed_at</c> is the pass's start.
    /// <para>
    /// The rule for every writer of many counter rows (ADR 0041; the stats pass, <c>StatsPublisher</c>, is the other): lock them in
    /// ascending <c>video_id</c>, all the totals before any day row, and a writer that creates rows first inserts them in the same
    /// order. For each table the pass takes three steps, so that it never locks a row that exists out of that order:
    /// </para>
    /// <list type="number">
    /// <item>Insert the rows the batch needs and the table lacks, in ascending <c>video_id</c>, <c>ON CONFLICT DO NOTHING</c>. A
    /// row this inserts stays uncommitted, so no other transaction's read sees it until the commit, and an insert of the same key by
    /// another transaction waits for this one. PostgreSQL documents no lock that <c>DO NOTHING</c> takes on a row that is there;
    /// measured on the tests' postgres:18.6, it went past a row another transaction held <c>FOR UPDATE</c>, a mode that blocks
    /// every row lock, so it takes none. The insert may wait for another transaction that is inserting or changing that key
    /// (https://www.postgresql.org/docs/18/index-unique-checks.html). The order matters for that wait: a writer that creates rows in
    /// ascending order and holds a new row this step needs must never need one this step made before it. PostgreSQL's INSERT page
    /// says nothing about the order in which <c>INSERT … SELECT</c> takes its rows; measured, the <c>ORDER BY</c> below is what
    /// keeps that writer and the pass apart (<c>A_writer_that_creates_totals_in_order_beside_the_flush_does_not_deadlock</c> fails
    /// 5 of 5 without it, the pass aborted with 40P01).</item>
    /// <item>Lock every row of the batch, ascending: now every one exists, and no other transaction can add one of these keys
    /// before this pass ends.</item>
    /// <item>Update them: every lock is held already.</item>
    /// </list>
    /// <para>
    /// No cycle can form with a writer that keeps the rule and locks only rows it reads: both lock committed rows in ascending order,
    /// totals first, and the only rows this pass holds out of that order are the ones it inserted, which such a writer cannot see and
    /// so never waits for. A writer that creates rows by the same three steps cannot close one either: both insert in ascending
    /// order, so whichever waits for a new row holds only new rows with lower keys, which the other has passed. While the totals'
    /// step 1 waits, this pass holds only those new rows. While the day rows' step 1 runs it also holds every total of the batch, and
    /// nothing makes that step wait: a like that is creating a batch video's day row would hold that video's total, which this pass
    /// holds. With a like, which takes one video's total and then its day row, none can form either: while this pass waits for a
    /// total a like holds, it holds no day row yet, and a day row is all the like still needs; when it waits for a day row a like
    /// holds, that like has taken its last row and needs nothing more. A like that waits for a total this pass inserted holds no
    /// counter row at all.
    /// </para>
    /// </summary>
    private static async Task AddViewsAsync(CommunityDbContext db, Guid[] videoIds, long[] views, DateTimeOffset now, CancellationToken ct)
    {
        // The totals. With ORDER BY and FOR UPDATE, "ORDER BY is applied first. The command sorts the result, but might then block
        // trying to obtain a lock on one or more of the rows" (https://www.postgresql.org/docs/18/sql-select.html#SQL-FOR-UPDATE-SHARE):
        // the rows are locked as sorted. ToListAsync reads every row, so each is locked before the next statement.
        await db.Database.ExecuteSqlAsync(
            $"""
            INSERT INTO video_stats (video_id) SELECT id FROM unnest({videoIds}) AS id ORDER BY id
            ON CONFLICT (video_id) DO NOTHING
            """,
            ct);
        await db.Database.SqlQuery<int>(
            $"""
            SELECT 1 AS "Value" FROM video_stats WHERE video_id = ANY({videoIds})
            ORDER BY video_id FOR UPDATE
            """).ToListAsync(ct);
        await db.Database.ExecuteSqlAsync(
            $"""
            UPDATE video_stats SET views = video_stats.views + batch.views, changed_at = {now}
            FROM unnest({videoIds}, {views}) AS batch (video_id, views)
            WHERE video_stats.video_id = batch.video_id
            """,
            ct);

        // Then the day rows, the same three steps.
        var today = DateOnly.FromDateTime(now.UtcDateTime);
        await db.Database.ExecuteSqlAsync(
            $"""
            INSERT INTO video_daily_stats (video_id, day) SELECT id, {today} FROM unnest({videoIds}) AS id ORDER BY id
            ON CONFLICT (video_id, day) DO NOTHING
            """,
            ct);
        await db.Database.SqlQuery<int>(
            $"""
            SELECT 1 AS "Value" FROM video_daily_stats WHERE video_id = ANY({videoIds}) AND day = {today}
            ORDER BY video_id FOR UPDATE
            """).ToListAsync(ct);
        await db.Database.ExecuteSqlAsync(
            $"""
            UPDATE video_daily_stats SET views = video_daily_stats.views + batch.views
            FROM unnest({videoIds}, {views}) AS batch (video_id, views)
            WHERE video_daily_stats.video_id = batch.video_id AND video_daily_stats.day = {today}
            """,
            ct);
    }
}
