namespace NewStore.Catalog;

public sealed class CatalogOptions
{
    public const string SectionName = "Catalog";

    /// <summary>
    /// Where a browser reaches the public media files (the bucket's URL). A video's playback and thumbnail URLs are
    /// this value, a slash and the stored path.
    /// </summary>
    public string MediaBaseUrl { get; set; } = "";

    /// <summary>How often the snapshot pass looks for videos and channels whose snapshot is behind (ADR 0042).</summary>
    public TimeSpan SnapshotPassInterval { get; set; } = TimeSpan.FromSeconds(10);
}
