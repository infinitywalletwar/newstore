namespace NewStore.Community;

/// <summary>
/// Error replies as <c>application/problem+json</c>, with a stable <c>type</c> of <c>urn:newstore:problem:&lt;slug&gt;</c> (ADR 0006).
/// Community has no endpoint yet; each one builds its errors on <see cref="Type"/>.
/// </summary>
internal static class Problems
{
    public static string Type(string slug) => $"urn:newstore:problem:{slug}";
}
