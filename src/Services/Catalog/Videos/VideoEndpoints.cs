using System.Diagnostics;
using System.Security.Claims;

using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Caching.Hybrid;
using Microsoft.Extensions.Options;

using NewStore.Catalog.Caching;
using NewStore.Catalog.Snapshots;
using NewStore.Messaging;
using NewStore.ServiceDefaults.Security;

namespace NewStore.Catalog.Videos;

public static class VideoEndpoints
{
    public static IEndpointRouteBuilder MapVideoEndpoints(this IEndpointRouteBuilder app)
    {
        app.MapGet("/videos", ListAsync);

        app.MapGet("/videos/{id:guid}", async (
            CatalogDbContext db, HybridCache cache, IOptions<CatalogOptions> options, Guid id, CancellationToken ct) =>
        {
            var mediaBaseUrl = options.Value.MediaBaseUrl;
            var key = $"video:{id}";
            // The channel is unknown until the row is read, so the tag is the video's own: a writer that
            // changes a channel drops its videos' tags (ADR 0009).
            var video = await cache.GetOrCreateAsync(
                key, (db, mediaBaseUrl, id, caller: Activity.Current),
                static (state, token) =>
                {
                    CacheTrace.Restore(state.caller);
                    return new ValueTask<VideoDetails?>(VideoQueries.FindAsync(state.db, state.mediaBaseUrl, state.id, token));
                },
                tags: [$"video:{id}"], cancellationToken: ct);
            if (video is null)
            {
                // GetOrCreateAsync caches the null as well; a missing video (or a draft) must be found once it exists (or is published).
                await cache.RemoveAsync(key, ct);
                return Results.Problem(statusCode: StatusCodes.Status404NotFound, title: "Video not found.");
            }

            return Results.Ok(video);
        });

        // "Up next" and the search box's suggestions (docs/requirements.md, V-6): public, not cached, bare JSON arrays. No :guid
        // constraint, as on /me/videos/{id}: a malformed id gets the same typed 404 as an unknown one, not routing's bare one.
        app.MapGet("/videos/{id}/related", async (
            string id, CatalogDbContext db, IOptions<CatalogOptions> options, CancellationToken ct) =>
            Guid.TryParse(id, out var videoId)
            && await VideoQueries.RelatedAsync(db, options.Value.MediaBaseUrl, videoId, ct) is { } cards
                ? Results.Ok(cards)
                : Problems.NotFound("Video"));
        app.MapGet("/search/suggest", async (CatalogDbContext db, string? q, CancellationToken ct) =>
            Results.Ok(await VideoQueries.SuggestAsync(db, q, ct)));

        // A draft is invisible here: /videos/{id} answers 404 for it, and the creator reads it in /me/videos and /me/videos/{id}.
        app.MapPost("/videos", CreateAsync).RequireAuthorization(Policies.SignedIn);
        app.MapGet("/me/videos", async (ClaimsPrincipal user, CatalogDbContext db, IOptions<CatalogOptions> options, CancellationToken ct) =>
            Results.Ok(await VideoQueries.OfCreatorAsync(db, options.Value.MediaBaseUrl, user.UserId(), ct)))
            .RequireAuthorization(Policies.SignedIn);

        // One of the caller's videos, a draft included, read straight from the database. Someone else's video is not in the
        // caller's collection, so it is a 404, the same answer as an unknown id. No :guid constraint, so a malformed id gets the
        // same typed 404 instead of the bare one of a route that does not match.
        app.MapGet("/me/videos/{id}", async (
            string id, ClaimsPrincipal user, CatalogDbContext db, IOptions<CatalogOptions> options, CancellationToken ct) =>
            Guid.TryParse(id, out var videoId)
            && await VideoQueries.FindMineAsync(db, options.Value.MediaBaseUrl, user.UserId(), videoId, ct) is { } video
                ? Results.Ok(video)
                : Problems.NotFound("Video"))
            .RequireAuthorization(Policies.SignedIn);
        app.MapPatch("/videos/{id}", UpdateAsync).RequireAuthorization(Policies.SignedIn);

        // For Inventory and Media only. Read straight from the database: ownership decides who may sell or upload, so no cache.
        app.MapGet("/videos/{id:guid}/owner", async (CatalogDbContext db, Guid id, CancellationToken ct) =>
            await db.Videos.AsNoTracking()
                .Where(v => v.Id == id)
                .Join(db.Channels, v => v.ChannelId, c => c.Id, (v, c) => new { v.Id, c.CreatorId, v.Status })
                .FirstOrDefaultAsync(ct) is { } owner
                ? Results.Ok(new VideoOwner(owner.Id, owner.CreatorId, owner.Status.ToString()))
                : Results.Problem(statusCode: StatusCodes.Status404NotFound, title: "Video not found."))
            .RequireAuthorization(Policies.Clients("inventory", "media"));

        return app;
    }

    /// <summary>
    /// Search, browse and the home page's shelves: one endpoint whose filters combine. Paging and the filters are bound as text
    /// and parsed in <see cref="Paging"/> and <see cref="VideoFilter"/>, so every bad value, paging's included, is one
    /// validation problem that names it.
    /// </summary>
    private static async Task<IResult> ListAsync(
        CatalogDbContext db, IOptions<CatalogOptions> options, string? q, string? category, string? onSale, string? format,
        string? copiesLeftUnder, string? sort, string? ids, string? page, string? pageSize, CancellationToken ct)
    {
        var errors = new Dictionary<string, string[]>();
        var (pageNumber, size) = Paging.Parse(page, pageSize, errors);
        var filter = VideoFilter.Parse(q, category, onSale, format, copiesLeftUnder, sort, ids, errors);
        return errors.Count > 0
            ? Problems.Validation(errors)
            : Results.Ok(await VideoQueries.ListAsync(db, options.Value.MediaBaseUrl, filter, pageNumber, size, ct));
    }

    private static async Task<IResult> CreateAsync(
        CreateVideoRequest request, ClaimsPrincipal user, CatalogDbContext db, IOutbox outbox, TimeProvider time,
        IOptions<CatalogOptions> options, CancellationToken ct)
    {
        if (Validate(request) is { Count: > 0 } errors)
        {
            return Problems.Validation(errors);
        }

        // The creator is the token's subject; their channel is the one they own.
        var creatorId = user.UserId();
        var channelId = await db.Channels.Where(c => c.CreatorId == creatorId).Select(c => (Guid?)c.Id).FirstOrDefaultAsync(ct);
        if (channelId is null)
        {
            return Problems.Conflict("no-channel", "Open a channel before you add a video.");
        }

        var now = time.GetUtcNowToMicrosecond();
        var video = new Video
        {
            Id = Guid.CreateVersion7(),
            ChannelId = channelId.Value,
            Title = request.Title.Trim(),
            Description = request.Description ?? "",
            Status = VideoStatus.Draft,
            CreatedAt = now,
            Category = request.Category ?? VideoCategories.Other,
            Tags = Trimmed(request.Tags) ?? [],
        };

        // The row and its snapshot commit together, or neither does (ADR 0042). The snapshot is read from the inserted row.
        await using var transaction = await db.Database.BeginTransactionAsync(ct);
        db.Videos.Add(video);
        await db.SaveChangesAsync(ct);
        await CatalogSnapshots.EnqueueVideoAsync(db, outbox, video.Id, now, ct);
        await db.SaveChangesAsync(ct);
        await transaction.CommitAsync(ct);

        return Results.Created(
            $"/videos/{video.Id}", new MyVideo(video.Id, video.Title, video.Status.ToString(), video.CreatedAt, null, null));
    }

    private static async Task<IResult> UpdateAsync(
        string id, UpdateVideoRequest request, ClaimsPrincipal user, CatalogDbContext db, IOutbox outbox, HybridCache cache,
        TimeProvider time, IOptions<CatalogOptions> options, CancellationToken ct)
    {
        if (!Guid.TryParse(id, out var videoId))
        {
            return Problems.NotFound("Video");
        }

        if (Validate(request) is { Count: > 0 } errors)
        {
            return Problems.Validation(errors);
        }

        // The creator's videos are their channel's. A channel's creator and a video's channel never change, so this read
        // cannot go stale before the UPDATE uses it.
        var creatorId = user.UserId();
        var channel = await db.Channels.Where(c => c.CreatorId == creatorId).Select(c => new { c.Id, c.Slug }).FirstOrDefaultAsync(ct);

        // One UPDATE with the owner in its WHERE that sets only the fields the request names: two edits at once keep each other's
        // field, and on the same field the last one wins. The search column is generated from the title, the description and
        // the tags, so PostgreSQL rewrites it in the same statement and search finds the new words at once. The same statement
        // adds 1 to the version, and the transaction commits it with the snapshot (ADR 0042). The UPDATE's row lock lasts until
        // the commit, so a second edit of this video waits, then adds 1 to the version this one wrote.
        var title = request.Title?.Trim();
        var tags = Trimmed(request.Tags);
        await using var transaction = await db.Database.BeginTransactionAsync(ct);
        var changed = channel is null ? 0 : await db.Videos
            .Where(v => v.Id == videoId && v.ChannelId == channel.Id)
            .ExecuteUpdateAsync(set =>
            {
                set.SetProperty(v => v.Version, v => v.Version + 1);
                if (title is not null)
                {
                    set.SetProperty(v => v.Title, title);
                }

                if (request.Description is not null)
                {
                    set.SetProperty(v => v.Description, request.Description);
                }

                if (request.Category is not null)
                {
                    set.SetProperty(v => v.Category, request.Category);
                }

                if (tags is not null)
                {
                    set.SetProperty(v => v.Tags, tags);
                }

                // Community enforces the switch from the snapshot this edit enqueues below, so it is a field like the others.
                if (request.CommentsEnabled is { } commentsEnabled)
                {
                    set.SetProperty(v => v.CommentsEnabled, commentsEnabled);
                }
            }, ct);
        if (channel is null || changed == 0)
        {
            // Not one of the caller's videos. Someone else's video, a draft too, is a 403 not-your-video, the answer Inventory and
            // Media already give for it (ADR 0016), so a 404 here would hide nothing. An unknown id is a 404.
            return await db.Videos.AnyAsync(v => v.Id == videoId, ct)
                ? Problems.Forbidden("not-your-video", "This video belongs to another creator.")
                : Problems.NotFound("Video");
        }

        await CatalogSnapshots.EnqueueVideoAsync(db, outbox, videoId, time.GetUtcNowToMicrosecond(), ct);
        await db.SaveChangesAsync(ct);
        await transaction.CommitAsync(ct);

        // After the UPDATE has committed, not before (see ChannelEndpoints): the video page and its channel's pages show the
        // title, the category and the tags. Search and the list are not cached (ADR 0009).
        await cache.RemoveByTagAsync([$"video:{videoId}", $"channel:{channel.Slug}"], ct);
        return await VideoQueries.FindMineAsync(db, options.Value.MediaBaseUrl, creatorId, videoId, ct) is { } video
            ? Results.Ok(video)
            : Problems.NotFound("Video");
    }

    private static Dictionary<string, string[]> Validate(CreateVideoRequest request)
    {
        var errors = new Dictionary<string, string[]>();
        CheckTitle(request.Title, errors);
        CheckDescription(request.Description, errors);
        VideoCategories.Check(request.Category, errors);
        CheckTags(request.Tags, errors);
        return errors;
    }

    /// <summary>The rules of create for each field the edit names, and at least one field.</summary>
    private static Dictionary<string, string[]> Validate(UpdateVideoRequest request)
    {
        var errors = new Dictionary<string, string[]>();
        if (request is { Title: null, Description: null, Category: null, Tags: null, CommentsEnabled: null })
        {
            errors["request"] = ["title, description, category, tags or commentsEnabled is required."];
        }

        if (request.Title is not null)
        {
            CheckTitle(request.Title, errors);
        }

        CheckDescription(request.Description, errors);
        VideoCategories.Check(request.Category, errors);
        CheckTags(request.Tags, errors);
        return errors;
    }

    private static void CheckTitle(string? title, Dictionary<string, string[]> errors)
    {
        if (string.IsNullOrWhiteSpace(title) || title.Trim().Length > Video.TitleMaxLength)
        {
            errors["title"] = [$"title must be 1 to {Video.TitleMaxLength} characters."];
        }
    }

    private static void CheckDescription(string? description, Dictionary<string, string[]> errors)
    {
        if (description?.Length > Video.DescriptionMaxLength)
        {
            errors["description"] = [$"description must be at most {Video.DescriptionMaxLength} characters."];
        }
    }

    private static void CheckTags(IReadOnlyList<string>? tags, Dictionary<string, string[]> errors)
    {
        if (tags is not null
            && (tags.Count > Video.MaxTags || tags.Any(t => string.IsNullOrWhiteSpace(t) || t.Trim().Length > Video.TagMaxLength)))
        {
            errors["tags"] = [$"tags takes at most {Video.MaxTags} tags of 1 to {Video.TagMaxLength} characters."];
        }
    }

    private static List<string>? Trimmed(IReadOnlyList<string>? tags) => tags?.Select(t => t.Trim()).ToList();
}
