using Microsoft.EntityFrameworkCore;

using NewStore.Community.Videos;

namespace NewStore.Community.Comments;

/// <summary>
/// The reads of comments: the two lists by keyset, and the lookup every call by a comment's id starts with. Each list walks a partial
/// index of its own (<see cref="CommunityDbContext"/>) from the cursor and stops after <c>take</c> entries, however many comments the
/// video has. PostgreSQL uses a partial index only when the query's <c>WHERE</c> implies the index's predicate, so each list's
/// <c>WHERE</c> names those conditions as written: <c>parent_id IS NULL</c>, <c>deleted_at IS NULL</c>; <c>parent_id = @id</c>
/// implies <c>parent_id IS NOT NULL</c>. <c>CommentListTests.The_list_query_uses_an_index</c> reads both plans.
/// </summary>
public static class CommentQueries
{
    /// <summary>A page when the client names no limit: the design's 20.</summary>
    public const int DefaultLimit = 20;

    /// <summary>The most one page may hold, as the feed's.</summary>
    public const int MaxLimit = 50;

    /// <summary>
    /// Up to <paramref name="take"/> of a video's top comments that are not deleted, newest first by <c>(created_at, id)</c>,
    /// after <paramref name="after"/>, or from the newest when it is null.
    /// </summary>
    public static IQueryable<Comment> TopPage(CommunityDbContext db, Guid videoId, CommentCursor? after, int take)
    {
        var top = db.Comments.AsNoTracking().Where(c => c.VideoId == videoId && c.ParentId == null && c.DeletedAt == null);
        if (after is not null)
        {
            // A row value comparison, (created_at, id) < (@at, @id): older, or as old with a smaller id.
            top = top.Where(c => EF.Functions.LessThan(
                ValueTuple.Create(c.CreatedAt, c.Id), ValueTuple.Create(after.CreatedAt, after.Id)));
        }

        return top.OrderByDescending(c => c.CreatedAt).ThenByDescending(c => c.Id).Take(take);
    }

    /// <summary>
    /// Up to <paramref name="take"/> of a top comment's replies that are not deleted, oldest first by <c>(created_at, id)</c>,
    /// after <paramref name="after"/>, or from the oldest when it is null. The parent is not checked here: its endpoint reads it
    /// first, in a statement of its own, and answers 404 for a deleted one. So a delete that commits between the two statements
    /// lets this one page of hidden replies through; the next read answers 404.
    /// </summary>
    public static IQueryable<Comment> RepliesPage(CommunityDbContext db, Guid parentId, CommentCursor? after, int take)
    {
        var replies = db.Comments.AsNoTracking().Where(c => c.ParentId == parentId && c.DeletedAt == null);
        if (after is not null)
        {
            // (created_at, id) > (@at, @id): newer, or as new with a greater id.
            replies = replies.Where(c => EF.Functions.GreaterThan(
                ValueTuple.Create(c.CreatedAt, c.Id), ValueTuple.Create(after.CreatedAt, after.Id)));
        }

        return replies.OrderBy(c => c.CreatedAt).ThenBy(c => c.Id).Take(take);
    }

    /// <summary>
    /// What every call by a comment's id reads first, in one query by keys: the comment, whether it is visible, and its video,
    /// public by <see cref="Video.IsPublic"/>, the rule's one copy. The video's row exists: the snapshot handler deletes none.
    /// </summary>
    public static Task<CommentTarget?> FindAsync(CommunityDbContext db, Guid commentId, CancellationToken ct)
    {
        var publicVideos = db.Videos.Where(Video.IsPublic);
        return (
            from c in db.Comments
            join v in db.Videos on c.VideoId equals v.VideoId
            where c.Id == commentId
            select new CommentTarget(
                c.VideoId, c.AuthorId, c.ParentId,
                c.DeletedAt == null && !db.Comments.Any(p => p.Id == c.ParentId && p.DeletedAt != null),
                v.CreatorId, publicVideos.Any(p => p.VideoId == v.VideoId), v.CommentsEnabled))
            .SingleOrDefaultAsync(ct);
    }
}

/// <summary>A comment as <see cref="CommentQueries.FindAsync"/> reads it. Visible: neither it nor its top comment is deleted.</summary>
public sealed record CommentTarget(
    Guid VideoId, Guid AuthorId, Guid? ParentId, bool Visible, Guid CreatorId, bool VideoIsPublic, bool CommentsEnabled)
{
    /// <summary>A video that is not public answers as an unknown comment does; then one whose comments are off.</summary>
    private CommentOutcome? Closed =>
        !VideoIsPublic ? CommentOutcome.NotFound : !CommentsEnabled ? CommentOutcome.CommentsOff : null;

    /// <summary>
    /// Why no call may reach the comment, or null: its video is closed, or it is not visible. Every call by a comment's id answers
    /// this first, except a delete by its author or the video's creator (<see cref="RefusesDelete"/>).
    /// </summary>
    public CommentOutcome? Unreachable => Closed ?? (Visible ? null : CommentOutcome.NotFound);

    /// <summary>Why the user may not edit the comment, or null: only its author may, while it is visible and open.</summary>
    public CommentOutcome? RefusesEdit(Guid userId) => Unreachable ?? (AuthorId == userId ? null : CommentOutcome.NotYours);

    /// <summary>Why the user may not delete the comment, or null: its author and the video's creator always may.</summary>
    public CommentOutcome? RefusesDelete(Guid userId) =>
        userId == AuthorId || userId == CreatorId ? null : Closed ?? CommentOutcome.NotYours;
}
