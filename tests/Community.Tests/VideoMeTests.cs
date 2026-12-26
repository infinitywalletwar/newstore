namespace NewStore.Community.Tests;

/// <summary><c>GET /videos/{id}/me</c>: what the signed-in user has done to one video, read from their own row only.</summary>
[Collection(ReactionsCollectionDefinition.Name)]
public sealed class VideoMeTests(CommunityAppFactory factory) : IClassFixture<CommunityAppFactory>
{
    [Fact]
    public async Task My_reaction_is_null_then_like_then_null()
    {
        var video = await factory.VideoAsync();
        var viewer = Viewer.New();
        using var client = factory.CreateClient();

        var before = await client.MyReactionAsync(viewer, video);
        (await client.PutReactionAsync(viewer, video, "like")).Dispose();
        var liked = await client.MyReactionAsync(viewer, video);
        (await client.DeleteReactionAsync(viewer, video)).Dispose();
        var after = await client.MyReactionAsync(viewer, video);

        Assert.Equal((null, "like", null), (before, liked, after));
    }

    [Fact]
    public async Task Another_users_reaction_is_not_mine()
    {
        var video = await factory.VideoAsync();
        var (me, other) = (Viewer.New(), Viewer.New());
        using var client = factory.CreateClient();
        (await client.PutReactionAsync(other, video, "dislike")).Dispose();

        Assert.Null(await client.MyReactionAsync(me, video));
        Assert.Equal("dislike", await client.MyReactionAsync(other, video));
    }
}
