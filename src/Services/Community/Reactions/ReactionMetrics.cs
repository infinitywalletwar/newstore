using System.Diagnostics.Metrics;

namespace NewStore.Community.Reactions;

/// <summary>
/// The meter is named <c>NewStore.Community</c>, so <c>AddServiceDefaults</c> exports it without registration. Both tags are small
/// fixed sets; the video and the user go on the request's span, never here.
/// </summary>
public sealed class ReactionMetrics : IDisposable
{
    private readonly Meter _meter = new("NewStore.Community");
    private readonly Counter<long> _reactions;

    public ReactionMetrics() =>
        _reactions = _meter.CreateCounter<long>(
            "community.reactions", unit: "{reaction}",
            description: "Reaction writes: a like, a dislike, or none for taking one back, by outcome.");

    /// <summary>One write. <paramref name="value"/> is null for taking a reaction back.</summary>
    public void Record(short? value, ReactionOutcome outcome) =>
        _reactions.Add(
            1,
            new KeyValuePair<string, object?>("value", Reaction.ToName(value) ?? "none"),
            new KeyValuePair<string, object?>("outcome", outcome switch
            {
                ReactionOutcome.Changed => "changed",
                ReactionOutcome.Unchanged => "unchanged",
                _ => "refused",
            }));

    public void Dispose() => _meter.Dispose();
}
