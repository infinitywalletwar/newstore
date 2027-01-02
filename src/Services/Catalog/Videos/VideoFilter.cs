using System.Globalization;

namespace NewStore.Catalog.Videos;

/// <summary>How <c>GET /videos</c> orders its answer.</summary>
public enum VideoSort
{
    /// <summary>No <c>sort</c>: the order from before sorts existed, best text rank first with <c>q</c>, newest first without.</summary>
    Default,

    /// <summary><c>new</c>: newest published first.</summary>
    New,

    /// <summary><c>scarce</c>: only videos with an edition on sale, the fewest copies left first, then newest.</summary>
    Scarce,

    /// <summary>
    /// <c>popular</c>: only videos with Community's stats, the most views of the last seven days first, then the higher id. Both
    /// come from <c>video_stats</c>, so its one index serves the order (ADR 0040).
    /// </summary>
    Popular,

    /// <summary>
    /// <c>rating</c>: only videos with at least one review, the highest average first, then the most reviews, then the higher
    /// id. All three come from <c>video_stats</c>, so one index on the average's expression serves the order (RatingSortTests).
    /// </summary>
    Rating,
}

/// <summary>
/// The query string of <c>GET /videos</c> past paging, checked. Each value arrives as text and is parsed here, so a bad one is a
/// 400 with the project's validation problem naming the parameter: a typed parameter that fails to bind never reaches the handler.
/// </summary>
public sealed record VideoFilter
{
    public const int MaxIds = 50;

    public const int MaxCopiesLeftUnder = 10_000;

    /// <summary>Inventory's two formats (<c>EditionFormat</c> in src/Services/Inventory/Editions/Edition.cs).</summary>
    public static IReadOnlyList<string> Formats { get; } = ["Digital", "Dvd"];

    public string? Search { get; init; }

    public string? Category { get; init; }

    public bool OnSale { get; init; }

    public string? Format { get; init; }

    /// <summary>Only videos with an edition on sale that has fewer copies left than this.</summary>
    public int? CopiesLeftUnder { get; init; }

    public VideoSort Sort { get; init; }

    /// <summary>Null without <c>ids</c>; empty for <c>ids=</c>, which asks for no video rather than for every one.</summary>
    public IReadOnlyList<Guid>? Ids { get; init; }

    /// <summary>Adds a message to <paramref name="errors"/> for each value it refuses.</summary>
    public static VideoFilter Parse(
        string? q, string? category, string? onSale, string? format, string? copiesLeftUnder, string? sort, string? ids,
        Dictionary<string, string[]> errors)
    {
        ArgumentNullException.ThrowIfNull(errors);

        VideoCategories.Check(category, errors);
        if (format is not null && !Formats.Contains(format))
        {
            errors["format"] = [$"format must be {string.Join(" or ", Formats)}."];
        }

        int? under = null;
        if (copiesLeftUnder is not null)
        {
            if (int.TryParse(copiesLeftUnder, NumberStyles.None, CultureInfo.InvariantCulture, out var value) && value is >= 1 and <= MaxCopiesLeftUnder)
            {
                under = value;
            }
            else
            {
                errors["copiesLeftUnder"] = [$"copiesLeftUnder must be a whole number from 1 to {MaxCopiesLeftUnder}."];
            }
        }

        VideoSort? order = sort switch
        {
            null => VideoSort.Default,
            "new" => VideoSort.New,
            "scarce" => VideoSort.Scarce,
            "popular" => VideoSort.Popular,
            "rating" => VideoSort.Rating,
            _ => null,
        };
        if (order is null)
        {
            errors["sort"] = ["sort must be new, scarce, popular or rating."];
        }

        return new VideoFilter
        {
            Search = string.IsNullOrWhiteSpace(q) ? null : q,
            Category = category,
            OnSale = ParseOnSale(onSale, errors),
            Format = format,
            CopiesLeftUnder = under,
            Sort = order ?? VideoSort.Default,
            Ids = ParseIds(ids, errors),
        };
    }

    /// <summary><c>onSale=true</c> filters; <c>false</c> or no value does not. Shared with <c>GET /channels/{slug}</c>.</summary>
    public static bool ParseOnSale(string? onSale, Dictionary<string, string[]> errors)
    {
        ArgumentNullException.ThrowIfNull(errors);
        if (onSale is null)
        {
            return false;
        }

        if (bool.TryParse(onSale, out var value))
        {
            return value;
        }

        errors["onSale"] = ["onSale must be true or false."];
        return false;
    }

    private static List<Guid>? ParseIds(string? ids, Dictionary<string, string[]> errors)
    {
        if (ids is null)
        {
            return null;
        }

        var parts = ids.Length == 0 ? [] : ids.Split(',');
        if (parts.Length > MaxIds)
        {
            errors["ids"] = [$"ids takes at most {MaxIds} ids."];
            return null;
        }

        var parsed = new List<Guid>(parts.Length);
        foreach (var part in parts)
        {
            if (!Guid.TryParse(part, out var id))
            {
                errors["ids"] = ["ids must be video ids separated by commas."];
                return null;
            }

            parsed.Add(id);
        }

        return parsed;
    }
}
