namespace NewStore.Catalog.Videos;

/// <summary>
/// The fixed list of categories (docs/requirements.md, V-6). A video has exactly one. The API takes and answers these display names, the web
/// app's chips included, so "Film and animation" is a value, not a label for a slug. The database refuses any other value.
/// </summary>
public static class VideoCategories
{
    /// <summary>A video whose creator chose none, and every video that existed before categories.</summary>
    public const string Other = "Other";

    /// <summary>In the order the web app shows them.</summary>
    public static IReadOnlyList<string> All { get; } =
        ["Music", "Film and animation", "Gaming", "Education", "Technology", "Sports", "Travel", "Food", "Comedy", Other];

    /// <summary>
    /// Adds the error for a category outside the list, compared exactly ("film and animation" is not one of them). Null is no
    /// category and passes. The body of a write and the query of a list both check here.
    /// </summary>
    public static void Check(string? category, Dictionary<string, string[]> errors)
    {
        ArgumentNullException.ThrowIfNull(errors);
        if (category is not null && !All.Contains(category))
        {
            errors["category"] = [$"category must be one of: {string.Join(", ", All)}."];
        }
    }
}
