using Microsoft.Extensions.DependencyInjection.Extensions;

using NewStore.Catalog;
using NewStore.Catalog.Caching;
using NewStore.Catalog.Channels;
using NewStore.Catalog.Editions;
using NewStore.Catalog.Seed;
using NewStore.Catalog.Snapshots;
using NewStore.Catalog.Stats;
using NewStore.Catalog.Videos;
using NewStore.Contracts.Catalog;
using NewStore.Contracts.Community;
using NewStore.Contracts.Inventory;
using NewStore.Contracts.Media;
using NewStore.Messaging;
using NewStore.ServiceDefaults;
using NewStore.ServiceDefaults.Data;
using NewStore.ServiceDefaults.Security;

var builder = WebApplication.CreateBuilder(args);

builder.AddServiceDefaults();

// Public reads stay anonymous. Opening a channel, adding a video, and reading or editing one's own channel and videos need a
// signed-in user; the owner lookup is for the clients "inventory" and "media".
builder.AddNewStoreAuth().AddClientsPolicy("inventory", "media");
builder.Services.AddOptions<CatalogOptions>()
    .BindConfiguration(CatalogOptions.SectionName)
    // Once, here: every URL is the base, a slash and a path, so a trailing slash would double it.
    .PostConfigure(o => o.MediaBaseUrl = o.MediaBaseUrl.TrimEnd('/'))
    .Validate(o => Uri.TryCreate(o.MediaBaseUrl, UriKind.Absolute, out var uri) && uri.Scheme is "http" or "https",
        "Catalog:MediaBaseUrl must be an absolute http or https URL: every playback and thumbnail URL starts with it.")
    // PeriodicTimer takes a period of 1 ms or more.
    .Validate(o => o.SnapshotPassInterval >= TimeSpan.FromMilliseconds(1),
        "Catalog:SnapshotPassInterval must be at least 1 ms: it is how often the snapshot pass runs.")
    .ValidateOnStart();
builder.AddPostgresDatabase<CatalogDbContext>("Catalog");
builder.Services.TryAddSingleton(TimeProvider.System);
builder.AddMessaging<CatalogDbContext>(m => m
    .AddTopic(CatalogEvents.Topic, CatalogEvents.Partitions)
    .AddTopic(EditionSnapshot.Topic, EditionSnapshot.Partitions)
    .AddHandler<EditionSnapshot, EditionSnapshotHandler>(EditionSnapshot.Topic)
    .AddTopic(VideoPublished.Topic, VideoPublished.Partitions)
    .AddHandler<VideoPublished, VideoPublishedHandler>(VideoPublished.Topic)
    // Community's counts (ADR 0040). Declared here too, so Catalog starts and is ready where Community has never run.
    .AddTopic(CommunityEvents.Topic, CommunityEvents.Partitions)
    .AddHandler<VideoStats, VideoStatsHandler>(CommunityEvents.Topic)
    .AddHandler<ChannelStats, ChannelStatsHandler>(CommunityEvents.Topic));
// Sends the rows whose snapshot is behind: those from before the snapshots, the seed's, a replay (ADR 0042).
builder.Services.AddHostedService<SnapshotPass>();
builder.AddCatalogCache();
builder.Services.AddScoped<IDatabaseSeeder<CatalogDbContext>, CatalogSeeder>();

var app = builder.Build();

// "migrate" and "seed" run as one-shot commands (ADR 0005); with no arguments the service runs.
if (await app.RunDatabaseCommandsAsync<CatalogDbContext>(args) is { } exitCode)
{
    return exitCode;
}

app.MapDefaultEndpoints();
app.UseAuthentication();
app.UseAuthorization();
app.MapVideoEndpoints();
app.MapChannelEndpoints();
app.MapEditionEndpoints();

app.Run();
return 0;
