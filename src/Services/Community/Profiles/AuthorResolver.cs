using System.ComponentModel.DataAnnotations.Schema;

using Microsoft.EntityFrameworkCore;

namespace NewStore.Community.Profiles;

/// <summary>
/// The name shown beside what a user wrote or did. In JSON always <c>{"id","name","avatarPath","channelSlug"}</c>;
/// <see cref="ChannelSlug"/> is set only when the name is a channel's, which a page can then link to.
/// </summary>
public sealed record Author(Guid Id, string Name, string? AvatarPath, string? ChannelSlug);

/// <summary>
/// The one rule for whose name shows, read each time a list is read and never stored with a comment, a review or a notification,
/// so a renamed channel or a chosen name shows everywhere at once.
/// </summary>
public static class AuthorResolver
{
    /// <summary>
    /// One read for a page of ids, each answered by the first of: the channel Community holds that the user owns (its name, avatar
    /// and slug); the user's profile (its name and avatar, no slug); without a row, <see cref="Profile.DefaultName(Guid)"/>. Every
    /// id has an answer.
    /// </summary>
    public static async Task<IReadOnlyDictionary<Guid, Author>> ResolveAsync(
        CommunityDbContext db, IReadOnlyCollection<Guid> userIds, CancellationToken ct)
    {
        if (userIds.Count == 0)
        {
            return new Dictionary<Guid, Author>();
        }

        // Distinct: a page often names one author twice, and unnest would return their row twice.
        var ids = userIds.Distinct().ToArray();
        // Catalog allows one channel per user (its unique index on creator_id), so the lateral join finds at most one; LIMIT 1 keeps
        // the answer one row per user whatever the copy holds. ToListAsync with nothing before it, so the SQL runs as written.
        var rows = await db.Database.SqlQuery<AuthorRow>(
            $"""
            SELECT u.user_id, c.name AS channel_name, c.avatar_path AS channel_avatar_path, c.slug AS channel_slug,
                   p.display_name, p.avatar_path AS profile_avatar_path
            FROM unnest({ids}) AS u(user_id)
            LEFT JOIN LATERAL (
                SELECT name, avatar_path, slug FROM channels WHERE owner_id = u.user_id ORDER BY channel_id LIMIT 1
            ) c ON true
            LEFT JOIN profiles p ON p.user_id = u.user_id
            """).ToListAsync(ct);
        return rows.ToDictionary(row => row.UserId, ToAuthor);
    }

    private static Author ToAuthor(AuthorRow row) =>
        row.ChannelSlug is { } slug
            ? new Author(row.UserId, row.ChannelName!, row.ChannelAvatarPath, slug)
            : new Author(row.UserId, row.DisplayName ?? Profile.DefaultName(row.UserId), row.ProfileAvatarPath, ChannelSlug: null);

    /// <summary>One row of the read: each column named, as Delivery's <c>ClaimRow</c> names its own.</summary>
    private sealed class AuthorRow
    {
        [Column("user_id")]
        public Guid UserId { get; init; }

        [Column("channel_name")]
        public string? ChannelName { get; init; }

        [Column("channel_avatar_path")]
        public string? ChannelAvatarPath { get; init; }

        [Column("channel_slug")]
        public string? ChannelSlug { get; init; }

        [Column("display_name")]
        public string? DisplayName { get; init; }

        [Column("profile_avatar_path")]
        public string? ProfileAvatarPath { get; init; }
    }
}
