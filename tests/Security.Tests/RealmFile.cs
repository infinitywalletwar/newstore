using System.Text.Json;

namespace NewStore.Security.Tests;

/// <summary>The realm file Compose and the Keycloak container both import. Tests read client secrets from it.</summary>
internal static class RealmFile
{
    public static string Path { get; } = System.IO.Path.Combine(AppContext.BaseDirectory, "newstore-realm.json");

    /// <summary>A sample user's password, from <c>users[].credentials</c>.</summary>
    public static string UserPassword(string username)
    {
        using var realm = JsonDocument.Parse(File.ReadAllText(Path));
        return realm.RootElement.GetProperty("users").EnumerateArray()
            .Single(u => u.GetProperty("username").GetString() == username)
            .GetProperty("credentials")[0].GetProperty("value").GetString()!;
    }

    /// <summary>
    /// The variables a Keycloak container needs to import the realm: each client's secret is a placeholder such as
    /// <c>${ORDERS_CLIENT_SECRET}</c>, and the container sets it to the client id, as compose.yaml does.
    /// </summary>
    public static IReadOnlyDictionary<string, string> ClientSecretVariables()
    {
        using var realm = JsonDocument.Parse(File.ReadAllText(Path));
        return realm.RootElement.GetProperty("clients").EnumerateArray().ToDictionary(
            client => client.GetProperty("secret").GetString()!.TrimStart('$').Trim('{', '}'),
            client => client.GetProperty("clientId").GetString()!);
    }

    /// <summary>The secret a client has in a container started with <see cref="ClientSecretVariables"/>.</summary>
    public static string Secret(string clientId) => ClientSecretVariables().Values.Single(id => id == clientId);
}
