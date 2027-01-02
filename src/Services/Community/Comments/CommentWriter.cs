using System.Security.Claims;

using Microsoft.EntityFrameworkCore;

using NewStore.Community.Profiles;
using NewStore.Community.Videos;
using NewStore.ServiceDefaults.Security;

namespace NewStore.Community.Comments;

/// <summary>
/// What a comment write did; the metric's <c>outcome</c> tag follows it. <see cref="Deleted"/>: the comment is deleted, by this
/// call, which took it off the counts, or before it, when nothing moved. <see cref="NotFound"/>: no comment the caller may reach,
/// whether unknown, of another video, deleted, hidden with its top comment, or of a video that is not public.
/// </summary>
public enum CommentOutcome
{
    Created,
    Replied,
    Edited,
    Deleted,
    VideoNotPublic,
    CommentsOff,
    NotFound,
    NotYours,
}

/// <summary>What a write did; after a create, a reply or an edit, the comment as stored and whether the creator wrote it.</summary>
public sealed record CommentWrite(CommentOutcome Outcome, Comment? Comment = null, bool ByCreator = false);

/// <summary>
/// Writes comments and replies, and moves the counters by the difference each write made, in the same transaction: never a
/// <c>count(*)</c>. <c>video_stats.comments</c> counts the visible comments, replies included. Under Read Committed, PostgreSQL's
/// default, a statement that writes a row another transaction holds waits for it, then checks its <c>WHERE</c> again on the
/// version that transaction committed: so a reply and the delete of its top comment meet on that row, and whichever commits
/// first decides. Locks go in one order: the author's new profile row, the top comment, the comment, <c>video_stats</c>, then
/// <c>video_daily_stats</c>. SQL writes only what LINQ cannot say: <c>RETURNING</c> and <c>ON CONFLICT</c>.
/// </summary>
public sealed class CommentWriter(CommunityDbContext db, ProfileWriter profiles, TimeProvider time)
{
    /// <summary>A top comment, or with <paramref name="parentId"/> a reply; the text is already trimmed and checked.</summary>
    public async Task<CommentWrite> CreateAsync(
        ClaimsPrincipal user, Guid videoId, string text, Guid? parentId, CancellationToken cancellationToken)
    {
        // The public rule, read by its one copy. Nothing locks the video row, as in ReactionWriter: a snapshot that hides the
        // video or turns its comments off after this read stops no write already past it.
        var video = await db.Videos.Where(Video.IsPublic)
            .Where(v => v.VideoId == videoId)
            .Select(v => new { v.CreatorId, v.CommentsEnabled })
            .SingleOrDefaultAsync(cancellationToken);
        if (video is not { CommentsEnabled: true })
        {
            return new(video is null ? CommentOutcome.VideoNotPublic : CommentOutcome.CommentsOff);
        }

        // A reply to a reply is stored under that reply's top comment. A comment's video and parent never change, so this read
        // needs no lock; whether it is deleted can change, and AddReplyAsync checks that again under the top comment's lock.
        (Guid Top, Guid Answered)? reply = null;
        if (parentId is { } answered)
        {
            var parent = await db.Comments
                .Where(c => c.Id == answered && c.VideoId == videoId && c.DeletedAt == null)
                .Select(c => new { c.ParentId })
                .SingleOrDefaultAsync(cancellationToken);
            if (parent is null)
            {
                return new(CommentOutcome.NotFound);
            }

            reply = (parent.ParentId ?? answered, answered);
        }

        // The request's start: created_at, changed_at, the day and the id come from it.
        var now = time.GetUtcNow();
        var userId = user.UserId();
        await using var transaction = await db.Database.BeginTransactionAsync(cancellationToken);
        await profiles.EnsureAsync(user, now, cancellationToken);
        if (reply is { } r && !await AddReplyAsync(r.Top, r.Answered, cancellationToken))
        {
            // Nothing to commit: disposing the transaction rolls it back, the profile row with it.
            return new(CommentOutcome.NotFound);
        }

        var id = Guid.CreateVersion7(now);
        db.Comments.Add(new Comment
        {
            Id = id,
            VideoId = videoId,
            AuthorId = userId,
            ParentId = reply?.Top,
            Text = text,
            CreatedAt = now,
        });
        await db.SaveChangesAsync(cancellationToken);
        await AddToCountersAsync(videoId, 1, now, cancellationToken);
        await transaction.CommitAsync(cancellationToken);
        var outcome = reply is null ? CommentOutcome.Created : CommentOutcome.Replied;
        return new(outcome, await ReadAsync(id, cancellationToken), userId == video.CreatorId);
    }

    /// <summary>The author's new text, <paramref name="text"/> already trimmed and checked.</summary>
    public async Task<CommentWrite> EditAsync(Guid userId, Guid commentId, string text, CancellationToken cancellationToken)
    {
        if (await FindAsync(commentId, cancellationToken) is not { } target)
        {
            return new(CommentOutcome.NotFound);
        }

        if (target.RefusesEdit(userId) is { } refused)
        {
            return new(refused);
        }

        // One statement, so no transaction and no counter: it waits for a delete that holds the row, and then matches nothing.
        var now = time.GetUtcNow();
        var edited = await db.Comments
            .Where(c => c.Id == commentId && c.DeletedAt == null)
            .ExecuteUpdateAsync(set => set.SetProperty(c => c.Text, text).SetProperty(c => c.EditedAt, now), cancellationToken);
        return edited == 0
            ? new(CommentOutcome.NotFound)
            : new(CommentOutcome.Edited, await ReadAsync(commentId, cancellationToken), target.AuthorId == target.CreatorId);
    }

    /// <summary>The author, or the video's creator, deletes the comment (<see cref="Target.RefusesDelete"/>).</summary>
    public async Task<CommentOutcome> DeleteAsync(Guid userId, Guid commentId, CancellationToken cancellationToken)
    {
        if (await FindAsync(commentId, cancellationToken) is not { } target)
        {
            return CommentOutcome.NotFound;
        }

        if (target.RefusesDelete(userId) is { } refused)
        {
            return refused;
        }

        var now = time.GetUtcNow();
        await using var transaction = await db.Database.BeginTransactionAsync(cancellationToken);
        var removed = target.ParentId is { } topId
            ? await DeleteReplyAsync(commentId, topId, now, cancellationToken)
            : await DeleteTopAsync(commentId, now, cancellationToken);
        if (removed == 0)
        {
            // Deleted already, or hidden with its top comment, which took it off the count: nothing moves. Disposing the
            // transaction rolls back what this one wrote.
            return CommentOutcome.Deleted;
        }

        await AddToCountersAsync(target.VideoId, -removed, now, cancellationToken);
        await transaction.CommitAsync(cancellationToken);
        return CommentOutcome.Deleted;
    }

    /// <summary>
    /// Adds the reply to its top comment's <c>replies</c>, under that row's lock, and says whether the reply may be written:
    /// false when the top comment is deleted, or the reply it answers is.
    /// </summary>
    private async Task<bool> AddReplyAsync(Guid topId, Guid answered, CancellationToken ct)
    {
        // Waits while a delete holds the row; once that delete has committed, the WHERE matches nothing.
        if (await db.Comments
                .Where(c => c.Id == topId && c.DeletedAt == null)
                .ExecuteUpdateAsync(set => set.SetProperty(c => c.Replies, c => c.Replies + 1), ct) == 0)
        {
            return false;
        }

        // The reply this one answers may have been deleted since the first read. Its delete locks this top comment first, too, so
        // while this transaction holds it, the answer read here cannot change.
        return answered == topId || await db.Comments.AnyAsync(c => c.Id == answered && c.DeletedAt == null, ct);
    }

    /// <summary>
    /// Marks a top comment deleted. Returns how many visible comments that took away, itself and its replies, or 0 when another
    /// request deleted it first. <c>RETURNING</c> reads <c>replies</c> under the row's lock: every reply that committed before
    /// is in it, and a reply that comes after waits for this lock and then finds the comment deleted.
    /// </summary>
    private async Task<long> DeleteTopAsync(Guid commentId, DateTimeOffset now, CancellationToken ct)
    {
        // ToListAsync with nothing before it: EF Core cannot compose over an UPDATE.
        var replies = await db.Database.SqlQuery<long>(
            $"""
            UPDATE comments SET deleted_at = {now} WHERE id = {commentId} AND deleted_at IS NULL
            RETURNING replies AS "Value"
            """).ToListAsync(ct);
        return replies.Count == 0 ? 0 : 1 + replies[0];
    }

    /// <summary>
    /// Takes a reply off its top comment's <c>replies</c>, then marks it deleted, in the order every writer locks them. Returns
    /// 1, or 0 when the top comment is deleted (it took this reply off the count with its own) or the reply already is.
    /// </summary>
    private async Task<long> DeleteReplyAsync(Guid commentId, Guid topId, DateTimeOffset now, CancellationToken ct)
    {
        if (await db.Comments
                .Where(c => c.Id == topId && c.DeletedAt == null)
                .ExecuteUpdateAsync(set => set.SetProperty(c => c.Replies, c => c.Replies - 1), ct) == 0)
        {
            return 0;
        }

        return await db.Comments
            .Where(c => c.Id == commentId && c.DeletedAt == null)
            .ExecuteUpdateAsync(set => set.SetProperty(c => c.DeletedAt, now), ct);
    }

    /// <summary>
    /// Adds the change to the video's total and to today's row (UTC), in that order, and marks the total for publishing. Each is
    /// an upsert, so the first change of a video or of a day creates its row.
    /// </summary>
    private async Task AddToCountersAsync(Guid videoId, long change, DateTimeOffset now, CancellationToken ct)
    {
        await db.Database.ExecuteSqlAsync(
            $"""
            INSERT INTO video_stats (video_id, comments, changed_at) VALUES ({videoId}, {change}, {now})
            ON CONFLICT (video_id) DO UPDATE SET comments = video_stats.comments + excluded.comments, changed_at = excluded.changed_at
            """,
            ct);

        var today = DateOnly.FromDateTime(now.UtcDateTime);
        await db.Database.ExecuteSqlAsync(
            $"""
            INSERT INTO video_daily_stats (video_id, day, comments) VALUES ({videoId}, {today}, {change})
            ON CONFLICT (video_id, day) DO UPDATE SET comments = video_daily_stats.comments + excluded.comments
            """,
            ct);
    }

    /// <summary>The comment as stored: <c>created_at</c> in PostgreSQL's microseconds, as a later read returns it.</summary>
    private Task<Comment> ReadAsync(Guid commentId, CancellationToken ct) =>
        db.Comments.AsNoTracking().SingleAsync(c => c.Id == commentId, ct);

    /// <summary>
    /// What every write by a comment's id reads first, in one query by keys: the comment, whether it is visible, and its video,
    /// public by <see cref="Video.IsPublic"/>, the rule's one copy. The video's row exists: the snapshot handler deletes none.
    /// </summary>
    private Task<Target?> FindAsync(Guid commentId, CancellationToken ct)
    {
        var publicVideos = db.Videos.Where(Video.IsPublic);
        return (
            from c in db.Comments
            join v in db.Videos on c.VideoId equals v.VideoId
            where c.Id == commentId
            select new Target(
                c.VideoId, c.AuthorId, c.ParentId,
                c.DeletedAt == null && !db.Comments.Any(p => p.Id == c.ParentId && p.DeletedAt != null),
                v.CreatorId, publicVideos.Any(p => p.VideoId == v.VideoId), v.CommentsEnabled))
            .SingleOrDefaultAsync(ct);
    }

    /// <summary>A comment as <see cref="FindAsync"/> reads it. Visible: neither it nor its top comment is deleted.</summary>
    private sealed record Target(
        Guid VideoId, Guid AuthorId, Guid? ParentId, bool Visible, Guid CreatorId, bool VideoIsPublic, bool CommentsEnabled)
    {
        /// <summary>A video that is not public answers as an unknown comment does; then one whose comments are off.</summary>
        private CommentOutcome? Closed =>
            !VideoIsPublic ? CommentOutcome.NotFound : !CommentsEnabled ? CommentOutcome.CommentsOff : null;

        /// <summary>Why the user may not edit the comment, or null: only its author may, while it is visible and open.</summary>
        public CommentOutcome? RefusesEdit(Guid userId) => this switch
        {
            { Closed: { } closed } => closed,
            { Visible: false } => CommentOutcome.NotFound,
            _ when AuthorId != userId => CommentOutcome.NotYours,
            _ => null,
        };

        /// <summary>Why the user may not delete the comment, or null: its author and the video's creator always may.</summary>
        public CommentOutcome? RefusesDelete(Guid userId) =>
            userId == AuthorId || userId == CreatorId ? null : Closed ?? CommentOutcome.NotYours;
    }
}
