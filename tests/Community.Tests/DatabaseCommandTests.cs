using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;

using NewStore.ServiceDefaults;
using NewStore.ServiceDefaults.Data;

using Npgsql;

namespace NewStore.Community.Tests;

public class DatabaseCommandTests(PostgresServer postgres)
{
    [Fact]
    public async Task Migrate_creates_the_outbox_and_the_inbox()
    {
        var ct = TestContext.Current.CancellationToken;
        // WebApplicationFactory can't pass command-line arguments, so build the app the way Program.cs does, on a fresh database.
        // The host is built but never started, as in the community-migrate job.
        var connectionString = await postgres.CreateDatabaseAsync("commands", ct);
        var builder = WebApplication.CreateBuilder(new WebApplicationOptions { EnvironmentName = "Testing" });
        builder.Configuration["ConnectionStrings:Community"] = connectionString;
        builder.AddServiceDefaults();
        builder.AddPostgresDatabase<CommunityDbContext>("Community");
        await using var app = builder.Build();

        var exitCode = await app.RunDatabaseCommandsAsync<CommunityDbContext>(["migrate"]);

        Assert.Equal(0, exitCode);
        await using var connection = new NpgsqlConnection(connectionString);
        await connection.OpenAsync(ct);
        await using var query = new NpgsqlCommand(
            """
            SELECT table_name FROM information_schema.tables
            WHERE table_schema = 'public' AND table_name IN ('outbox_messages', 'inbox_messages')
            ORDER BY table_name
            """, connection);
        var tables = new List<string>();
        await using (var reader = await query.ExecuteReaderAsync(ct))
        {
            while (await reader.ReadAsync(ct))
            {
                tables.Add(reader.GetString(0));
            }
        }

        Assert.Equal(["inbox_messages", "outbox_messages"], tables);
    }
}
