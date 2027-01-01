namespace NewStore.Community;

/// <summary>
/// The first key of every advisory lock Community takes: what the lock is for. Community uses the two-key form only,
/// <c>pg_advisory_xact_lock(class, key)</c>; the one-key form is another key space ("these two key spaces do not overlap",
/// https://www.postgresql.org/docs/18/functions-admin.html#FUNCTIONS-ADVISORY-LOCKS). One list, so a new purpose takes the next
/// number here and cannot meet another's lock.
/// </summary>
internal static class AdvisoryLocks
{
    /// <summary>One user's subscribes take turns; the second key is the user (<c>SubscriptionWriter</c>).</summary>
    public const int Subscriptions = 1;

    /// <summary>One view flush at a time across copies; the second key is always 0 (<c>ViewFlush</c>).</summary>
    public const int ViewFlush = 2;

    /// <summary>One stats pass at a time across copies; the second key is always 0 (<c>StatsPublisher</c>).</summary>
    public const int StatsPublisher = 3;
}
