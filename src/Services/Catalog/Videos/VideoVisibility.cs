namespace NewStore.Catalog.Videos;

/// <summary>
/// Who may see a published video. Stored as the name, like <see cref="VideoStatus"/>. Nothing sets it yet: every video is
/// <see cref="Public"/> until the creator's setting arrives (Phase 8c); the snapshot already carries it (ADR 0042).
/// </summary>
public enum VideoVisibility
{
    /// <summary>Everyone, everywhere.</summary>
    Public,

    /// <summary>Anyone with its address; in no list, search, feed or notification.</summary>
    Unlisted,

    /// <summary>Only its creator.</summary>
    Private,
}
