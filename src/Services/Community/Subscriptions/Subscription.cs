namespace NewStore.Community.Subscriptions;

/// <summary>
/// One user follows one channel: at most one row per pair, its key. Written only by <see cref="SubscriptionWriter"/>, in the
/// transaction that moves the channel's subscriber counter by the same change. No foreign key to <c>channels</c>: the writer reads
/// the channel before it writes, so no constraint can trip the snapshot consumer.
/// </summary>
public sealed class Subscription
{
    public Guid UserId { get; init; }

    public Guid ChannelId { get; init; }

    public DateTimeOffset CreatedAt { get; init; }
}
