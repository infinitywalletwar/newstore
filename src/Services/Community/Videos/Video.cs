using System.Linq.Expressions;

namespace NewStore.Community.Videos;

/// <summary>
/// Community's copy of one of Catalog's videos, as its newest <c>VideoSnapshot</c> described it (ADR 0042). Written only by
/// <see cref="VideoSnapshotHandler"/>. There is no foreign key to <c>channels</c>: a video's snapshot and its channel's have
/// different keys, so either can arrive first.
/// </summary>
public sealed class Video
{
    /// <summary>
    /// The one rule for "this video is public", for every query that must leave out the others: published and public. A status or a
    /// visibility this build does not know is not public. An expression, so EF Core turns it into SQL inside a LINQ query:
    /// <c>db.Videos.Where(Video.IsPublic)</c>.
    /// <para>
    /// This property is the rule's only copy. Raw SQL cannot use it and must not repeat its two literals: a statement written in SQL
    /// first reads the ids it may touch with <c>Where(Video.IsPublic)</c>, in the same transaction, and takes them as a parameter.
    /// </para>
    /// </summary>
    public static Expression<Func<Video, bool>> IsPublic { get; } =
        video => video.Status == "Published" && video.Visibility == "Public";

    /// <summary>The video's id in Catalog, not generated here.</summary>
    public Guid VideoId { get; init; }

    public Guid ChannelId { get; init; }

    public Guid CreatorId { get; init; }

    public required string Title { get; init; }

    public string? ThumbnailPath { get; init; }

    public int DurationSeconds { get; init; }

    /// <summary>As Catalog sent it, a known value or not (<c>Draft</c> and <c>Published</c> today).</summary>
    public required string Status { get; init; }

    /// <summary>As Catalog sent it (<c>Public</c>, <c>Unlisted</c> or <c>Private</c>).</summary>
    public required string Visibility { get; init; }

    public bool CommentsEnabled { get; init; }

    public DateTimeOffset? PublishedAt { get; init; }

    /// <summary>The version of the snapshot this row came from. A snapshot with a version at or below it changes nothing.</summary>
    public long Version { get; init; }
}
