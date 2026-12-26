namespace NewStore.Community.Reactions;

/// <summary>
/// One user's like or dislike of one video: at most one row per pair, its key. Written only by <see cref="ReactionWriter"/>, in the
/// transaction that moves the counters by the same change. No foreign key to <c>videos</c>: the writer checks the public rule
/// before it writes.
/// </summary>
public sealed class Reaction
{
    public const short Like = 1;

    public const short Dislike = -1;

    public Guid UserId { get; init; }

    public Guid VideoId { get; init; }

    /// <summary><see cref="Like"/> or <see cref="Dislike"/>. Taking a reaction back deletes the row.</summary>
    public short Value { get; init; }

    public DateTimeOffset UpdatedAt { get; init; }

    /// <summary>The stored value of <c>"like"</c> or <c>"dislike"</c>, exactly as written; null for any other text.</summary>
    public static short? FromName(string? name) => name switch
    {
        "like" => Like,
        "dislike" => Dislike,
        _ => null,
    };

    /// <summary>The API's name of a stored value; null for no reaction.</summary>
    public static string? ToName(short? value) => value switch
    {
        Like => "like",
        Dislike => "dislike",
        _ => null,
    };
}
