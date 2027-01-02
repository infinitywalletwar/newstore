using System.Security.Claims;

using Microsoft.EntityFrameworkCore;

using NewStore.ServiceDefaults.Security;

namespace NewStore.Community.Profiles;

/// <summary>
/// Every write to <c>profiles</c>. Each is one statement on the primary key, so two requests of one user at once leave one row:
/// under Read Committed, PostgreSQL's default, an insert whose key another transaction has just inserted waits for that
/// transaction, then applies its <c>ON CONFLICT</c> clause to the row it committed.
/// </summary>
public sealed class ProfileWriter(CommunityDbContext db)
{
    /// <summary>
    /// Writes the caller's row with <see cref="Profile.DefaultName(ClaimsPrincipal)"/> when there is none, and never changes a row:
    /// a name the user chose stays. A write that shows its author calls this first in its own transaction, before any other row it
    /// writes: the author's row then commits with the write, and a row this inserts, which the transaction holds until it ends, is
    /// always the first lock, ahead of the order the other tables keep.
    /// </summary>
    public Task EnsureAsync(ClaimsPrincipal user, DateTimeOffset now, CancellationToken ct) =>
        db.Database.ExecuteSqlAsync(
            $"""
            INSERT INTO profiles (user_id, display_name, created_at, updated_at)
            VALUES ({user.UserId()}, {Profile.DefaultName(user)}, {now}, {now})
            ON CONFLICT (user_id) DO NOTHING
            """,
            ct);

    /// <summary>
    /// Sets the name the user chose, <paramref name="name"/> already trimmed and checked (<see cref="Profile.ChosenName"/>), and
    /// writes the row first when there is none.
    /// </summary>
    public Task RenameAsync(Guid userId, string name, DateTimeOffset now, CancellationToken ct) =>
        db.Database.ExecuteSqlAsync(
            $"""
            INSERT INTO profiles (user_id, display_name, created_at, updated_at)
            VALUES ({userId}, {name}, {now}, {now})
            ON CONFLICT (user_id) DO UPDATE SET display_name = excluded.display_name, updated_at = excluded.updated_at
            """,
            ct);
}
