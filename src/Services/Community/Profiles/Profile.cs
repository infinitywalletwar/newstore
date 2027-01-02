using System.Security.Claims;

using NewStore.ServiceDefaults.Security;

namespace NewStore.Community.Profiles;

/// <summary>
/// One user's name in Community, at most one row per user, its key. Keycloak owns the account; this row holds only what Community
/// shows. A user has no row until the first write that shows them (<see cref="ProfileWriter.EnsureAsync"/>) or until they choose
/// a name; without one, every read uses <see cref="DefaultName(ClaimsPrincipal)"/> or <see cref="DefaultName(Guid)"/>.
/// </summary>
public sealed class Profile
{
    /// <summary>The most UTF-16 units of a name (<see cref="string.Length"/>), which a browser's <c>maxLength</c> also counts.</summary>
    public const int MaxNameLength = 50;

    /// <summary>The token's <c>sub</c>.</summary>
    public Guid UserId { get; init; }

    /// <summary>Stored trimmed; 1 to <see cref="MaxNameLength"/> characters.</summary>
    public required string DisplayName { get; init; }

    /// <summary>Null in Phase 8b: a profile's own image needs Media's upload, which comes later.</summary>
    public string? AvatarPath { get; init; }

    public DateTimeOffset CreatedAt { get; init; }

    public DateTimeOffset UpdatedAt { get; init; }

    /// <summary>
    /// The name of a user with no row, from their token: <c>preferred_username</c> held to the rules of a chosen name, so without
    /// control characters or direction controls, trimmed and cut to <see cref="MaxNameLength"/>. Without the claim, or with nothing
    /// left of it, the same default as <see cref="DefaultName(Guid)"/>.
    /// </summary>
    public static string DefaultName(ClaimsPrincipal user)
    {
        // JwtBearer runs with MapInboundClaims = false (AddNewStoreAuth), so the claim keeps its JWT name. Nobody typed it into a
        // form here, so it is cleaned rather than refused. The characters go before the trim, so a space beside one cannot be left
        // at either end.
        var claimed = user.FindFirstValue("preferred_username") is { } value
            ? new string(value.Where(c => !IsForbidden(c)).ToArray()).Trim()
            : null;
        if (string.IsNullOrEmpty(claimed))
        {
            return DefaultName(user.UserId());
        }

        if (claimed.Length <= MaxNameLength)
        {
            return claimed;
        }

        // A pair of UTF-16 units that the bound would split (an emoji, say) is left out whole: half a pair is not a character. The
        // cut can end on a space, so the end is trimmed again; the start already was.
        return claimed[..(char.IsHighSurrogate(claimed[MaxNameLength - 1]) ? MaxNameLength - 1 : MaxNameLength)].TrimEnd();
    }

    /// <summary>The name of a user known only by their id: <c>user-</c> and the id's first 8 hex digits.</summary>
    public static string DefaultName(Guid userId) => $"user-{userId.ToString()[..8]}";

    /// <summary>
    /// <paramref name="text"/> trimmed, when that is a name a user may choose: 1 to <see cref="MaxNameLength"/> characters, none of
    /// them a control character or a direction control. Null otherwise.
    /// </summary>
    public static string? ChosenName(string? text)
    {
        var name = text?.Trim();
        return name is { Length: >= 1 and <= MaxNameLength } && !name.Any(IsForbidden) ? name : null;
    }

    /// <summary>
    /// A control character (C0, DEL and C1, <see cref="char.IsControl(char)"/>), or a direction control: the embeddings and
    /// overrides U+202A to U+202E and the isolates U+2066 to U+2069, which reorder the text around them as it is shown, so a name
    /// could show as another.
    /// </summary>
    private static bool IsForbidden(char c) => char.IsControl(c) || c is (>= '\u202A' and <= '\u202E') or (>= '\u2066' and <= '\u2069');
}
