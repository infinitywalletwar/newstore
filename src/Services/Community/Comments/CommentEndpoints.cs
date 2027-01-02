using System.Globalization;
using System.Security.Claims;

using Microsoft.EntityFrameworkCore;

using NewStore.Community.Profiles;
using NewStore.Community.Videos;
using NewStore.ServiceDefaults.Security;

namespace NewStore.Community.Comments;

/// <summary>
/// The body of <c>POST /videos/{id}/comments</c>: a top comment, or a reply with <c>ParentId</c>, read as text so that one that
/// is not an id gets the validation problem with its own key.
/// </summary>
public sealed record CommentRequest(string? Text, string? ParentId);

/// <summary>The body of <c>PATCH /comments/{id}</c>.</summary>
public sealed record CommentEditRequest(string? Text);

/// <summary>
/// A comment as every call answers it. <c>Author</c> is read when the answer is made (<see cref="AuthorResolver"/>), never
/// stored; <c>ByCreator</c> is true when the author is the video's creator; <c>Edited</c> when the author has changed the text.
/// </summary>
public sealed record CommentResponse(
    Guid Id, Guid VideoId, Guid? ParentId, string Text, Author Author, bool ByCreator, long Likes, long Replies, bool Pinned,
    bool Edited, DateTimeOffset CreatedAt)
{
    public static CommentResponse From(Comment comment, Author author, bool byCreator) =>
        new(
            comment.Id, comment.VideoId, comment.ParentId, comment.Text, author, byCreator, comment.Likes, comment.Replies,
            comment.Pinned, comment.EditedAt is not null, comment.CreatedAt);
}

/// <summary>
/// One page of a video's top comments, newest first. <c>Total</c> is the video's counter of visible comments, replies included.
/// With comments off: <c>CommentsEnabled</c> false, no items, <c>Total</c> 0. <c>NextCursor</c> is null after the last page.
/// </summary>
public sealed record CommentPage(bool CommentsEnabled, long Total, IReadOnlyList<CommentResponse> Items, string? NextCursor);

/// <summary>One page of a top comment's replies, oldest first. <c>NextCursor</c> is null after the last page.</summary>
public sealed record RepliesPage(IReadOnlyList<CommentResponse> Items, string? NextCursor);

public static class CommentEndpoints
{
    private static readonly string[] s_textRule = [$"text must be 1 to {Comment.MaxTextLength} characters once trimmed."];

    public static IEndpointRouteBuilder MapCommentEndpoints(this IEndpointRouteBuilder routes)
    {
        // Every write needs a signed-in user; an empty prefix groups them without changing their paths. No :guid constraint, as
        // on /videos/{id}/reaction: a malformed id gets the typed 404, not a bare one.
        var writes = routes.MapGroup("").RequireAuthorization(Policies.SignedIn);
        writes.MapPost("/videos/{id}/comments", CreateAsync);
        writes.MapPatch("/comments/{id}", EditAsync);
        writes.MapDelete("/comments/{id}", DeleteAsync);

        // The lists are anonymous, so they stay outside that group; a signed-in reader gets the same answer.
        routes.MapGet("/videos/{id}/comments", ListAsync);
        routes.MapGet("/comments/{id}/replies", RepliesAsync);
        return routes;
    }

    private static async Task<IResult> CreateAsync(
        string id, CommentRequest request, ClaimsPrincipal user, CommentWriter writer, CommentMetrics metrics,
        CommunityDbContext db, CancellationToken ct)
    {
        // A 400 is not a comment, so the metric does not count it.
        var errors = new Dictionary<string, string[]>();
        if (Comment.ValidText(request.Text) is not { } text)
        {
            errors["text"] = s_textRule;
            text = "";
        }

        Guid? parentId = Guid.TryParse(request.ParentId, out var parsed) ? parsed : null;
        if (request.ParentId is not null && parentId is null)
        {
            errors["parentId"] = ["parentId must be a comment's id, or null for a top comment."];
        }

        if (errors.Count > 0)
        {
            return Problems.Validation(errors);
        }

        var write = Guid.TryParse(id, out var videoId)
            ? await writer.CreateAsync(user, videoId, text, parentId, ct)
            : new CommentWrite(CommentOutcome.VideoNotPublic);
        metrics.Record(write.Outcome);
        return write.Comment is { } comment
            ? Results.Created($"/comments/{comment.Id}", await ResponseAsync(db, comment, write.ByCreator, ct))
            : Problem(write.Outcome);
    }

    private static async Task<IResult> EditAsync(
        string id, CommentEditRequest request, ClaimsPrincipal user, CommentWriter writer, CommentMetrics metrics,
        CommunityDbContext db, CancellationToken ct)
    {
        if (Comment.ValidText(request.Text) is not { } text)
        {
            return Problems.Validation(new() { ["text"] = s_textRule });
        }

        var write = Guid.TryParse(id, out var commentId)
            ? await writer.EditAsync(user.UserId(), commentId, text, ct)
            : new CommentWrite(CommentOutcome.NotFound);
        metrics.Record(write.Outcome);
        return write.Comment is { } comment ? Results.Ok(await ResponseAsync(db, comment, write.ByCreator, ct)) : Problem(write.Outcome);
    }

    /// <summary>204 for its author or the video's creator whenever the comment is deleted or hidden afterwards, by this call or before.</summary>
    private static async Task<IResult> DeleteAsync(
        string id, ClaimsPrincipal user, CommentWriter writer, CommentMetrics metrics, CancellationToken ct)
    {
        var outcome = Guid.TryParse(id, out var commentId)
            ? await writer.DeleteAsync(user.UserId(), commentId, ct)
            : CommentOutcome.NotFound;
        metrics.Record(outcome);
        return outcome == CommentOutcome.Deleted ? Results.NoContent() : Problem(outcome);
    }

    /// <summary>
    /// A video's top comments, a page at a time. <c>sort</c>, <c>cursor</c> and <c>limit</c> are read as text, so that a value that is
    /// not ours gets the validation problem, as the feed's do; they are checked before the video, as a write's body is.
    /// </summary>
    private static async Task<IResult> ListAsync(
        string id, string? sort, string? cursor, string? limit, CommunityDbContext db, CancellationToken ct)
    {
        var errors = new Dictionary<string, string[]>();
        // B3 adds "top".
        if (sort is not (null or "newest"))
        {
            errors["sort"] = ["sort must be newest."];
        }

        var (after, take) = ReadPage(cursor, limit, errors);
        if (errors.Count > 0)
        {
            return Problems.Validation(errors);
        }

        // The public rule by its one copy, and the counter in the same read: a video with no counter row has had no comment.
        var video = Guid.TryParse(id, out var videoId)
            ? await db.Videos.Where(Video.IsPublic)
                .Where(v => v.VideoId == videoId)
                .Select(v => new
                {
                    v.CreatorId,
                    v.CommentsEnabled,
                    Total = db.VideoStats.Where(s => s.VideoId == v.VideoId).Select(s => (long?)s.Comments).SingleOrDefault() ?? 0,
                })
                .SingleOrDefaultAsync(ct)
            : null;
        if (video is null)
        {
            return Problems.VideoNotPublic();
        }

        if (!video.CommentsEnabled)
        {
            return Results.Ok(new CommentPage(CommentsEnabled: false, Total: 0, [], NextCursor: null));
        }

        var rows = await CommentQueries.TopPage(db, videoId, after, take + 1).ToListAsync(ct);
        var (items, next) = await PageAsync(db, rows, take, video.CreatorId, ct);
        return Results.Ok(new CommentPage(CommentsEnabled: true, video.Total, items, next));
    }

    /// <summary>
    /// A top comment's replies, a page at a time, paged as the list is. The parent answers first, as every call by a comment's id
    /// does (<see cref="CommentTarget.Unreachable"/>). A reply's list is empty: a reply to a reply is stored under its top comment.
    /// </summary>
    private static async Task<IResult> RepliesAsync(string id, string? cursor, string? limit, CommunityDbContext db, CancellationToken ct)
    {
        var errors = new Dictionary<string, string[]>();
        var (after, take) = ReadPage(cursor, limit, errors);
        if (errors.Count > 0)
        {
            return Problems.Validation(errors);
        }

        if (!Guid.TryParse(id, out var parentId) || await CommentQueries.FindAsync(db, parentId, ct) is not { } parent)
        {
            return Problems.NotFound();
        }

        if (parent.Unreachable is { } refused)
        {
            return Problem(refused);
        }

        var rows = await CommentQueries.RepliesPage(db, parentId, after, take + 1).ToListAsync(ct);
        var (items, next) = await PageAsync(db, rows, take, parent.CreatorId, ct);
        return Results.Ok(new RepliesPage(items, next));
    }

    /// <summary>Both lists' cursor and page size; each value that is not ours adds its key to <paramref name="errors"/>.</summary>
    private static (CommentCursor? After, int Take) ReadPage(string? cursor, string? limit, Dictionary<string, string[]> errors)
    {
        CommentCursor? after = null;
        if (!string.IsNullOrEmpty(cursor) && !CommentCursor.TryParse(cursor, out after))
        {
            errors["cursor"] = ["cursor is not one a comment list made."];
        }

        int? take = limit is null ? CommentQueries.DefaultLimit
            : int.TryParse(limit, NumberStyles.Integer, CultureInfo.InvariantCulture, out var value) && value is >= 1 and <= CommentQueries.MaxLimit
                ? value
                : null;
        if (take is null)
        {
            errors["limit"] = [$"limit must be a whole number between 1 and {CommentQueries.MaxLimit}."];
        }

        return (after, take ?? 0);
    }

    /// <summary>
    /// A page out of one row more than it holds: when that row came back, another page follows, and the page's last comment is
    /// its cursor. The page's authors are read in one query.
    /// </summary>
    private static async Task<(List<CommentResponse> Items, string? NextCursor)> PageAsync(
        CommunityDbContext db, List<Comment> rows, int take, Guid creatorId, CancellationToken ct)
    {
        var page = rows.Take(take).ToList();
        var authors = await AuthorResolver.ResolveAsync(db, [.. page.Select(c => c.AuthorId)], ct);
        var items = page.Select(c => CommentResponse.From(c, authors[c.AuthorId], c.AuthorId == creatorId)).ToList();
        var next = rows.Count > take ? new CommentCursor(page[^1].CreatedAt, page[^1].Id).Encode() : null;
        return (items, next);
    }

    private static async Task<CommentResponse> ResponseAsync(CommunityDbContext db, Comment comment, bool byCreator, CancellationToken ct)
    {
        var authors = await AuthorResolver.ResolveAsync(db, [comment.AuthorId], ct);
        return CommentResponse.From(comment, authors[comment.AuthorId], byCreator);
    }

    private static IResult Problem(CommentOutcome outcome) => outcome switch
    {
        CommentOutcome.VideoNotPublic => Problems.VideoNotPublic(),
        CommentOutcome.CommentsOff => Problems.CommentsOff(),
        CommentOutcome.NotYours => Problems.NotYours(),
        _ => Problems.NotFound(),
    };
}
