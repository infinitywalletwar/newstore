namespace NewStore.Community.Stats;

/// <summary>
/// A channel's subscribers during one UTC day: each subscription adds one to <see cref="SubscribersGained"/>, each unsubscription
/// one to <see cref="SubscribersLost"/>, in the transaction that moves <see cref="ChannelStatsRow"/>. Two columns that only grow,
/// because the creator's analytics show both.
/// </summary>
public sealed class ChannelDailyStats
{
    public Guid ChannelId { get; init; }

    /// <summary>The UTC date.</summary>
    public DateOnly Day { get; init; }

    public long SubscribersGained { get; init; }

    public long SubscribersLost { get; init; }
}
