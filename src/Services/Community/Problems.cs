namespace NewStore.Community;

/// <summary>Error replies as <c>application/problem+json</c>, with a stable <c>type</c> of <c>urn:newstore:problem:&lt;slug&gt;</c> (ADR 0006).</summary>
internal static class Problems
{
    private static string Type(string slug) => $"urn:newstore:problem:{slug}";

    /// <summary>
    /// 404 <c>video-not-public</c>: Community holds no public video with this id. One answer for an id it has never heard of (its
    /// snapshot may not have arrived yet), a draft and a private video, so the answer does not say which.
    /// </summary>
    public static IResult VideoNotPublic() =>
        Results.Problem(statusCode: StatusCodes.Status404NotFound, title: "No public video has this id.", type: Type("video-not-public"));

    public static IResult Validation(Dictionary<string, string[]> errors) =>
        Results.ValidationProblem(errors, type: Type("validation"));
}
