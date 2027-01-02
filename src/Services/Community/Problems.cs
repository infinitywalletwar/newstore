using NewStore.Community.Subscriptions;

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

    /// <summary>404 <c>not-found</c>: Community holds no channel with this id. Its snapshot may not have arrived yet.</summary>
    public static IResult ChannelNotFound() =>
        Results.Problem(statusCode: StatusCodes.Status404NotFound, title: "No channel has this id.", type: Type("not-found"));

    /// <summary>409 <c>own-channel</c>: a creator cannot subscribe to their own channel.</summary>
    public static IResult OwnChannel() =>
        Results.Problem(statusCode: StatusCodes.Status409Conflict, title: "You cannot subscribe to your own channel.", type: Type("own-channel"));

    /// <summary>409 <c>subscription-limit</c>: the user already follows as many channels as one user may.</summary>
    public static IResult SubscriptionLimit() =>
        Results.Problem(
            statusCode: StatusCodes.Status409Conflict,
            title: $"You can follow at most {SubscriptionWriter.Limit} channels.",
            type: Type("subscription-limit"));

    /// <summary>
    /// 404 <c>not-found</c>: no comment the caller may reach has this id. One answer for an id never written, a deleted comment, a
    /// reply hidden with its top comment and a comment of a video that is not public, so the answer does not say which.
    /// </summary>
    public static IResult NotFound() =>
        Results.Problem(statusCode: StatusCodes.Status404NotFound, title: "No comment has this id.", type: Type("not-found"));

    /// <summary>403 <c>not-yours</c>: the comment is someone else's. Its author edits it; its author or the video's creator deletes it.</summary>
    public static IResult NotYours() =>
        Results.Problem(statusCode: StatusCodes.Status403Forbidden, title: "This comment is not yours.", type: Type("not-yours"));

    /// <summary>409 <c>comments-off</c>: the video's comments are off. A comment's author and the video's creator may still delete one.</summary>
    public static IResult CommentsOff() =>
        Results.Problem(statusCode: StatusCodes.Status409Conflict, title: "Comments are off for this video.", type: Type("comments-off"));

    public static IResult Validation(Dictionary<string, string[]> errors) =>
        Results.ValidationProblem(errors, type: Type("validation"));
}
