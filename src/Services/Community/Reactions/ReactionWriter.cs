using Microsoft.EntityFrameworkCore;

using NewStore.Community.Videos;

namespace NewStore.Community.Reactions;

/// <summary>
/// Sets or takes back one user's reaction to one video, and moves the counters by the difference that write made, in the same
/// transaction: never a <c>count(*)</c>. Under Read Committed, PostgreSQL's default, every statement below waits for the row it
/// writes when another transaction holds it, then applies itself to the version that transaction committed, so two writes of the
/// same row never both count.
/// <para>
/// Locks are taken in one order, which every writer of these tables keeps: the user's <c>reactions</c> row, then
/// <c>video_stats</c>, then <c>video_daily_stats</c>. Two transactions that take locks in the same order cannot each wait for the
/// other.
/// </para>
/// </summary>
public sealed class ReactionWriter(CommunityDbContext db, TimeProvider time)
{
    /// <summary>
    /// <paramref name="value"/> is <see cref="Reaction.Like"/>, <see cref="Reaction.Dislike"/>, or null to take the reaction back.
    /// </summary>
    public async Task<ReactionOutcome> WriteAsync(Guid userId, Guid videoId, short? value, CancellationToken cancellationToken)
    {
        // The public rule, read by its one copy. The statements below are SQL and take only the id this check approved, so they
        // never repeat the rule's literals (Video.IsPublic). Nothing locks the video row, so a snapshot that hides the video after
        // this read stops no write already past it: every like past its check by then lands, and the next check answers 404.
        if (!await db.Videos.Where(Video.IsPublic).AnyAsync(v => v.VideoId == videoId, cancellationToken))
        {
            return ReactionOutcome.NotPublic;
        }

        // The request's start: updated_at, changed_at and the day come from it, before the waits for a connection and for the row.
        var now = time.GetUtcNow();
        await using var transaction = await db.Database.BeginTransactionAsync(cancellationToken);

        // Empty when the row already said so; otherwise one element, the value the row held before (null when there was none).
        var before = value is { } newValue
            ? await SetAsync(userId, videoId, newValue, now, cancellationToken)
            : await DeleteAsync(userId, videoId, cancellationToken);
        if (before.Count == 0)
        {
            // Nothing written, so nothing to commit: disposing the transaction rolls it back and releases the row's lock.
            return ReactionOutcome.Unchanged;
        }

        var likes = Count(value, Reaction.Like) - Count(before[0], Reaction.Like);
        var dislikes = Count(value, Reaction.Dislike) - Count(before[0], Reaction.Dislike);
        await AddToCountersAsync(videoId, likes, dislikes, now, cancellationToken);
        await transaction.CommitAsync(cancellationToken);
        return ReactionOutcome.Changed;
    }

    /// <summary>
    /// One upsert. When the user has a row with another value it becomes this one; with the same value the <c>WHERE</c> leaves it
    /// alone and returns nothing. <c>old.value</c> (PostgreSQL 18) is the value this statement replaced, read under the row's lock,
    /// and null for a row it inserted.
    /// </summary>
    private Task<List<short?>> SetAsync(Guid userId, Guid videoId, short value, DateTimeOffset now, CancellationToken ct) =>
        // ToListAsync with nothing before it: an INSERT is not a SELECT, so EF Core cannot compose an operator such as
        // SingleOrDefault over it and throws InvalidOperationException ("non-composable SQL") instead.
        db.Database.SqlQuery<short?>(
            $"""
            INSERT INTO reactions (user_id, video_id, value, updated_at)
            VALUES ({userId}, {videoId}, {value}, {now})
            ON CONFLICT (user_id, video_id) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
            WHERE reactions.value <> excluded.value
            RETURNING old.value AS "Value"
            """).ToListAsync(ct);

    /// <summary>Deletes the user's row; returns its value, or nothing when there was no row or another request deleted it first.</summary>
    private Task<List<short?>> DeleteAsync(Guid userId, Guid videoId, CancellationToken ct) =>
        db.Database.SqlQuery<short?>(
            $"""
            DELETE FROM reactions WHERE user_id = {userId} AND video_id = {videoId}
            RETURNING value AS "Value"
            """).ToListAsync(ct);

    /// <summary>
    /// Adds the difference to the video's total and to today's row (UTC), in that order, and marks the total for publishing. Each
    /// is an upsert, so the first change of a video or of a day creates its row; every other change waits for the row's lock in
    /// turn, and adds to what the one before it committed.
    /// </summary>
    private async Task AddToCountersAsync(Guid videoId, int likes, int dislikes, DateTimeOffset now, CancellationToken ct)
    {
        await db.Database.ExecuteSqlAsync(
            $"""
            INSERT INTO video_stats (video_id, likes, dislikes, changed_at)
            VALUES ({videoId}, {likes}, {dislikes}, {now})
            ON CONFLICT (video_id) DO UPDATE SET
                likes = video_stats.likes + excluded.likes,
                dislikes = video_stats.dislikes + excluded.dislikes,
                changed_at = excluded.changed_at
            """,
            ct);

        var today = DateOnly.FromDateTime(now.UtcDateTime);
        await db.Database.ExecuteSqlAsync(
            $"""
            INSERT INTO video_daily_stats (video_id, day, likes, dislikes)
            VALUES ({videoId}, {today}, {likes}, {dislikes})
            ON CONFLICT (video_id, day) DO UPDATE SET
                likes = video_daily_stats.likes + excluded.likes,
                dislikes = video_daily_stats.dislikes + excluded.dislikes
            """,
            ct);
    }

    private static int Count(short? value, short kind) => value == kind ? 1 : 0;
}
