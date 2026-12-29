namespace NewStore.Community.Tests;

/// <summary>
/// <see cref="ViewsAppFactory"/> with the stats publisher at its configured interval (appsettings.json's
/// <c>Community:Stats:PublishInterval</c>, <see cref="PublishInterval"/>), on the clock the test moves: a pass starts only when a test
/// advances the clock by an interval, on every host of the factory at once.
/// </summary>
public sealed class StatsAppFactory(PostgresServer postgres, KafkaServer kafka) : ViewsAppFactory(postgres, kafka)
{
    /// <summary>The default <c>Community:Stats:PublishInterval</c>.</summary>
    public static readonly TimeSpan PublishInterval = TimeSpan.FromSeconds(1);

    public override async ValueTask InitializeAsync()
    {
        await base.InitializeAsync();
        Settings.Remove(StatsPublishIntervalKey);
    }
}
