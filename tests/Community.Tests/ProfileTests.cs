using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Storage;
using Microsoft.Extensions.DependencyInjection;

using NewStore.Community.Profiles;

namespace NewStore.Community.Tests;

/// <summary>
/// A user's profile and the one rule for whose name shows: the channel's, then the profile's, then a default from the token or the
/// id. Every test makes its own users, so it sees only its own rows. No metric moves here, so the class is in no collection.
/// </summary>
public sealed class ProfileTests(CommunityAppFactory factory) : IClassFixture<CommunityAppFactory>
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public async Task A_new_users_profile_is_the_tokens_name_and_writes_no_row()
    {
        var viewer = ProfileApi.NamedViewer("buyer-1735");
        using var client = factory.CreateClient();

        var profile = await client.ProfileAsync(viewer);

        Assert.Equal(new ProfileDto(viewer.Id, "buyer-1735", null, null), profile);
        Assert.Null(await factory.ProfileRowAsync(viewer.Id));
    }

    [Fact]
    public async Task Without_the_claim_the_name_is_made_from_the_sub()
    {
        var viewer = Viewer.New();
        using var client = factory.CreateClient();

        var profile = await client.ProfileAsync(viewer);

        // The sub as Keycloak writes it, 8-4-4-4-12 hex digits: its first 8 characters are the first group.
        Assert.Equal($"user-{viewer.Id.ToString()[..8]}", profile.DisplayName);
    }

    [Fact]
    public async Task A_tokens_name_over_50_characters_is_cut()
    {
        var sixty = string.Concat(Enumerable.Repeat("0123456789", 6));
        // U+1F600 is two UTF-16 units, the 50th and the 51st here: the bound would split it, so it goes whole.
        var emojiAtTheBound = new string('a', 49) + "\U0001F600";
        using var client = factory.CreateClient();

        var profile = await client.ProfileAsync(ProfileApi.NamedViewer($"  {sixty}  "));
        var emojiProfile = await client.ProfileAsync(ProfileApi.NamedViewer(emojiAtTheBound));

        Assert.Equal(string.Concat(Enumerable.Repeat("0123456789", 5)), profile.DisplayName);
        Assert.Equal(new string('a', 49), emojiProfile.DisplayName);
    }

    /// <summary>
    /// Usernames a chosen name could not be, each with the default it must give (null: <c>user-</c> and the sub's first 8 characters).
    /// </summary>
    public static TheoryData<string, string?> TokenNamesAChosenNameCouldNotBe => new()
    {
        // U+202E inside: removed, as the PATCH would refuse it.
        { "buyer\u202E-7", "buyer-7" },
        // Removed before the trim, so the space after it is not left at the start.
        { "\u202E buyer-7", "buyer-7" },
        // Only direction controls (both ends of each range) and a control character: nothing is left.
        { "\u202A\u202E\u0007\u2066\u2069", null },
        // The 50th character is a space: the cut would end the name with it.
        { new string('a', 49) + " bcd", new string('a', 49) },
    };

    [Theory]
    [MemberData(nameof(TokenNamesAChosenNameCouldNotBe))]
    public async Task A_tokens_name_is_held_to_the_rules_of_a_chosen_name(string preferredUsername, string? expected)
    {
        var viewer = ProfileApi.NamedViewer(preferredUsername);
        using var client = factory.CreateClient();

        var profile = await client.ProfileAsync(viewer);

        Assert.Equal(expected ?? $"user-{viewer.Id.ToString()[..8]}", profile.DisplayName);
    }

    [Fact]
    public async Task A_chosen_name_wins_over_the_tokens()
    {
        var viewer = ProfileApi.NamedViewer("buyer-42");
        var channel = await factory.ChannelAsync(viewer.Id, name: "Ada's Kitchen");
        using var client = factory.CreateClient();

        var renamed = await client.RenameAsync(viewer, "  Ada Buyer  ");

        // The channel is listed beside the name, not in its place: the profile's name is what the user chose.
        var listed = new ProfileChannelDto(channel, await factory.SlugAsync(channel), "Ada's Kitchen");
        var expected = new ProfileDto(viewer.Id, "Ada Buyer", null, listed);
        Assert.Equal(expected, renamed);
        Assert.Equal(expected, await client.ProfileAsync(viewer));
        Assert.Equal("Ada Buyer", (await factory.ProfileRowAsync(viewer.Id))?.DisplayName);
    }

    [Fact]
    public async Task A_name_of_spaces_of_51_characters_or_with_a_direction_control_is_a_validation_problem()
    {
        var viewer = ProfileApi.NamedViewer("buyer-7");
        using var client = factory.CreateClient();

        // U+202E turns the text after it right to left, so "Ada\u202EreyuB" shows as "AdaBuyer". Both ends of each range are sent:
        // U+202A and U+202E for the embeddings and overrides, U+2066 and U+2069 for the isolates. A tab is a control character.
        string?[] refused =
        [
            "   ", new string('a', 51), "Ada\u202ABuyer", "Ada\u202EreyuB", "Ada\u2066Buyer", "Ada\u2069Buyer", "Ada\tBuyer", null,
        ];
        foreach (var name in refused)
        {
            using var response = await client.PatchProfileAsync(viewer, name);
            await ProfileApi.AssertNameProblemAsync(response);
        }

        Assert.Null(await factory.ProfileRowAsync(viewer.Id));
        // The bound itself: 50 characters, once trimmed, are a name.
        Assert.Equal(new string('a', 50), (await client.RenameAsync(viewer, $" {new string('a', 50)} ")).DisplayName);
    }

    [Fact]
    public async Task A_profile_needs_a_signed_in_user()
    {
        using var client = factory.CreateClient();

        using var get = await client.GetProfileAsync(null);
        using var patch = await client.PatchProfileAsync(null, "Ada Buyer");

        Assert.Equal((HttpStatusCode.Unauthorized, HttpStatusCode.Unauthorized), (get.StatusCode, patch.StatusCode));
    }

    [Fact]
    public async Task Ensure_writes_the_row_once_and_keeps_a_chosen_name()
    {
        var userId = Guid.NewGuid();
        using var client = factory.CreateClient();

        await factory.EnsureAsync(userId, "buyer-9");
        var first = await factory.ProfileRowAsync(userId);
        // The user renamed themselves in Keycloak since: the row keeps the name it was written with.
        await factory.EnsureAsync(userId, "buyer-9-renamed");
        var second = await factory.ProfileRowAsync(userId);
        await client.RenameAsync(ProfileApi.NamedViewer("buyer-9", userId), "Ada Buyer");
        await factory.EnsureAsync(userId, "buyer-9");

        Assert.Equal("buyer-9", first?.DisplayName);
        Assert.Equal((first?.DisplayName, first?.UpdatedAt), (second?.DisplayName, second?.UpdatedAt));
        Assert.Equal("Ada Buyer", (await factory.ProfileRowAsync(userId))?.DisplayName);
    }

    [Fact]
    public async Task Two_first_writes_at_once_leave_one_row()
    {
        var userId = Guid.NewGuid();

        // A new user's double click: two writes that show them, each calling EnsureAsync. The test holds an insert of the user's row
        // until both wait for it, then rolls it back, so both find no row and race to insert one.
        Task[] writes;
        await using (var held = await HeldRow.InsertAsync(factory, userId))
        {
            writes = [factory.EnsureAsync(userId, "buyer-11"), factory.EnsureAsync(userId, "buyer-11")];
            await held.WaitUntilWaitedForAsync(writes);
        }

        await Task.WhenAll(writes);
        var rows = await factory.QueryAsync(db => db.Profiles.AsNoTracking().Where(p => p.UserId == userId).ToListAsync(Ct));
        Assert.Equal("buyer-11", Assert.Single(rows).DisplayName);
    }

    [Fact]
    public async Task An_author_is_the_channel_first_then_the_profile_then_the_default()
    {
        var (creator, named, unknown) = (Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid());
        var channel = await factory.ChannelAsync(creator, name: "Orbital Kitchen", avatarPath: "channels/orbital.png");
        // The creator has a profile row too: their channel still wins.
        await factory.EnsureAsync(creator, "orbital-kitchen");
        await factory.EnsureAsync(named, "buyer-5");

        var authors = await factory.AuthorsAsync(creator, named, unknown);

        Assert.Equal(3, authors.Count);
        Assert.Equal(new Author(creator, "Orbital Kitchen", "channels/orbital.png", await factory.SlugAsync(channel)), authors[creator]);
        Assert.Equal(new Author(named, "buyer-5", null, null), authors[named]);
        Assert.Equal(new Author(unknown, $"user-{unknown.ToString()[..8]}", null, null), authors[unknown]);
    }

    [Fact]
    public async Task A_creator_without_a_profile_row_is_their_channel_and_a_repeated_id_resolves_once()
    {
        var creator = Guid.NewGuid();
        var channel = await factory.ChannelAsync(creator, name: "Orbital Kitchen", avatarPath: "channels/orbital.png");

        // A page that names one author twice. The creator has written nothing yet, so they have no profile row.
        var authors = await factory.AuthorsAsync(creator, creator);

        var expected = new Author(creator, "Orbital Kitchen", "channels/orbital.png", await factory.SlugAsync(channel));
        Assert.Equal(KeyValuePair.Create(creator, expected), Assert.Single(authors));
        Assert.Null(await factory.ProfileRowAsync(creator));
    }

    /// <summary>An insert of one user's <c>profiles</c> row in a transaction the test holds open, then rolls back.</summary>
    private sealed class HeldRow(AsyncServiceScope scope, CommunityDbContext db, IDbContextTransaction transaction) : IAsyncDisposable
    {
        public static async Task<HeldRow> InsertAsync(CommunityAppFactory factory, Guid userId)
        {
            var scope = factory.Services.CreateAsyncScope();
            var db = scope.ServiceProvider.GetRequiredService<CommunityDbContext>();
            var transaction = await db.Database.BeginTransactionAsync(Ct);
            await db.Database.ExecuteSqlAsync(
                $"INSERT INTO profiles (user_id, display_name, created_at, updated_at) VALUES ({userId}, 'held', now(), now())", Ct);
            return new HeldRow(scope, db, transaction);
        }

        /// <summary>
        /// Returns once every one of <paramref name="writes"/> waits in its insert, and fails if one ends first. PostgreSQL makes an
        /// insert whose key an uncommitted transaction has just inserted wait for that transaction, so
        /// <c>pg_blocking_pids(pid)</c> names a blocker for each. Each look clears this transaction's snapshot of the activity
        /// statistics first, as ReactionTests' RowLock does.
        /// </summary>
        public async Task WaitUntilWaitedForAsync(Task[] writes)
        {
            var deadline = DateTime.UtcNow.AddSeconds(30);
            while (true)
            {
                Assert.DoesNotContain(writes, write => write.IsCompleted);
                await db.Database.ExecuteSqlRawAsync("SELECT pg_stat_clear_snapshot()", Ct);
                var waiting = await db.Database.SqlQuery<int>(
                    $"""
                    SELECT count(*)::int AS "Value" FROM pg_stat_activity
                    WHERE datname = current_database() AND cardinality(pg_blocking_pids(pid)) > 0 AND query LIKE '%INSERT INTO profiles%'
                    """).SingleAsync(Ct);
                if (waiting == writes.Length)
                {
                    return;
                }

                Assert.True(DateTime.UtcNow < deadline, $"{waiting} of {writes.Length} writes waited for the row within 30 seconds.");
                await Task.Delay(TimeSpan.FromMilliseconds(10), Ct);
            }
        }

        public async ValueTask DisposeAsync()
        {
            await transaction.DisposeAsync();
            await scope.DisposeAsync();
        }
    }
}
