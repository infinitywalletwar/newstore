using System.Net.Http.Json;
using System.Text.Json;

namespace NewStore.Catalog.Tests;

/// <summary>The fields of an <c>application/problem+json</c> reply that the tests of the creator's endpoints compare.</summary>
internal sealed record ProblemReply(string? Type, string? Title, int? Status);

internal static class ProblemAssert
{
    /// <summary>A 400 with the project's validation type and an error for <paramref name="field"/>.</summary>
    public static async Task ValidationAsync(HttpResponseMessage response, string field)
    {
        var ct = TestContext.Current.CancellationToken;
        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        var problem = await response.Content.ReadFromJsonAsync<JsonElement>(ct);
        Assert.Equal("urn:newstore:problem:validation", problem.GetProperty("type").GetString());
        Assert.True(problem.GetProperty("errors").TryGetProperty(field, out _), $"No error for {field}: {problem}");
    }
}
