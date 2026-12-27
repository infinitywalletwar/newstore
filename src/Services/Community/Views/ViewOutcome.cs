namespace NewStore.Community.Views;

/// <summary>What one view call did. The values of the metric's <c>outcome</c> tag follow it.</summary>
public enum ViewOutcome
{
    /// <summary>The viewer had no memory of the video: Redis now remembers them for 30 minutes, and the video's pending count grew by one.</summary>
    Counted,

    /// <summary>The viewer was counted for the video within the last 30 minutes: nothing changed.</summary>
    Repeated,

    /// <summary>Nothing was counted: the call named no viewer or no video id, or Redis did not answer.</summary>
    Dropped,
}
