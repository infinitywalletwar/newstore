using System.Diagnostics.CodeAnalysis;

using Microsoft.EntityFrameworkCore;

using NewStore.Catalog.Channels;
using NewStore.Catalog.Editions;
using NewStore.Catalog.Stats;

namespace NewStore.Catalog.Videos;

/// <summary>The database reads behind the video and channel endpoints.</summary>
public static class VideoQueries
{
    /// <summary>The most cards "Up next" shows (docs/requirements.md, V-6).</summary>
    public const int RelatedLimit = 12;

    /// <summary>The most titles the search box suggests (docs/requirements.md, V-6).</summary>
    public const int SuggestLimit = 8;

    /// <summary>The fewest characters, after trimming, that get suggestions.</summary>
    public const int SuggestMinLength = 2;

    /// <summary>
    /// The collation the suggestions fold and order titles by: PostgreSQL's built-in <c>pg_c_utf8</c>, whose <c>lower</c> uses
    /// Unicode's simple case mapping and whose order is the code points'. It is the same on every server, whatever the database's
    /// own locale (CloudNativePG creates the cluster's with C; the tests' PostgreSQL has en_US.utf8). The index
    /// <c>ix_videos_title_prefix</c> is built on the same expressions, so a change here needs a migration too (SuggestPlanTests).
    /// </summary>
    private const string TitleCollation = "pg_c_utf8";

    private const string LowerInSql =
        "EF translates this ToLower() to PostgreSQL's lower() under TitleCollation; it never runs in .NET, so no .NET culture applies.";

    /// <summary>
    /// A page of published videos with <paramref name="filter"/> applied (each filter narrows the answer), in the order it
    /// asks for. With <see cref="VideoFilter.Ids"/>: those of the ids that pass, in the order asked, as one page; page and sort
    /// do not apply. A URL is <paramref name="mediaBaseUrl"/>, a slash and the stored path, built in the query.
    /// </summary>
    public static async Task<PagedResult<VideoSummary>> ListAsync(
        CatalogDbContext db, string mediaBaseUrl, VideoFilter filter, int page, int pageSize, CancellationToken ct)
    {
        var onSale = OnSale(db);
        var rows = Published(db);

        // The tsquery is built inside each lambda: EF translates the call, it can't run it in memory.
        var search = filter.Search;
        if (search is not null)
        {
            var pattern = $"%{EscapeLike(search)}%";
            rows = rows.Where(r => r.Video.SearchVector.Matches(EF.Functions.WebSearchToTsQuery("simple", search))
                || EF.Functions.ILike(r.Channel.Name, pattern, "\\"));
        }

        if (filter.Category is { } category)
        {
            rows = rows.Where(r => r.Video.Category == category);
        }

        // scarce lists only what is on sale; with ids the sort, and so this filter, does not apply.
        if (filter.OnSale || (filter.Sort == VideoSort.Scarce && filter.Ids is null))
        {
            rows = rows.Where(r => onSale.Any(e => e.VideoId == r.Video.Id));
        }

        if (filter.Format is { } format)
        {
            rows = rows.Where(r => onSale.Any(e => e.VideoId == r.Video.Id && e.Format == format));
        }

        // An edition with fewer copies exists exactly when the scarcest edition (the one the card names) has fewer.
        if (filter.CopiesLeftUnder is { } under)
        {
            rows = rows.Where(r => onSale.Any(e => e.VideoId == r.Video.Id && e.CopiesLeft < under));
        }

        if (filter.Ids is { } ids)
        {
            return await ByIdsAsync(db, mediaBaseUrl, rows, ids, ct);
        }

        var ordered = filter.Sort switch
        {
            // The smallest copies_left on sale is the scarcest edition's, so the order and the card's ScarcestEdition agree.
            VideoSort.Scarce => rows.OrderBy(r => onSale.Where(e => e.VideoId == r.Video.Id).Min(e => e.CopiesLeft))
                .ThenByDescending(r => r.Video.PublishedAt).ThenBy(r => r.Video.Id),
            // A video nobody has viewed or liked has no stats and is not popular. Both keys are video_stats' own columns, so the
            // index ix_video_stats_popular hands the rows over in this order and the page stops after its last row (PopularSortTests).
            VideoSort.Popular => rows.Where(r => r.Stats != null)
                .OrderByDescending(r => r.Stats!.ViewsLast7Days).ThenByDescending(r => r.Stats!.VideoId),
            // A video nobody has reviewed has no average and is not listed. The partial index ix_video_stats_rating is built on the
            // average as EF writes it (rating_sum::double precision / rating_count::double precision) and on rows with
            // rating_count > 0, and hands the rows over in this order while the keys stay as they are (RatingSortTests). The
            // planner uses a partial index only when it sees, while planning, that the WHERE implies rating_count > 0. EF sends
            // this literal as a literal, so that holds under any plan. A variable would be a parameter, whose value a custom plan
            // sees and a generic plan (a prepared statement reused) does not, so keep the literal.
            VideoSort.Rating => rows.Where(r => r.Stats != null && r.Stats.RatingCount > 0)
                .OrderByDescending(r => (double)r.Stats!.RatingSum / r.Stats!.RatingCount)
                .ThenByDescending(r => r.Stats!.RatingCount).ThenByDescending(r => r.Stats!.VideoId),
            VideoSort.Default when search is not null => rows
                .OrderByDescending(r => r.Video.SearchVector.Rank(EF.Functions.WebSearchToTsQuery("simple", search)))
                .ThenByDescending(r => r.Video.PublishedAt).ThenBy(r => r.Video.Id),
            _ => rows.OrderByDescending(r => r.Video.PublishedAt).ThenBy(r => r.Video.Id),
        };
        var result = await PageOfAsync(mediaBaseUrl, ordered, page, pageSize, ct);
        return result with { Items = await WithEditionsAsync(db, result.Items, ct) };
    }

    /// <summary>
    /// A channel's published videos, newest first; with <paramref name="onSale"/>, only those with an edition on sale. The cards
    /// come without their editions, so the page can be cached: the caller adds them with <see cref="WithEditionsAsync"/>.
    /// </summary>
    public static Task<PagedResult<VideoSummary>> OfChannelAsync(
        CatalogDbContext db, string mediaBaseUrl, Guid channelId, bool onSale, int page, int pageSize, CancellationToken ct)
    {
        var editions = OnSale(db);
        var rows = Published(db).Where(r => r.Video.ChannelId == channelId);
        if (onSale)
        {
            rows = rows.Where(r => editions.Any(e => e.VideoId == r.Video.Id));
        }

        return PageOfAsync(mediaBaseUrl, rows.OrderByDescending(r => r.Video.PublishedAt).ThenBy(r => r.Video.Id), page, pageSize, ct);
    }

    /// <summary>
    /// The cards with their editions on sale, read now: one query for every card (<c>video_id = ANY (...)</c>, which the index
    /// on <c>video_id</c> can serve), so copies left lag only as Catalog's copy of the editions does (ADR 0011).
    /// </summary>
    public static async Task<List<VideoSummary>> WithEditionsAsync(
        CatalogDbContext db, IReadOnlyList<VideoSummary> cards, CancellationToken ct)
    {
        if (cards.Count == 0)
        {
            return [];
        }

        var ids = cards.Select(c => c.Id).ToArray();
        var editions = (await OnSale(db).AsNoTracking().Where(e => ids.Contains(e.VideoId)).ToListAsync(ct)).ToLookup(e => e.VideoId);
        return [.. cards.Select(c => c with
        {
            // The lowest price; the id breaks a tie, so one edition is named.
            CheapestEdition = OnCard(editions[c.Id].OrderBy(e => e.Price).ThenBy(e => e.Id)),
            // The fewest copies left, then the cheaper. Its copies are the minimum that sort=scarce orders by.
            ScarcestEdition = OnCard(editions[c.Id].OrderBy(e => e.CopiesLeft).ThenBy(e => e.Price).ThenBy(e => e.Id)),
        })];
    }

    /// <summary>
    /// A published video with its counts and its channel's subscribers, in one query. A draft is not found: it is no one's page,
    /// its creator's included.
    /// </summary>
    public static async Task<VideoDetails?> FindAsync(CatalogDbContext db, string mediaBaseUrl, Guid id, CancellationToken ct) =>
        await (from r in Published(db)
               where r.Video.Id == id
               join cs in db.ChannelStats on r.Channel.Id equals cs.ChannelId into channelStats
               from cs in channelStats.DefaultIfEmpty()
               select new VideoDetails(
                   r.Video.Id, r.Video.Title, r.Video.Description, r.Video.DurationSeconds, r.Video.PublishedAt!.Value,
                   new VideoPageChannel(r.Channel.Id, r.Channel.Name, r.Channel.Slug, cs == null ? 0 : cs.Subscribers),
                   r.Video.ThumbnailPath == null ? null : mediaBaseUrl + "/" + r.Video.ThumbnailPath,
                   r.Video.PlaylistPath == null ? null : mediaBaseUrl + "/" + r.Video.PlaylistPath,
                   r.Video.Category, r.Video.Tags,
                   r.Stats == null ? 0 : r.Stats.Views,
                   r.Stats == null ? 0 : r.Stats.Likes,
                   r.Stats == null || r.Stats.RatingCount == 0 ? null : (double?)r.Stats.RatingSum / r.Stats.RatingCount,
                   r.Stats == null ? 0 : r.Stats.RatingCount))
            .FirstOrDefaultAsync(ct);

    /// <summary>
    /// "Up next" for a published video: up to <see cref="RelatedLimit"/> cards of other published videos, the same channel's
    /// first (newest first), then the same category's from other channels, by views in the last 7 days. A video without stats
    /// counts 0 views; among equal views the newer comes first, then the lower id. Null when the video is unknown or not published.
    /// </summary>
    public static async Task<List<VideoSummary>?> RelatedAsync(
        CatalogDbContext db, string mediaBaseUrl, Guid id, CancellationToken ct)
    {
        var video = await db.Videos
            .Where(v => v.Id == id && v.Status == VideoStatus.Published)
            .Select(v => new { v.ChannelId, v.Category })
            .FirstOrDefaultAsync(ct);
        if (video is null)
        {
            return null;
        }

        var others = Published(db).Where(r => r.Video.Id != id);
        var sameChannel = await Cards(others
                .Where(r => r.Video.ChannelId == video.ChannelId)
                .OrderByDescending(r => r.Video.PublishedAt).ThenBy(r => r.Video.Id)
                .Take(RelatedLimit), mediaBaseUrl)
            .ToListAsync(ct);

        // The channel's part holds every other video of the channel, those of this category too, unless it filled the list.
        // So the category's part leaves the channel out, and a video never appears twice.
        var sameCategory = sameChannel.Count == RelatedLimit ? [] : await Cards(others
                .Where(r => r.Video.Category == video.Category && r.Video.ChannelId != video.ChannelId)
                .OrderByDescending(r => r.Stats == null ? 0 : r.Stats.ViewsLast7Days)
                .ThenByDescending(r => r.Video.PublishedAt).ThenBy(r => r.Video.Id)
                .Take(RelatedLimit - sameChannel.Count), mediaBaseUrl)
            .ToListAsync(ct);

        return await WithEditionsAsync(db, [.. sameChannel, .. sameCategory], ct);
    }

    /// <summary>
    /// Up to <see cref="SuggestLimit"/> distinct titles of published videos that start with <paramref name="q"/>, trimmed,
    /// ignoring case; in the order of the lower-cased title, then of the title, so two titles that differ only in case are two.
    /// None for fewer than <see cref="SuggestMinLength"/> characters, or for more than a title holds, which starts no title,
    /// and none for a text with a NUL character, which no title holds.
    /// </summary>
    [SuppressMessage("Globalization", "CA1304:Specify CultureInfo", Justification = LowerInSql)]
    [SuppressMessage("Globalization", "CA1311:Specify a culture or use an invariant version", Justification = LowerInSql)]
    public static async Task<List<string>> SuggestAsync(CatalogDbContext db, string? q, CancellationToken ct)
    {
        // The column counts characters (code points), as EnumerateRunes does; String.Length counts UTF-16 units, two for an emoji.
        var text = q?.Trim() ?? "";
        var length = text.EnumerateRunes().Count();
        if (length < SuggestMinLength || length > Video.TitleMaxLength)
        {
            return [];
        }

        // PostgreSQL's text cannot store the character with code zero, so no title starts with one; sent as a parameter, it would
        // fail the statement and answer a 500 to whoever typed %00.
        if (text.Contains('\0', StringComparison.Ordinal))
        {
            return [];
        }

        // Both sides are lower-cased by PostgreSQL under one collation, so the text and the titles fold alike. The escaped text
        // is a constant prefix when the statement is planned, which the index ix_videos_title_prefix serves in its order; the
        // index holds published videos only, so this WHERE must keep saying Published. The escape character is named: without
        // one, Npgsql sends ESCAPE '', and the backslashes EscapeLike adds would be text.
        var pattern = EscapeLike(text) + "%";
        return await db.Videos
            .Where(v => v.Status == VideoStatus.Published)
            .Select(v => new
            {
                Folded = EF.Functions.Collate(v.Title, TitleCollation).ToLower(),
                Title = EF.Functions.Collate(v.Title, TitleCollation),
            })
            .Where(t => EF.Functions.Like(t.Folded, EF.Functions.Collate(pattern, TitleCollation).ToLower(), "\\"))
            // GROUP BY and not Distinct(): EF puts a DISTINCT in a subquery with the ORDER BY and LIMIT outside it, and PostgreSQL
            // then plans the subquery for every matching row, deduplicating all of them before it sorts (SuggestPlanTests). With
            // the grouping, the order and the limit in one statement, it reads the index in order and stops after eight titles.
            .GroupBy(t => new { t.Folded, t.Title })
            .Select(g => g.Key)
            .OrderBy(k => k.Folded).ThenBy(k => k.Title)
            .Select(k => k.Title)
            .Take(SuggestLimit)
            .ToListAsync(ct);
    }

    /// <summary>The videos of the channel <paramref name="creatorId"/> owns, of every status, newest created first.</summary>
    public static async Task<MyVideo[]> OfCreatorAsync(CatalogDbContext db, string mediaBaseUrl, Guid creatorId, CancellationToken ct)
    {
        var rows = await (from v in db.Videos
                          join c in db.Channels on v.ChannelId equals c.Id
                          where c.CreatorId == creatorId
                          orderby v.CreatedAt descending, v.Id descending
                          select new
                          {
                              v.Id,
                              v.Title,
                              v.Status,
                              v.CreatedAt,
                              v.PublishedAt,
                              ThumbnailUrl = v.ThumbnailPath == null ? null : mediaBaseUrl + "/" + v.ThumbnailPath,
                          }).ToArrayAsync(ct);
        return [.. rows.Select(r => new MyVideo(r.Id, r.Title, r.Status.ToString(), r.CreatedAt, r.PublishedAt, r.ThumbnailUrl))];
    }

    /// <summary>
    /// One of the videos of the channel <paramref name="creatorId"/> owns, in any status. Someone else's video is not found,
    /// the same as an unknown id.
    /// </summary>
    public static async Task<MyVideoDetails?> FindMineAsync(
        CatalogDbContext db, string mediaBaseUrl, Guid creatorId, Guid id, CancellationToken ct)
    {
        var row = await (from v in db.Videos
                         join c in db.Channels on v.ChannelId equals c.Id
                         where v.Id == id && c.CreatorId == creatorId
                         select new
                         {
                             v.Id,
                             v.Title,
                             v.Description,
                             v.Status,
                             v.CreatedAt,
                             v.PublishedAt,
                             v.DurationSeconds,
                             ThumbnailUrl = v.ThumbnailPath == null ? null : mediaBaseUrl + "/" + v.ThumbnailPath,
                             PlaybackUrl = v.PlaylistPath == null ? null : mediaBaseUrl + "/" + v.PlaylistPath,
                             v.CommentsEnabled,
                         }).FirstOrDefaultAsync(ct);
        return row is null
            ? null
            : new MyVideoDetails(row.Id, row.Title, row.Description, row.Status.ToString(), row.CreatedAt, row.PublishedAt,
                row.DurationSeconds, row.ThumbnailUrl, row.PlaybackUrl, row.CommentsEnabled);
    }

    /// <summary>
    /// Published videos with their channel and their stats, if any: where every public list starts, so a list of ids that another
    /// service chose passes the same check as a page of the home page.
    /// </summary>
    private static IQueryable<VideoRow> Published(CatalogDbContext db) =>
        from v in db.Videos
        join c in db.Channels on v.ChannelId equals c.Id
        join s in db.VideoStats on v.Id equals s.VideoId into stats
        from s in stats.DefaultIfEmpty()
        where v.Status == VideoStatus.Published
        select new VideoRow { Video = v, Channel = c, Stats = s };

    /// <summary>Editions on sale in Catalog's copy of Inventory's editions (ADR 0011): the sale runs and copies are left.</summary>
    private static IQueryable<EditionCopy> OnSale(CatalogDbContext db) =>
        db.Editions.Where(e => e.EndedAt == null && e.CopiesLeft > 0);

    /// <summary>
    /// The cards of the rows, in their order, with their counts and without their editions. Picking the two editions in this
    /// projection made EF rank every edition of the store with <c>ROW_NUMBER() OVER (PARTITION BY video_id ...)</c> on each page,
    /// so <see cref="WithEditionsAsync"/> reads them for the page instead. The counts come from the row's own stats, one row
    /// per video, so they cost no such ranking.
    /// </summary>
    private static IQueryable<VideoSummary> Cards(IQueryable<VideoRow> rows, string mediaBaseUrl) =>
        rows.Select(r => new VideoSummary(
            r.Video.Id, r.Video.Title, r.Video.DurationSeconds, r.Video.PublishedAt!.Value,
            new ChannelRef(r.Channel.Id, r.Channel.Name, r.Channel.Slug),
            r.Video.ThumbnailPath == null ? null : mediaBaseUrl + "/" + r.Video.ThumbnailPath,
            r.Video.Category, null, null,
            r.Stats == null ? 0 : r.Stats.Views,
            r.Stats == null ? 0 : r.Stats.Likes,
            r.Stats == null || r.Stats.RatingCount == 0 ? null : (double?)r.Stats.RatingSum / r.Stats.RatingCount,
            r.Stats == null ? 0 : r.Stats.RatingCount));

    private static EditionOnSale? OnCard(IEnumerable<EditionCopy> ordered) =>
        ordered.Select(e => new EditionOnSale(e.Format, e.Price, e.CopiesLeft)).FirstOrDefault();

    /// <summary>
    /// The cards of <paramref name="ids"/> that pass <paramref name="rows"/>, in the order asked, each once. An id that is
    /// unknown or not public is left out without an error: the caller's list may be older than the video's state.
    /// </summary>
    private static async Task<PagedResult<VideoSummary>> ByIdsAsync(
        CatalogDbContext db, string mediaBaseUrl, IQueryable<VideoRow> rows, IReadOnlyList<Guid> ids, CancellationToken ct)
    {
        var position = new Dictionary<Guid, int>();
        foreach (var id in ids)
        {
            position.TryAdd(id, position.Count);
        }

        var asked = position.Keys.ToArray();
        var cards = asked.Length == 0 ? [] : await Cards(rows.Where(r => asked.Contains(r.Video.Id)), mediaBaseUrl).ToListAsync(ct);
        return new PagedResult<VideoSummary>(
            await WithEditionsAsync(db, [.. cards.OrderBy(c => position[c.Id])], ct), 1, VideoFilter.MaxIds, cards.Count);
    }

    /// <summary>A page of cards without their editions, and the count of the whole ordered set.</summary>
    private static async Task<PagedResult<VideoSummary>> PageOfAsync(
        string mediaBaseUrl, IQueryable<VideoRow> ordered, int page, int pageSize, CancellationToken ct)
    {
        var total = await ordered.CountAsync(ct);
        var items = await Cards(ordered.Skip((page - 1) * pageSize).Take(pageSize), mediaBaseUrl).ToListAsync(ct);
        return new PagedResult<VideoSummary>(items, page, pageSize, total);
    }

    // LIKE and ILIKE treat % and _ as wildcards. Both callers name \ as the escape character: without one, Npgsql sends
    // ESCAPE '', and the backslashes added here would be text. Escape all three so "50%" searches for the text "50%".
    private static string EscapeLike(string text) =>
        text.Replace("\\", "\\\\", StringComparison.Ordinal)
            .Replace("%", "\\%", StringComparison.Ordinal)
            .Replace("_", "\\_", StringComparison.Ordinal);

    /// <summary>A video joined to its channel and its stats, so the lists can filter and order on all three.</summary>
    private sealed class VideoRow
    {
        public required Video Video { get; init; }

        public required Channel Channel { get; init; }

        /// <summary>Null until Community has published the video's first stats (a left join).</summary>
        public required VideoStatsCopy? Stats { get; init; }
    }
}
