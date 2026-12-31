using System.Diagnostics;
using System.Security.Claims;
using System.Text.RegularExpressions;

using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Caching.Hybrid;
using Microsoft.Extensions.Options;

using NewStore.Catalog.Caching;
using NewStore.Catalog.Snapshots;
using NewStore.Catalog.Videos;
using NewStore.Messaging;
using NewStore.ServiceDefaults.Security;

using Npgsql;

namespace NewStore.Catalog.Channels;

public static partial class ChannelEndpoints
{
    // \z, not $: in .NET "$" also matches before a final newline.
    [GeneratedRegex(@"^[a-z0-9-]{3,40}\z")]
    private static partial Regex SlugPattern();

    public static IEndpointRouteBuilder MapChannelEndpoints(this IEndpointRouteBuilder app)
    {
        // The tab "On sale" is onSale=true: the same filter as GET /videos, parsed the same way.
        app.MapGet("/channels/{slug}", async (
            CatalogDbContext db, HybridCache cache, IOptions<CatalogOptions> options, string slug, string? onSale, string? page,
            string? pageSize, CancellationToken ct) =>
        {
            var mediaBaseUrl = options.Value.MediaBaseUrl;
            var errors = new Dictionary<string, string[]>();
            var (pageNumber, size) = Paging.Parse(page, pageSize, errors);
            var onlyOnSale = VideoFilter.ParseOnSale(onSale, errors);
            if (errors.Count > 0)
            {
                return Problems.Validation(errors);
            }

            // Copies left must lag only as Catalog's copy of the editions does (E-3, ADR 0011), not by the cache's 60 s. So the
            // whole channel is cached as before, without copies left, and the tab "On sale", whose very list changes with a sale, is
            // read each time, as search is (ADR 0009). Either way the cards get their editions after this, in one query. Community's
            // counts are in the cached page: ChannelStats drops it, VideoStats does not (ADR 0040).
            var channelPage = onlyOnSale
                ? await LoadAsync(db, mediaBaseUrl, slug, onSale: true, pageNumber, size, ct)
                : await CachedAsync(db, cache, mediaBaseUrl, slug, pageNumber, size, ct);
            if (channelPage is null)
            {
                return Results.Problem(statusCode: StatusCodes.Status404NotFound, title: "Channel not found.");
            }

            var cards = await VideoQueries.WithEditionsAsync(db, channelPage.Videos.Items, ct);
            return Results.Ok(channelPage with { Videos = channelPage.Videos with { Items = cards } });
        });

        // Any signed-in user may open a channel; the creator is the token's subject, never a field of the request.
        app.MapPost("/channels", CreateAsync).RequireAuthorization(Policies.SignedIn);

        // The caller's own channel, found by the token's subject. The studio asks first, so it knows whether to offer
        // the channel step. Read straight from the database: the creator must see their own edit at once.
        app.MapGet("/me/channel", async (ClaimsPrincipal user, CatalogDbContext db, CancellationToken ct) =>
            await FindMineAsync(db, user.UserId(), ct) is { } channel ? Results.Ok(channel) : Problems.NoChannel())
            .RequireAuthorization(Policies.SignedIn);
        app.MapPatch("/me/channel", UpdateAsync).RequireAuthorization(Policies.SignedIn);

        return app;
    }

    private static async Task<IResult> CreateAsync(
        CreateChannelRequest request, ClaimsPrincipal user, CatalogDbContext db, IOutbox outbox, TimeProvider time, CancellationToken ct)
    {
        if (Validate(request) is { Count: > 0 } errors)
        {
            return Problems.Validation(errors);
        }

        var channel = new Channel
        {
            Id = Guid.CreateVersion7(),
            CreatorId = user.UserId(),
            Name = request.Name.Trim(),
            Slug = request.Slug,
            Description = request.Description ?? "",
            CreatedAt = time.GetUtcNow(),
        };

        // The row and its snapshot commit together, or neither does (ADR 0042). The snapshot is read from the inserted row.
        await using var transaction = await db.Database.BeginTransactionAsync(ct);
        db.Channels.Add(channel);
        try
        {
            await db.SaveChangesAsync(ct);
        }
        catch (DbUpdateException e) when (e.InnerException is PostgresException { SqlState: PostgresErrorCodes.UniqueViolation } violation)
        {
            // The unique indexes decide, not a read before the insert: two concurrent requests cannot both pass.
            return violation.ConstraintName == CatalogDbContext.ChannelCreatorIndex
                ? Problems.Conflict("channel-exists", "You already have a channel.")
                : Problems.Conflict("slug-taken", "This slug is taken.");
        }

        await CatalogSnapshots.EnqueueChannelAsync(db, outbox, channel.Id, time.GetUtcNowToMicrosecond(), ct);
        await db.SaveChangesAsync(ct);
        await transaction.CommitAsync(ct);

        return Results.Created(
            $"/channels/{channel.Slug}", new ChannelResponse(channel.Id, channel.Name, channel.Slug, channel.Description));
    }

    private static async Task<IResult> UpdateAsync(
        UpdateChannelRequest request, ClaimsPrincipal user, CatalogDbContext db, IOutbox outbox, HybridCache cache, TimeProvider time,
        CancellationToken ct)
    {
        if (Validate(request) is { Count: > 0 } errors)
        {
            return Problems.Validation(errors);
        }

        // One UPDATE that sets only the fields the request names, so two edits at once keep each other's field; on the same
        // field the last one wins. The slug is not settable: it is the channel's public address and its cache key (ADR 0009).
        // The same statement adds 1 to the version, and the transaction commits it with the snapshot (ADR 0042).
        var creatorId = user.UserId();
        var name = request.Name?.Trim();
        await using var transaction = await db.Database.BeginTransactionAsync(ct);
        var changed = await db.Channels
            .Where(c => c.CreatorId == creatorId)
            .ExecuteUpdateAsync(set =>
            {
                set.SetProperty(c => c.Version, c => c.Version + 1);
                if (name is not null)
                {
                    set.SetProperty(c => c.Name, name);
                }

                if (request.Description is not null)
                {
                    set.SetProperty(c => c.Description, request.Description);
                }
            }, ct);
        if (changed == 0 || await FindMineAsync(db, creatorId, ct) is not { } channel)
        {
            return Problems.NoChannel();
        }

        await CatalogSnapshots.EnqueueChannelAsync(db, outbox, channel.Id, time.GetUtcNowToMicrosecond(), ct);
        await db.SaveChangesAsync(ct);
        await transaction.CommitAsync(ct);

        // After the UPDATE has committed, not before: a read between a drop and the commit would cache the old text again.
        // The channel's pages show its name and description, and each video page shows its channel's name (ADR 0009).
        var videoIds = await db.Videos.Where(v => v.ChannelId == channel.Id).Select(v => v.Id).ToListAsync(ct);
        await cache.RemoveByTagAsync([$"channel:{channel.Slug}", .. videoIds.Select(id => $"video:{id}")], ct);
        return Results.Ok(channel);
    }

    private static Task<MyChannel?> FindMineAsync(CatalogDbContext db, Guid creatorId, CancellationToken ct) =>
        db.Channels
            .Where(c => c.CreatorId == creatorId)
            .Select(c => new MyChannel(c.Id, c.Name, c.Slug, c.Description, c.CreatedAt))
            .FirstOrDefaultAsync(ct);

    private static Dictionary<string, string[]> Validate(CreateChannelRequest request)
    {
        var errors = new Dictionary<string, string[]>();
        CheckName(request.Name, errors);
        CheckDescription(request.Description, errors);
        if (request.Slug is null || !SlugPattern().IsMatch(request.Slug))
        {
            errors["slug"] = ["slug must be 3 to 40 characters: lower-case letters, digits and hyphens."];
        }

        return errors;
    }

    /// <summary>The rules of create for each field the edit names, and at least one field.</summary>
    private static Dictionary<string, string[]> Validate(UpdateChannelRequest request)
    {
        var errors = new Dictionary<string, string[]>();
        if (request.Name is null && request.Description is null)
        {
            errors["request"] = ["name or description is required."];
        }

        if (request.Name is not null)
        {
            CheckName(request.Name, errors);
        }

        CheckDescription(request.Description, errors);
        return errors;
    }

    private static void CheckName(string? name, Dictionary<string, string[]> errors)
    {
        if (string.IsNullOrWhiteSpace(name) || name.Trim().Length > Channel.NameMaxLength)
        {
            errors["name"] = [$"name must be 1 to {Channel.NameMaxLength} characters."];
        }
    }

    private static void CheckDescription(string? description, Dictionary<string, string[]> errors)
    {
        if (description?.Length > Channel.DescriptionMaxLength)
        {
            errors["description"] = [$"description must be at most {Channel.DescriptionMaxLength} characters."];
        }
    }

    /// <summary>The whole channel's page from the cache (ADR 0009), its cards without their editions.</summary>
    private static async Task<ChannelPage?> CachedAsync(
        CatalogDbContext db, HybridCache cache, string mediaBaseUrl, string slug, int page, int pageSize, CancellationToken ct)
    {
        var key = $"channel:{slug}:{page}:{pageSize}";
        var channelPage = await cache.GetOrCreateAsync(
            key, (db, mediaBaseUrl, slug, page, pageSize, caller: Activity.Current),
            static (state, token) =>
            {
                CacheTrace.Restore(state.caller);
                return new ValueTask<ChannelPage?>(
                    LoadAsync(state.db, state.mediaBaseUrl, state.slug, onSale: false, state.page, state.pageSize, token));
            },
            tags: [$"channel:{slug}"], cancellationToken: ct);
        if (channelPage is null)
        {
            // GetOrCreateAsync caches the null as well; a missing channel must be found once it exists.
            await cache.RemoveAsync(key, ct);
        }

        return channelPage;
    }

    private static async Task<ChannelPage?> LoadAsync(
        CatalogDbContext db, string mediaBaseUrl, string slug, bool onSale, int page, int pageSize, CancellationToken ct)
    {
        var channel = await (from c in db.Channels
                             where c.Slug == slug
                             join s in db.ChannelStats on c.Id equals s.ChannelId into stats
                             from s in stats.DefaultIfEmpty()
                             select new { c.Id, c.Name, c.Slug, c.Description, Subscribers = s == null ? 0 : s.Subscribers })
            .FirstOrDefaultAsync(ct);
        if (channel is null)
        {
            return null;
        }

        var videos = await VideoQueries.OfChannelAsync(db, mediaBaseUrl, channel.Id, onSale, page, pageSize, ct);
        return new ChannelPage(channel.Id, channel.Name, channel.Slug, channel.Description, channel.Subscribers, videos);
    }
}
