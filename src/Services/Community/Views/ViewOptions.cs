namespace NewStore.Community.Views;

/// <summary><c>Community:Views</c>.</summary>
public sealed class ViewOptions
{
    public const string SectionName = "Community:Views";

    /// <summary>
    /// How often the flush moves the pending counts into PostgreSQL. It is also what a Redis restart may lose: the counts of at
    /// most one interval (ADR 0041).
    /// </summary>
    public TimeSpan FlushInterval { get; set; } = TimeSpan.FromSeconds(5);
}
