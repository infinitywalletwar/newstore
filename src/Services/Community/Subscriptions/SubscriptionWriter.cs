using System.Buffers.Binary;

using Microsoft.EntityFrameworkCore;

namespace NewStore.Community.Subscriptions;

/// <summary>
/// Follows or unfollows a channel for one user, and moves the channel's counters by the difference that write made, in the same
/// transaction: never a <c>count(*)</c>. The same rule as <c>ReactionWriter</c>, under Read Committed: a statement that finds its
/// row held by another transaction waits for it, then applies itself to the version that transaction committed.
/// <para>
/// Locks are taken in one order, which every writer of these tables keeps: the user's advisory lock (a subscribe only), the
/// user's <c>subscriptions</c> row, then <c>channel_stats</c>, then <c>channel_daily_stats</c>.
/// </para>
/// </summary>
public sealed class SubscriptionWriter(CommunityDbContext db, TimeProvider time)
{
    /// <summary>The most channels one user follows (the plan's decision 7).</summary>
    public const int Limit = 1_000;

    /// <summary>
    /// The first key of a user's advisory lock: what the lock is for. Locks on two keys are a key space apart from locks on one,
    /// the form Catalog's and Inventory's snapshot passes take, so a pass added here the same way cannot meet a user's lock.
    /// </summary>
    private const int SubscriptionsLockSpace = 1;

    public async Task<SubscribeOutcome> SubscribeAsync(Guid userId, Guid channelId, CancellationToken cancellationToken)
    {
        // A read, not a foreign key: a channel whose snapshot has not arrived is a 404, never a constraint error.
        var owner = await db.Channels
            .Where(c => c.ChannelId == channelId)
            .Select(c => (Guid?)c.OwnerId)
            .SingleOrDefaultAsync(cancellationToken);
        if (owner is null)
        {
            return SubscribeOutcome.UnknownChannel;
        }

        if (owner == userId)
        {
            return SubscribeOutcome.OwnChannel;
        }

        var now = time.GetUtcNow();
        await using var transaction = await db.Database.BeginTransactionAsync(cancellationToken);

        // One user's subscribes take turns. Each statement sees only rows committed before it started, so two requests at 999
        // would both count 999 and both insert. The lock is held until this transaction ends; the user's next request waits for
        // it, and its count, a statement that starts after this commit, sees this row.
        await db.Database.ExecuteSqlAsync(
            $"SELECT pg_advisory_xact_lock({SubscriptionsLockSpace}, {UserKey(userId)})", cancellationToken);

        if (await db.Subscriptions.CountAsync(s => s.UserId == userId, cancellationToken) >= Limit
            && !await db.Subscriptions.AnyAsync(s => s.UserId == userId && s.ChannelId == channelId, cancellationToken))
        {
            return SubscribeOutcome.LimitReached;
        }

        // One row when this statement inserted it; none when the user already followed the channel. ToListAsync with nothing
        // before it: EF Core cannot compose over an INSERT.
        var inserted = await db.Database.SqlQuery<int>(
            $"""
            INSERT INTO subscriptions (user_id, channel_id, created_at) VALUES ({userId}, {channelId}, {now})
            ON CONFLICT (user_id, channel_id) DO NOTHING
            RETURNING 1 AS "Value"
            """).ToListAsync(cancellationToken);
        if (inserted.Count == 0)
        {
            // Nothing written, so nothing to commit: disposing the transaction rolls it back.
            return SubscribeOutcome.Unchanged;
        }

        await AddToCountersAsync(channelId, 1, now, cancellationToken);
        await transaction.CommitAsync(cancellationToken);
        return SubscribeOutcome.Subscribed;
    }

    /// <summary>True when the user followed the channel and no longer does; false when there was nothing to take back.</summary>
    public async Task<bool> UnsubscribeAsync(Guid userId, Guid channelId, CancellationToken cancellationToken)
    {
        var now = time.GetUtcNow();
        await using var transaction = await db.Database.BeginTransactionAsync(cancellationToken);

        // One row when this statement deleted it; none when there was no row, or another request deleted it first.
        var deleted = await db.Database.SqlQuery<int>(
            $"""
            DELETE FROM subscriptions WHERE user_id = {userId} AND channel_id = {channelId}
            RETURNING 1 AS "Value"
            """).ToListAsync(cancellationToken);
        if (deleted.Count == 0)
        {
            return false;
        }

        await AddToCountersAsync(channelId, -1, now, cancellationToken);
        await transaction.CommitAsync(cancellationToken);
        return true;
    }

    /// <summary>
    /// The second key of a user's advisory lock: the id's four 32-bit parts XORed, so every byte counts. Two users who share a key
    /// only take turns; neither counts the other's rows.
    /// </summary>
    private static int UserKey(Guid userId)
    {
        Span<byte> bytes = stackalloc byte[16];
        userId.TryWriteBytes(bytes);
        return BinaryPrimitives.ReadInt32LittleEndian(bytes) ^ BinaryPrimitives.ReadInt32LittleEndian(bytes[4..])
            ^ BinaryPrimitives.ReadInt32LittleEndian(bytes[8..]) ^ BinaryPrimitives.ReadInt32LittleEndian(bytes[12..]);
    }

    /// <summary>
    /// Adds the change to the channel's total and to today's row (UTC), in that order, and marks the total for publishing. Each is
    /// an upsert, so the first change of a channel or of a day creates its row.
    /// </summary>
    private async Task AddToCountersAsync(Guid channelId, int change, DateTimeOffset now, CancellationToken ct)
    {
        await db.Database.ExecuteSqlAsync(
            $"""
            INSERT INTO channel_stats (channel_id, subscribers, changed_at)
            VALUES ({channelId}, {change}, {now})
            ON CONFLICT (channel_id) DO UPDATE SET
                subscribers = channel_stats.subscribers + excluded.subscribers,
                changed_at = excluded.changed_at
            """,
            ct);

        var today = DateOnly.FromDateTime(now.UtcDateTime);
        var (gained, lost) = change > 0 ? (1, 0) : (0, 1);
        await db.Database.ExecuteSqlAsync(
            $"""
            INSERT INTO channel_daily_stats (channel_id, day, subscribers_gained, subscribers_lost)
            VALUES ({channelId}, {today}, {gained}, {lost})
            ON CONFLICT (channel_id, day) DO UPDATE SET
                subscribers_gained = channel_daily_stats.subscribers_gained + excluded.subscribers_gained,
                subscribers_lost = channel_daily_stats.subscribers_lost + excluded.subscribers_lost
            """,
            ct);
    }
}
