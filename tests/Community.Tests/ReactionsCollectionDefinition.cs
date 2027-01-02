namespace NewStore.Community.Tests;

/// <summary>
/// Every test class that writes reactions or comments. Each keeps its own app and database (its class fixture), but the classes of
/// one collection run one after another. <c>community.reactions</c> and <c>community.comments</c> are counted on the meter
/// <c>NewStore.Community</c>, which a recorder hears from every app in the process, so while <see cref="ReactionMetricsTests"/> or
/// the metric test of <see cref="CommentWriteTests"/> runs, no other class writes what its recorder would also see. Orders' and
/// Payments' tests do the same for their meters.
/// </summary>
[CollectionDefinition(Name)]
public sealed class ReactionsCollectionDefinition
{
    public const string Name = "reactions";
}
