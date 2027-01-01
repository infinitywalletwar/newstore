namespace NewStore.Community.Stats;

/// <summary><c>Community:Stats</c>.</summary>
public sealed class StatsOptions
{
    public const string SectionName = "Community:Stats";

    /// <summary>
    /// How often the stats pass runs: at most one <c>VideoStats</c> per video and one <c>ChannelStats</c> per channel per interval,
    /// however many writes changed them (ADR 0040).
    /// </summary>
    public TimeSpan PublishInterval { get; set; } = TimeSpan.FromSeconds(1);
}
