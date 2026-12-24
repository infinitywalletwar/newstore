using System.Net.Http.Json;

using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

using NewStore.Catalog.Channels;
using NewStore.Catalog.Videos;

namespace NewStore.Catalog.Tests;

/// <summary>A signed-in creator who has opened a channel with a unique slug, for the tests of the creator's own endpoints.</summary>
internal sealed record Studio(Guid UserId, HttpClient Client, string Slug)
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    public static async Task<Studio> OpenAsync(WebApplicationFactory<Program> app, string name = "Edit Studio", string? description = null)
    {
        var userId = Guid.NewGuid();
        var client = app.CreateClient().WithBearer(TestTokens.User(userId, "catalog"));
        var slug = $"s-{Guid.NewGuid():N}"[..20];
        (await client.PostAsJsonAsync("/channels", new CreateChannelRequest(name, slug, description), Ct)).EnsureSuccessStatusCode();
        return new Studio(userId, client, slug);
    }

    public async Task<MyVideo> AddVideoAsync(string title, string? description = null)
    {
        var response = await Client.PostAsJsonAsync("/videos", new CreateVideoRequest(title, description), Ct);
        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
        return (await response.Content.ReadFromJsonAsync<MyVideo>(Ct))!;
    }

    /// <summary>
    /// Sets the columns <see cref="VideoPublishedHandler"/> sets, without Kafka. It leaves <c>version</c> alone and enqueues no
    /// snapshot; <see cref="SnapshotTests"/> covers the handler's snapshot.
    /// </summary>
    public static async Task PublishAsync(WebApplicationFactory<Program> app, Guid videoId)
    {
        await using var scope = app.Services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<CatalogDbContext>();
        await db.Database.ExecuteSqlAsync(
            $"""
            UPDATE videos
            SET status = 'Published', published_at = now(), duration_seconds = 42,
                playlist_path = {$"hls/{videoId}/master.m3u8"}, thumbnail_path = {$"hls/{videoId}/thumbnail.jpg"}
            WHERE id = {videoId}
            """,
            Ct);
    }
}
