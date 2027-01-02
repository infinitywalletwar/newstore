using Microsoft.Extensions.DependencyInjection.Extensions;

using NewStore.Community;
using NewStore.Community.Comments;
using NewStore.Community.Profiles;
using NewStore.Community.Reactions;
using NewStore.Community.Redis;
using NewStore.Community.Stats;
using NewStore.Community.Subscriptions;
using NewStore.Community.Videos;
using NewStore.Community.Views;
using NewStore.Contracts.Catalog;
using NewStore.Contracts.Community;
using NewStore.Messaging;
using NewStore.ServiceDefaults;
using NewStore.ServiceDefaults.Data;
using NewStore.ServiceDefaults.HealthChecks;
using NewStore.ServiceDefaults.Security;

var builder = WebApplication.CreateBuilder(args);

builder.AddServiceDefaults();

// Viewers' tokens are validated here (the gateway signs them in). Community calls no service, so it has no client of its own
// (ADR 0039).
builder.AddNewStoreAuth();
builder.AddPostgresDatabase<CommunityDbContext>("Community");
// The outbox relay, the inbox and their cleanup. Community keeps a copy of Catalog's videos and channels from both snapshot types
// on Catalog's topic (ADR 0042), so it ignores no type there, and publishes its counters on its own topic (ADR 0040).
builder.AddMessaging<CommunityDbContext>(m => m
    .AddTopic(CatalogEvents.Topic, CatalogEvents.Partitions)
    .AddTopic(CommunityEvents.Topic, CommunityEvents.Partitions)
    .AddHandler<VideoSnapshot, VideoSnapshotHandler>(CatalogEvents.Topic)
    .AddHandler<ChannelSnapshot, ChannelSnapshotHandler>(CatalogEvents.Topic));
builder.AddCommunityRedis();
// Likes and dislikes, subscriptions, and the counters they move in the same transaction. The writers read the time from
// TimeProvider, which AddMessaging also registers when nothing else has.
builder.Services.TryAddSingleton(TimeProvider.System);
builder.Services.AddScoped<ReactionWriter>();
builder.Services.AddSingleton<ReactionMetrics>();
builder.Services.AddScoped<SubscriptionWriter>();
// Profiles: the name a user without a channel shows under, written by the first write that shows them or when they choose one.
builder.Services.AddScoped<ProfileWriter>();
// Comments and replies, and the counters they move in the same transaction; a comment writes its author's profile first.
builder.Services.AddScoped<CommentWriter>();
builder.Services.AddSingleton<CommentMetrics>();
// Views: each viewer's 30-minute memory and the pending counts live in Redis, and a pass on every copy moves the counts into
// PostgreSQL every Community:Views:FlushInterval, once (ADR 0041).
builder.Services.AddOptions<ViewOptions>()
    .BindConfiguration(ViewOptions.SectionName)
    // PeriodicTimer takes a period of 1 ms or more.
    .Validate(o => o.FlushInterval >= TimeSpan.FromMilliseconds(1),
        "Community:Views:FlushInterval must be at least 1 ms: it is how often the view flush runs.")
    .ValidateOnStart();
builder.Services.AddSingleton<ViewBuffer>();
builder.Services.AddSingleton<ViewMetrics>();
builder.Services.AddSingleton<ViewFlushHeartbeat>();
builder.Services.AddHostedService<ViewFlusher>();
builder.Services.AddHealthChecks()
    .AddCheck<ViewFlushHealthCheck>("view-flush", tags: [HealthCheckExtensions.LiveTag]);
// Stats: a pass on every copy publishes the changed counters through the outbox at most once a Community:Stats:PublishInterval,
// one copy at a time (ADR 0040).
builder.Services.AddOptions<StatsOptions>()
    .BindConfiguration(StatsOptions.SectionName)
    // PeriodicTimer takes a period of 1 ms or more.
    .Validate(o => o.PublishInterval >= TimeSpan.FromMilliseconds(1),
        "Community:Stats:PublishInterval must be at least 1 ms: it is how often the stats pass runs.")
    .ValidateOnStart();
builder.Services.AddSingleton<StatsPublisherHeartbeat>();
builder.Services.AddHostedService<StatsPublisher>();
builder.Services.AddHealthChecks()
    .AddCheck<StatsPublisherHealthCheck>("stats-publisher", tags: [HealthCheckExtensions.LiveTag]);

var app = builder.Build();

// "migrate" runs as a one-shot command (ADR 0005); with no arguments the service runs. Community has no seed.
if (await app.RunDatabaseCommandsAsync<CommunityDbContext>(args) is { } exitCode)
{
    return exitCode;
}

app.MapDefaultEndpoints();
app.UseAuthentication();
app.UseAuthorization();
app.MapReactionEndpoints();
app.MapSubscriptionEndpoints();
app.MapViewEndpoints();
app.MapProfileEndpoints();
app.MapCommentEndpoints();

app.Run();
return 0;
