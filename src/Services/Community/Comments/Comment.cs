namespace NewStore.Community.Comments;

/// <summary>
/// A comment on a video, or a reply under one. Written only by <see cref="CommentWriter"/>, in the transaction that moves the
/// counters by the same change. A deleted comment keeps its row, with <see cref="DeletedAt"/>, and is never returned; a reply
/// under a deleted top comment is hidden with it, its own row unchanged. No foreign key to <c>videos</c>: the writer checks the
/// public rule before it writes.
/// </summary>
public sealed class Comment
{
    /// <summary>The most UTF-16 units of a text (<see cref="string.Length"/>), as a browser's maxLength counts them.</summary>
    public const int MaxTextLength = 2_000;

    /// <summary>A version 7 uuid, made from the time of the request that wrote the comment.</summary>
    public Guid Id { get; init; }

    public Guid VideoId { get; init; }

    /// <summary>The token's <c>sub</c> of the user who wrote it.</summary>
    public Guid AuthorId { get; init; }

    /// <summary>Null for a top comment. A reply's is a top comment, never another reply, so the tree has one level.</summary>
    public Guid? ParentId { get; init; }

    /// <summary>Stored trimmed and otherwise as sent, markup and direction controls included (<see cref="ValidText"/>).</summary>
    public required string Text { get; init; }

    public long Likes { get; init; }

    /// <summary>A top comment's replies that are not deleted; 0 on a reply.</summary>
    public long Replies { get; init; }

    public bool Pinned { get; init; }

    public DateTimeOffset? EditedAt { get; init; }

    public DateTimeOffset? DeletedAt { get; init; }

    public DateTimeOffset CreatedAt { get; init; }

    /// <summary><paramref name="text"/> trimmed, when that is 1 to <see cref="MaxTextLength"/> characters; else null.</summary>
    public static string? ValidText(string? text) =>
        text?.Trim() is { Length: >= 1 and <= MaxTextLength } trimmed ? trimmed : null;
}
