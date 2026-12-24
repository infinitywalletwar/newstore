using System.Globalization;

namespace NewStore.Catalog;

/// <summary>One page of a larger result: <paramref name="Total"/> counts all matches, not just this page.</summary>
public sealed record PagedResult<T>(IReadOnlyList<T> Items, int Page, int PageSize, int Total);

/// <summary>The paging query string shared by the list endpoints: <c>page</c> from 1 and <c>pageSize</c> 1..100.</summary>
public static class Paging
{
    public const int DefaultPageSize = 20;

    public const int MaxPageSize = 100;

    /// <summary>
    /// Reads <c>page</c> and <c>pageSize</c> from text and adds an error to <paramref name="errors"/> for each bad one, so a
    /// value that is not a whole number gets the same validation problem as one out of range. Absent, they are 1 and
    /// <see cref="DefaultPageSize"/>. A present value is read as the framework read an <c>int</c> before: with
    /// <see cref="NumberStyles.Integer"/> (spaces around, a leading sign) in the invariant culture, so "+2", " 2" and "02" are 2.
    /// </summary>
    public static (int Page, int PageSize) Parse(string? page, string? pageSize, Dictionary<string, string[]> errors)
    {
        ArgumentNullException.ThrowIfNull(errors);
        var pageNumber = Read(page, 1);
        if (pageNumber is not >= 1)
        {
            errors["page"] = ["page must be a whole number, 1 or more."];
        }

        var size = Read(pageSize, DefaultPageSize);
        if (size is not (>= 1 and <= MaxPageSize))
        {
            errors["pageSize"] = [$"pageSize must be a whole number between 1 and {MaxPageSize}."];
        }

        return (pageNumber ?? 1, size ?? DefaultPageSize);
    }

    private static int? Read(string? text, int absent) =>
        text is null ? absent
        : int.TryParse(text, NumberStyles.Integer, CultureInfo.InvariantCulture, out var value) ? value
        : null;
}
