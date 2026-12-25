using NewStore.Community;
using NewStore.Community.Redis;
using NewStore.Community.Videos;
using NewStore.Contracts.Catalog;
using NewStore.Messaging;
using NewStore.ServiceDefaults;
using NewStore.ServiceDefaults.Data;
using NewStore.ServiceDefaults.Security;

var builder = WebApplication.CreateBuilder(args);

builder.AddServiceDefaults();

// Viewers' tokens are validated here (the gateway signs them in). Community calls no service, so it has no client of its own
// (ADR 0039).
builder.AddNewStoreAuth();
builder.AddPostgresDatabase<CommunityDbContext>("Community");
// The outbox relay, the inbox and their cleanup. Community keeps a copy of Catalog's videos and channels from both snapshot types
// on Catalog's topic (ADR 0042), so it ignores no type there; it publishes nothing so far.
builder.AddMessaging<CommunityDbContext>(m => m
    .AddTopic(CatalogEvents.Topic, CatalogEvents.Partitions)
    .AddHandler<VideoSnapshot, VideoSnapshotHandler>(CatalogEvents.Topic)
    .AddHandler<ChannelSnapshot, ChannelSnapshotHandler>(CatalogEvents.Topic));
builder.AddCommunityRedis();

var app = builder.Build();

// "migrate" runs as a one-shot command (ADR 0005); with no arguments the service runs. Community has no seed.
if (await app.RunDatabaseCommandsAsync<CommunityDbContext>(args) is { } exitCode)
{
    return exitCode;
}

app.MapDefaultEndpoints();
app.UseAuthentication();
app.UseAuthorization();

app.Run();
return 0;
