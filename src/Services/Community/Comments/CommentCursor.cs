using System.Buffers;
using System.Buffers.Binary;
using System.Buffers.Text;
using System.Diagnostics.CodeAnalysis;

using NewStore.Community.Subscriptions;

namespace NewStore.Community.Comments;

/// <summary>
/// A comment's place in a list by the order both lists share: its creation time, then its id. The last comment of a page is the
/// next page's cursor, among a video's top comments and among a comment's replies alike. The client gets it as an opaque string,
/// laid out as <see cref="FeedCursor"/> lays out the feed's (base64url of a format byte, the time's UTC ticks and the id's 16
/// bytes) with a format byte of its own, so a feed's cursor is not read as one. It is not signed: a client that makes one up can
/// only start a list at another place.
/// </summary>
public sealed record CommentCursor(DateTimeOffset CreatedAt, Guid Id)
{
    /// <summary>The feed's is 1.</summary>
    private const byte Format = 2;

    private const int Length = 1 + sizeof(long) + 16;

    public string Encode()
    {
        Span<byte> bytes = stackalloc byte[Length];
        bytes[0] = Format;
        BinaryPrimitives.WriteInt64BigEndian(bytes[1..], CreatedAt.UtcTicks);
        Id.TryWriteBytes(bytes[9..], bigEndian: true, out _);
        return Base64Url.EncodeToString(bytes);
    }

    /// <summary>Reads a cursor that <see cref="Encode"/> made; false for any other text.</summary>
    public static bool TryParse(string? text, [NotNullWhen(true)] out CommentCursor? cursor)
    {
        cursor = null;
        Span<byte> bytes = stackalloc byte[Length];
        if (text is null
            || Base64Url.DecodeFromChars(text, bytes, out _, out var written) != OperationStatus.Done
            || written != Length
            || bytes[0] != Format)
        {
            return false;
        }

        var ticks = BinaryPrimitives.ReadInt64BigEndian(bytes[1..]);
        if (ticks < DateTimeOffset.MinValue.UtcTicks || ticks > DateTimeOffset.MaxValue.UtcTicks)
        {
            return false;
        }

        cursor = new CommentCursor(new DateTimeOffset(ticks, TimeSpan.Zero), new Guid(bytes[9..], bigEndian: true));
        return true;
    }
}
