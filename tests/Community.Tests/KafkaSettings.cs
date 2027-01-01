namespace NewStore.Community.Tests;

internal static class KafkaSettings
{
    /// <summary>
    /// Points the app at the test broker: <c>AddMessaging</c> validates <c>Messaging:BootstrapServers</c> on start. The client id is
    /// also the consumer group's id, so each app gets its own and two apps never split a topic's partitions between them. Returns the
    /// factory, so a test can call it on the factory it creates in the same expression.
    /// </summary>
    public static NewStoreAppFactory<Program> UseKafka(this NewStoreAppFactory<Program> factory, KafkaServer kafka)
    {
        factory.Settings["Messaging:BootstrapServers"] = kafka.BootstrapServers;
        factory.Settings["Messaging:ClientId"] = $"community-tests-{Guid.NewGuid():N}";
        return factory;
    }
}
