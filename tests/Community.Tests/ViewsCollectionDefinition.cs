namespace NewStore.Community.Tests;

/// <summary>
/// Every test class that sends views. Each keeps its own app, database and Redis (its class fixture), but the classes of one
/// collection run one after another: <c>community.views</c> is one meter name in the process, so while one class records it, no
/// other class sends a view its recorder would also see, as <see cref="ReactionsCollectionDefinition"/> does for reactions.
/// </summary>
[CollectionDefinition(Name)]
public sealed class ViewsCollectionDefinition
{
    public const string Name = "views";
}
