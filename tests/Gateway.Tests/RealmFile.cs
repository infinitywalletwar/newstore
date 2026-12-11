using System.Text.Json;

namespace NewStore.Gateway.Tests;

/// <summary>The realm file Compose, the cluster and the Keycloak containers of the tests all import. A sample user's password is read from it.</summary>
internal static class RealmFile
{
    public static string Path { get; } = System.IO.Path.Combine(AppContext.BaseDirectory, "newstore-realm.json");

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
    public static string ClientSecret(string clientId) => ClientSecretVariables().Values.Single(id => id == clientId);

    public static string UserPassword(string username)
    {
        using var realm = JsonDocument.Parse(File.ReadAllText(Path));
        return realm.RootElement.GetProperty("users").EnumerateArray()
            .Single(u => u.GetProperty("username").GetString() == username)
            .GetProperty("credentials")[0].GetProperty("value").GetString()!;
    }
}
