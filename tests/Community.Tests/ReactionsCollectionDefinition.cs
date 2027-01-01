namespace NewStore.Community.Tests;

/// <summary>
/// Every test class that writes reactions. Each keeps its own app and database (its class fixture), but the classes of one
/// collection run one after another. <c>community.reactions</c> is one meter name in the process, so while
/// <see cref="ReactionMetricsTests"/> runs, no other class writes a reaction its recorder would also see. Orders' and Payments' tests
/// do the same for their meters.
/// </summary>
[CollectionDefinition(Name)]
public sealed class ReactionsCollectionDefinition
{
    public const string Name = "reactions";
}
