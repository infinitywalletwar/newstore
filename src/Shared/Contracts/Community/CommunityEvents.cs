namespace NewStore.Contracts.Community;

/// <summary>
/// Where Community publishes its counters (ADR 0040). <see cref="VideoStats"/> and <see cref="ChannelStats"/> share this topic;
/// the key is the row's id (<c>VideoId</c>, <c>ChannelId</c>), so one video's or one channel's stats share a partition. Producer
/// and consumers declare the topic with these constants, so either may create it.
/// </summary>
public static class CommunityEvents
{
    public const string Topic = "community.stats";

    public const int Partitions = 3;
}
