namespace NewStore.Community.Tests;

/// <summary>What <c>community.reactions</c> counts: one per write, tagged with the value written and what the write did.</summary>
[Collection(ReactionsCollectionDefinition.Name)]
public sealed class ReactionMetricsTests(CommunityAppFactory factory) : IClassFixture<CommunityAppFactory>
{
    [Fact]
    public async Task Each_write_counts_once_by_value_and_outcome()
    {
        var video = await factory.VideoAsync();
        var viewer = Viewer.New();
        using var client = factory.CreateClient();
        using var recorder = new MetricRecorder("NewStore.Community");

        (await client.PutReactionAsync(viewer, video, "like")).Dispose();
        (await client.PutReactionAsync(viewer, video, "like")).Dispose();
        (await client.PutReactionAsync(viewer, video, "dislike")).Dispose();
        (await client.DeleteReactionAsync(viewer, video)).Dispose();
        (await client.DeleteReactionAsync(viewer, video)).Dispose();
        (await client.PutReactionAsync(viewer, Guid.NewGuid(), "like")).Dispose();
        // A 400: its value is none of the tag's three, so it is not counted.
        (await client.PutReactionAsync(viewer, video, "love")).Dispose();

        var measurements = recorder.Measurements("community.reactions");
        Assert.Equal(
            [
                ("like", "changed"), ("like", "unchanged"), ("dislike", "changed"),
                ("none", "changed"), ("none", "unchanged"), ("like", "refused"),
            ],
            measurements.Select(m => ((string)m.Tags["value"]!, (string)m.Tags["outcome"]!)));
        Assert.All(measurements, m => Assert.Equal(1, m.Value));
    }
}
