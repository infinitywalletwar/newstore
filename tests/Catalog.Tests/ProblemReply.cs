namespace NewStore.Catalog.Tests;

/// <summary>The fields of an <c>application/problem+json</c> reply that the tests of the creator's endpoints compare.</summary>
internal sealed record ProblemReply(string? Type, string? Title, int? Status);
