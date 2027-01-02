using System.Security.Claims;

using NewStore.Community.Profiles;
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
