namespace NewStore.Community.Subscriptions;

/// <summary>What a subscribe did. Each refusal has its own problem; the other two answer 204.</summary>
public enum SubscribeOutcome
{
    /// <summary>Community holds no channel with that id: nothing written.</summary>
    UnknownChannel,

    /// <summary>The user owns the channel: nothing written.</summary>
    OwnChannel,

    /// <summary>The user already follows <see cref="SubscriptionWriter.Limit"/> channels, and not this one: nothing written.</summary>
    LimitReached,

    /// <summary>The row was written, and the counters moved by one in the same transaction.</summary>
    Subscribed,

    /// <summary>The user already followed the channel: no counter moved.</summary>
    Unchanged,
}
