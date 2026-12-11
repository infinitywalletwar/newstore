using System.Text.Json;
using System.Text.RegularExpressions;

namespace NewStore.Security.Tests;

/// <summary>The realm file is shared by Compose and the cluster, so it holds no client secret of its own.</summary>
public class RealmFileTests
{
    [Fact]
    public void Every_client_secret_is_a_placeholder_for_an_environment_variable()
    {
        using var realm = JsonDocument.Parse(File.ReadAllText(RealmFile.Path));
        var clients = realm.RootElement.GetProperty("clients").EnumerateArray().ToList();

        Assert.NotEmpty(clients);
        foreach (var client in clients)
        {
            var secret = client.GetProperty("secret").GetString()!;
            Assert.Matches(@"^\$\{[A-Z]+_CLIENT_SECRET\}$", secret);
        }
    }
}
