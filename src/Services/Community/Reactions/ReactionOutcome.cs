namespace NewStore.Community.Reactions;

/// <summary>What a reaction write did. The values of the metric's <c>outcome</c> tag follow it.</summary>
public enum ReactionOutcome
{
    /// <summary>Community holds no public video with that id: nothing was read beyond that, nothing written.</summary>
    NotPublic,

    /// <summary>The user's row changed, and the counters moved by the difference in the same transaction.</summary>
    Changed,

    /// <summary>The row already said so (the same value again, or taking back nothing): no counter moved.</summary>
    Unchanged,
}
