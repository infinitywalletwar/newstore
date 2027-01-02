using System.Net.Http.Json;
using System.Text.Json;

using Microsoft.EntityFrameworkCore;

using NewStore.Community.Comments;
using NewStore.Contracts.Catalog;

namespace NewStore.Community.Tests;

/// <summary>An author as a comment names them.</summary>
internal sealed record AuthorDto(Guid Id, string Name, string? AvatarPath, string? ChannelSlug);

/// <summary>A comment as the API answers it.</summary>
internal sealed record CommentDto(
    Guid Id, Guid VideoId, Guid? ParentId, string Text, AuthorDto Author, bool ByCreator, long Likes, long Replies, bool Pinned,
    bool Edited, DateTimeOffset CreatedAt);

/// <summary>The comment endpoints and the rows behind them, as the tests use them.</summary>
internal static class CommentApi
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    /// <summary><c>POST /videos/{id}/comments</c>. <paramref name="parentId"/> is text, so a test can send one that is not an id.</summary>
    public static Task<HttpResponseMessage> PostCommentAsync(
        this HttpClient client, Viewer? viewer, Guid videoId, string? text, string? parentId = null) =>
        client.SendAsync(
            ReactionApi.Request(HttpMethod.Post, $"/videos/{videoId}/comments", viewer, JsonContent.Create(new { text, parentId })), Ct);

    /// <summary><c>PATCH /comments/{id}</c>. The id is text, so a test can send one that is not an id.</summary>
    public static Task<HttpResponseMessage> PatchCommentAsync(this HttpClient client, Viewer? viewer, string commentId, string? text) =>
        client.SendAsync(ReactionApi.Request(HttpMethod.Patch, $"/comments/{commentId}", viewer, JsonContent.Create(new { text })), Ct);

    public static Task<HttpResponseMessage> PatchCommentAsync(this HttpClient client, Viewer? viewer, Guid commentId, string? text) =>
        client.PatchCommentAsync(viewer, commentId.ToString(), text);

    /// <summary><c>DELETE /comments/{id}</c>. The id is text, so a test can send one that is not an id.</summary>
    public static Task<HttpResponseMessage> DeleteCommentAsync(this HttpClient client, Viewer? viewer, string commentId) =>
        client.SendAsync(ReactionApi.Request(HttpMethod.Delete, $"/comments/{commentId}", viewer), Ct);

    public static Task<HttpResponseMessage> DeleteCommentAsync(this HttpClient client, Viewer? viewer, Guid commentId) =>
        client.DeleteCommentAsync(viewer, commentId.ToString());

    /// <summary>A comment, or a reply under <paramref name="parentId"/>; the answer must be 201.</summary>
    public static async Task<CommentDto> CommentAsync(this HttpClient client, Viewer viewer, Guid videoId, string text, Guid? parentId = null)
    {
        using var response = await client.PostCommentAsync(viewer, videoId, text, parentId?.ToString());
        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
        return (await response.Content.ReadFromJsonAsync<CommentDto>(Ct))!;
    }

    /// <summary>A new text for the comment; the answer must be 200.</summary>
    public static async Task<CommentDto> EditCommentAsync(this HttpClient client, Viewer viewer, Guid commentId, string text)
    {
        using var response = await client.PatchCommentAsync(viewer, commentId, text);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        return (await response.Content.ReadFromJsonAsync<CommentDto>(Ct))!;
    }

    /// <summary>The comment's row in <c>comments</c>; it must exist.</summary>
    public static Task<Comment> CommentRowAsync(this CommunityAppFactory factory, Guid commentId) =>
        factory.QueryAsync(db => db.Comments.AsNoTracking().SingleAsync(c => c.Id == commentId, Ct));

    /// <summary>The video's rows in <c>comments</c>, deleted and hidden ones included.</summary>
    public static Task<List<Comment>> CommentRowsAsync(this CommunityAppFactory factory, Guid videoId) =>
        factory.QueryAsync(db => db.Comments.AsNoTracking().Where(c => c.VideoId == videoId).ToListAsync(Ct));

    /// <summary>
    /// The video's visible comments counted from the rows, what <c>video_stats.comments</c> must say: not deleted, and not a reply
    /// whose top comment is.
    /// </summary>
    public static Task<int> VisibleCommentsAsync(this CommunityAppFactory factory, Guid videoId) =>
        factory.QueryAsync(db => db.Comments.CountAsync(
            c => c.VideoId == videoId && c.DeletedAt == null
                && (c.ParentId == null || db.Comments.Any(p => p.Id == c.ParentId && p.DeletedAt == null)),
            Ct));

    /// <summary>
    /// Catalog's next snapshot of the video: its row in Community's copy, one version later, with the test's change. Returns once
    /// the app has stored it.
    /// </summary>
    public static async Task ChangeVideoAsync(this CommunityAppFactory factory, Guid videoId, Func<VideoSnapshot, VideoSnapshot> change)
    {
        var row = await factory.QueryAsync(db => db.Videos.AsNoTracking().SingleAsync(v => v.VideoId == videoId, Ct));
        await factory.SnapshotAsync(change(new VideoSnapshot
        {
            EventId = Guid.NewGuid(),
            OccurredAt = DateTimeOffset.UtcNow,
            VideoId = row.VideoId,
            ChannelId = row.ChannelId,
            CreatorId = row.CreatorId,
            Title = row.Title,
            ThumbnailPath = row.ThumbnailPath,
            DurationSeconds = row.DurationSeconds,
            Status = row.Status,
            Visibility = row.Visibility,
            CommentsEnabled = row.CommentsEnabled,
            PublishedAt = row.PublishedAt,
            Version = row.Version + 1,
        }));
    }

    /// <summary>A problem with this status and the type <c>urn:newstore:problem:&lt;slug&gt;</c>.</summary>
    public static async Task AssertProblemAsync(HttpResponseMessage response, HttpStatusCode status, string slug)
    {
        Assert.Equal(status, response.StatusCode);
        Assert.Equal("application/problem+json", response.Content.Headers.ContentType?.MediaType);
        Assert.Equal($"urn:newstore:problem:{slug}", (await response.Content.ReadFromJsonAsync<ProblemDto>(Ct))?.Type);
    }

    /// <summary>A 400 <c>validation</c> problem whose errors name <paramref name="key"/>.</summary>
    public static async Task AssertValidationAsync(HttpResponseMessage response, string key)
    {
        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        Assert.Equal("application/problem+json", response.Content.Headers.ContentType?.MediaType);
        var problem = await response.Content.ReadFromJsonAsync<JsonElement>(Ct);
        Assert.Equal("urn:newstore:problem:validation", problem.GetProperty("type").GetString());
        Assert.True(problem.GetProperty("errors").TryGetProperty(key, out _), $"The errors must name {key}.");
    }
}
