using Microsoft.EntityFrameworkCore;

using NewStore.Community.Videos;

namespace NewStore.Community.Comments;

/// <summary>The reads of comments: the lookup every write by a comment's id starts with.</summary>
public static class CommentQueries
{
    /// <summary>
    /// What every write by a comment's id reads first, in one query by keys: the comment, whether it is visible, and its video,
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
