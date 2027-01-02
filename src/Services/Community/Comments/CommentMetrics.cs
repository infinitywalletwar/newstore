using System.Diagnostics.Metrics;

namespace NewStore.Community.Comments;

/// <summary>
/// The meter is named <c>NewStore.Community</c>, as <c>ReactionMetrics</c>' is, so <c>AddServiceDefaults</c> exports it without
/// registration. The tag is a small fixed set; the comment, the video and the user never go on a metric.
/// </summary>
public sealed class CommentMetrics : IDisposable
{
    private readonly Meter _meter = new("NewStore.Community");
    private readonly Counter<long> _comments;

    public CommentMetrics() =>
        _comments = _meter.CreateCounter<long>(
            "community.comments", unit: "{comment}",
            description: "Comment writes by outcome: created, replied, edited, deleted, or refused with a 403, 404 or 409.");

    /// <summary>One write past validation. The tag follows the answer, so a second delete (204 again) counts again.</summary>
    public void Record(CommentOutcome outcome) =>
        _comments.Add(1, new KeyValuePair<string, object?>("outcome", outcome switch
        {
            CommentOutcome.Created => "created",
            CommentOutcome.Replied => "replied",
            CommentOutcome.Edited => "edited",
            CommentOutcome.Deleted => "deleted",
            _ => "refused",
        }));

    public void Dispose() => _meter.Dispose();
}
