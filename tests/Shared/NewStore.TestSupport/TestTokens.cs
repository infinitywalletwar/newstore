using System.Security.Cryptography;

using Microsoft.IdentityModel.JsonWebTokens;
using Microsoft.IdentityModel.Tokens;

namespace NewStore.TestSupport;

/// <summary>
/// Tokens signed with a key that exists only in this test run, shaped like Keycloak's: <c>sub</c>, <c>azp</c> (the client that
/// asked for the token), <c>aud</c> and, when a test asks for it, <c>preferred_username</c>. A service under test trusts
/// <see cref="SigningKey"/> through <c>UseTestSigningKey</c>.
/// </summary>
public static class TestTokens
{
    public const string Issuer = "http://keycloak.test/realms/newstore";

    private static readonly RsaSecurityKey Key = new(RSA.Create(2048)) { KeyId = "test-key" };

    /// <summary>One RSA key per test run.</summary>
    public static SecurityKey SigningKey => Key;

    /// <summary>
    /// A token for a signed-in user. A negative <paramref name="lifetime"/> gives a token that expired that long ago. A
    /// <paramref name="preferredUsername"/> adds Keycloak's <c>preferred_username</c> claim; without it the token has none.
    /// </summary>
    public static string User(
        Guid userId, string audience, string clientId = "gateway", TimeSpan? lifetime = null, string? preferredUsername = null) =>
        Create(userId, clientId, [audience], lifetime ?? TimeSpan.FromMinutes(5), preferredUsername);

    /// <summary>A client-credentials token: the subject is the client's service account, which has no user.</summary>
    public static string Client(string clientId, params string[] audiences) =>
        Create(Guid.CreateVersion7(), clientId, audiences, TimeSpan.FromMinutes(5), preferredUsername: null);

    private static string Create(Guid subject, string clientId, string[] audiences, TimeSpan lifetime, string? preferredUsername)
    {
        var now = DateTime.UtcNow;
        var expires = now + lifetime;
        var claims = new Dictionary<string, object>
        {
            ["sub"] = subject.ToString(),
            ["azp"] = clientId,
            ["aud"] = audiences,
        };
        if (preferredUsername is not null)
        {
            claims["preferred_username"] = preferredUsername;
        }

        var descriptor = new SecurityTokenDescriptor
        {
            Issuer = Issuer,
            NotBefore = lifetime < TimeSpan.Zero ? expires - TimeSpan.FromMinutes(5) : now,
            Expires = expires,
            Claims = claims,
            SigningCredentials = new SigningCredentials(Key, SecurityAlgorithms.RsaSha256),
        };
        return new JsonWebTokenHandler().CreateToken(descriptor);
    }
}
