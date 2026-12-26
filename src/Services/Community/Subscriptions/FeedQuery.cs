using Microsoft.EntityFrameworkCore;

using NewStore.Community.Videos;

namespace NewStore.Community.Subscriptions;

/// <summary>
/// The subscriptions feed: the public videos of the channels a user follows, newest first by <c>(published_at, video_id)</c>, after
/// a cursor. For each followed channel PostgreSQL walks the index <c>(channel_id, published_at, video_id)</c> backwards from the
/// cursor until it has <c>take</c> public videos, and then keeps the newest <c>take</c> of them all. So a page reads about
/// channels × <c>take</c> index entries, plus the private and unlisted ones it passes, however many videos the channels have.
/// </summary>
public static class FeedQuery
{
    public const int DefaultLimit = 20;

    public const int MaxLimit = 50;

    /// <summary>
    /// Up to <paramref name="take"/> videos after <paramref name="after"/>, or from the newest when it is null. A video without a
    /// publish time has no place in the order, so it is left out.
    /// </summary>
    public static IQueryable<FeedCursor> Page(CommunityDbContext db, Guid userId, FeedCursor? after, int take)
    {
        var videos = db.Videos.Where(Video.IsPublic).Where(v => v.PublishedAt != null);
        if (after is not null)
        {
            // A row value comparison, (published_at, video_id) < (@at, @id): older, or as old with a smaller id.
            videos = videos.Where(v => EF.Functions.LessThan(
                ValueTuple.Create(v.PublishedAt, v.VideoId), ValueTuple.Create((DateTimeOffset?)after.PublishedAt, after.VideoId)));
        }

        // The subscription's column in the inner projection keeps the join LATERAL. A subquery that refers to the outer row only
        // in its WHERE becomes a plain join, and its Take becomes ROW_NUMBER() over every public video of every channel: measured,
        // a sequential scan of videos and a sort of all of them. A reference outside the WHERE makes EF Core run the subquery once
        // per subscription, as JOIN LATERAL, which walks that channel's index backwards and stops after take rows. EF Core drops
        // the unused column from the SQL. FeedTests.The_feed_query_uses_the_index fails when the SQL has no JOIN LATERAL, or when
        // the plan does not walk ix_videos_channel_id_published_at_video_id backwards once per channel for at most a page.
        return db.Subscriptions
            .Where(s => s.UserId == userId)
            .SelectMany(s => videos
                .Where(v => v.ChannelId == s.ChannelId)
                .OrderByDescending(v => v.PublishedAt).ThenByDescending(v => v.VideoId)
                .Take(take)
                .Select(v => new { v.PublishedAt, v.VideoId, KeepsTheJoinLateral = s.ChannelId }))
            .OrderByDescending(v => v.PublishedAt).ThenByDescending(v => v.VideoId)
            .Take(take)
            .Select(v => new FeedCursor(v.PublishedAt!.Value, v.VideoId));
    }
}
