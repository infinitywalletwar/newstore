using System.Diagnostics.CodeAnalysis;

using NewStore.Community.Subscriptions;

namespace NewStore.Community.Comments;

/// <summary>
/// A comment's place in a list by the order both lists share: its creation time, then its id. The last comment of a page is the
/// next page's cursor, among a video's top comments and among a comment's replies alike. A time and an id are what the feed's cursor
/// holds, so this one is written and read by <see cref="FeedCursor"/>: one encoder, one parser. So a cursor of either comment list,
/// or of the feed, reads as a place here. It is not signed: a client that makes one up can only start a list at another place.
/// </summary>
public sealed record CommentCursor(DateTimeOffset CreatedAt, Guid Id)
{
    public string Encode() => new FeedCursor(CreatedAt, Id).Encode();

    /// <summary>Reads a cursor that <see cref="Encode"/>, or the feed, made; false for any other text.</summary>
    public static bool TryParse(string? text, [NotNullWhen(true)] out CommentCursor? cursor)
    {
        cursor = FeedCursor.TryParse(text, out var place) ? new CommentCursor(place.PublishedAt, place.VideoId) : null;
        return cursor is not null;
    }
}
