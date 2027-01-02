using System.Data.Common;
using System.Text;
using System.Text.Json;

using Microsoft.EntityFrameworkCore.Diagnostics;

using Npgsql;

namespace NewStore.Catalog.Tests;

/// <summary>
/// What the tests that assert a plan share (<see cref="PopularSortTests"/>, <see cref="SuggestPlanTests"/>): the statements a
/// context sends, recorded as they leave EF Core, run again under <c>EXPLAIN</c> in a database the test drops when it ends.
/// </summary>
internal static class QueryPlans
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    /// <summary>
    /// "It cannot be executed while you are connected to the target database" (PostgreSQL, DROP DATABASE), so from the server's
    /// own <c>postgres</c> database; <c>FORCE</c> ends the test's pooled connections, and clearing the pool forgets them.
    /// </summary>
    public static async Task DropDatabaseAsync(string connectionString)
    {
        var builder = new NpgsqlConnectionStringBuilder(connectionString);
        var database = builder.Database;
        using (var pooled = new NpgsqlConnection(connectionString))
        {
            NpgsqlConnection.ClearPool(pooled);
        }
        builder.Database = "postgres";
        await using var connection = new NpgsqlConnection(builder.ConnectionString);
        await connection.OpenAsync(Ct);
        await using var drop = new NpgsqlCommand($"DROP DATABASE \"{database}\" WITH (FORCE)", connection);
        await drop.ExecuteNonQueryAsync(Ct);
    }

    /// <summary>
    /// Runs <paramref name="command"/> again under <c>EXPLAIN (ANALYZE, FORMAT JSON)</c>, and under the text format with the
    /// buffers it read for the reader.
    /// </summary>
    public static async Task<(JsonElement Plan, double ExecutionMs, string Text)> ExplainAsync(
        string connectionString, RecordedCommand command)
    {
        await using var connection = new NpgsqlConnection(connectionString);
        await connection.OpenAsync(Ct);

        await using var json = new NpgsqlCommand("EXPLAIN (ANALYZE, FORMAT JSON) " + command.Sql, connection);
        json.Parameters.AddRange(command.Parameters.Select(p => p.Clone()).ToArray());
        using var document = JsonDocument.Parse((string)(await json.ExecuteScalarAsync(Ct))!);
        var root = document.RootElement[0].Clone();

        await using var text = new NpgsqlCommand("EXPLAIN (ANALYZE, BUFFERS) " + command.Sql, connection);
        text.Parameters.AddRange(command.Parameters.Select(p => p.Clone()).ToArray());
        var lines = new StringBuilder();
        await using (var reader = await text.ExecuteReaderAsync(Ct))
        {
            while (await reader.ReadAsync(Ct))
            {
                lines.AppendLine(reader.GetString(0));
            }
        }

        return (root.GetProperty("Plan"), root.GetProperty("Execution Time").GetDouble(), lines.ToString());
    }

    /// <summary>The plan's nodes, the root first.</summary>
    public static IEnumerable<JsonElement> Nodes(JsonElement node)
    {
        yield return node;
        if (node.TryGetProperty("Plans", out var children))
        {
            foreach (var child in children.EnumerateArray().SelectMany(Nodes))
            {
                yield return child;
            }
        }
    }
}

internal sealed record RecordedCommand(string Sql, NpgsqlParameter[] Parameters);

/// <summary>Keeps every query a context sends with a copy of its parameters, so the test can explain the very statements.</summary>
internal sealed class CommandRecorder : DbCommandInterceptor
{
    public List<RecordedCommand> Commands { get; } = [];

    public override ValueTask<InterceptionResult<DbDataReader>> ReaderExecutingAsync(
        DbCommand command, CommandEventData eventData, InterceptionResult<DbDataReader> result,
        CancellationToken cancellationToken = default)
    {
        Commands.Add(new RecordedCommand(command.CommandText, [.. command.Parameters.Cast<NpgsqlParameter>().Select(p => p.Clone())]));
        return base.ReaderExecutingAsync(command, eventData, result, cancellationToken);
    }
}
