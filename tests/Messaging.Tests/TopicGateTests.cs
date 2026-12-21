using System.Net;
using System.Net.Sockets;

using Confluent.Kafka;

using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;

using NewStore.Messaging.Kafka;
using NewStore.Messaging.Streams;

namespace NewStore.Messaging.Tests;

/// <summary>
/// What the topic creator's state gates, against a real broker (#240): the stream producer waits for the topics, and the creator
/// recovers when Kafka comes back after it failed. The test broker allows auto-creation (Kafka's default), so a produce that is
/// not gated would make a topic with one partition.
/// </summary>
public class TopicGateTests(KafkaServer kafka)
{
    private static readonly TimeSpan s_wait = TimeSpan.FromSeconds(30);

    [Fact]
    public async Task The_stream_producer_waits_for_the_topics_before_it_produces()
    {
        var ct = TestContext.Current.CancellationToken;
        var topic = $"gate-{Guid.NewGuid():N}";
        var options = Options.Create(new MessagingOptions { BootstrapServers = kafka.BootstrapServers, ClientId = "gate" });
        var state = new TopicsState();
        using var kafkaProducer = new KafkaProducer(options);
        var streams = new StreamProducer(kafkaProducer, state);

        var produce = streams.ProduceAsync(topic, "key", ThingCreated.New(), ct);

        // Not ready: nothing is sent. Without the gate the broker would auto-create the topic (one partition) and this task
        // would complete within a second; on a broker without auto-creation it would fail. Either way it would be completed.
        await Task.Delay(TimeSpan.FromSeconds(3), ct);
        Assert.False(produce.IsCompleted, "The stream producer produced before the topics existed.");
        using var admin = new AdminClientBuilder(new AdminClientConfig { BootstrapServers = kafka.BootstrapServers }).Build();
        Assert.DoesNotContain(admin.GetMetadata(TimeSpan.FromSeconds(10)).Topics, t => t.Topic == topic);

        await kafka.CreateTopicAsync(topic, 3);
        state.MarkReady();
        await produce.WaitAsync(s_wait, ct);
    }

    [Fact]
    public async Task The_stream_producer_stops_waiting_when_its_token_is_cancelled()
    {
        var options = Options.Create(new MessagingOptions { BootstrapServers = kafka.BootstrapServers, ClientId = "gate" });
        using var kafkaProducer = new KafkaProducer(options);
        var streams = new StreamProducer(kafkaProducer, new TopicsState());
        using var cts = CancellationTokenSource.CreateLinkedTokenSource(TestContext.Current.CancellationToken);
        cts.CancelAfter(TimeSpan.FromMilliseconds(200));

        await Assert.ThrowsAnyAsync<OperationCanceledException>(
            () => streams.ProduceAsync("never", "key", ThingCreated.New(), cts.Token));
    }

    [Fact]
    public async Task The_creator_fails_while_kafka_is_unreachable_then_creates_the_topics_when_it_comes_back()
    {
        var ct = TestContext.Current.CancellationToken;
        var topic = $"recover-{Guid.NewGuid():N}";
        var port = FreePort();
        var registry = new MessagingRegistry();
        registry.AddTopic(topic, 3);
        // Kafka is "at" a port where nothing listens. A forwarder to the real broker starts there later: the client's bootstrap
        // connection goes through it, and the broker's own advertised address then works as usual.
        var options = Options.Create(new MessagingOptions { BootstrapServers = $"127.0.0.1:{port}", ClientId = "recover" });
        var state = new TopicsState();
        using var creator = new TopicCreator(registry, options, state, NullLogger<TopicCreator>.Instance);

        await creator.StartAsync(ct);
        var initialError = state.LastError;
        await Scenario.EventuallyAsync(() => Task.FromResult(state.LastError != initialError), s_wait, "an attempt has failed");
        Assert.False(state.IsReady);

        using var forwarder = new TcpForwarder(port, kafka.BootstrapServers);
        await state.Ready.WaitAsync(s_wait, ct);

        Assert.True(state.IsReady);
        using var admin = new AdminClientBuilder(new AdminClientConfig { BootstrapServers = kafka.BootstrapServers }).Build();
        await Scenario.EventuallyAsync(
            () => Task.FromResult(admin.GetMetadata(TimeSpan.FromSeconds(10)).Topics.Any(t => t.Topic == topic && t.Partitions.Count == 3)),
            s_wait,
            "the broker lists the topic with its declared partitions");
        await creator.StopAsync(CancellationToken.None);
    }

    private static int FreePort()
    {
        var listener = new TcpListener(IPAddress.Loopback, 0);
        listener.Start();
        var port = ((IPEndPoint)listener.LocalEndpoint).Port;
        listener.Stop();
        return port;
    }

    /// <summary>Passes every connection on <c>127.0.0.1:port</c> to <paramref name="target"/> ("host:port").</summary>
    private sealed class TcpForwarder : IDisposable
    {
        private readonly TcpListener _listener;
        private readonly CancellationTokenSource _stop = new();
        private readonly string _host;
        private readonly int _port;

        public TcpForwarder(int port, string target)
        {
            var uri = new Uri(target.Contains("://", StringComparison.Ordinal) ? target : "tcp://" + target);
            _host = uri.Host;
            _port = uri.Port;
            _listener = new TcpListener(IPAddress.Loopback, port);
            _listener.Start();
            _ = AcceptAsync();
        }

        private async Task AcceptAsync()
        {
            try
            {
                while (!_stop.IsCancellationRequested)
                {
                    var client = await _listener.AcceptTcpClientAsync(_stop.Token);
                    _ = PipeAsync(client);
                }
            }
            catch (OperationCanceledException)
            {
                // Disposed.
            }
        }

        private async Task PipeAsync(TcpClient client)
        {
            using var _ = client;
            using var upstream = new TcpClient();
            try
            {
                await upstream.ConnectAsync(_host, _port, _stop.Token);
                var toBroker = client.GetStream().CopyToAsync(upstream.GetStream(), _stop.Token);
                var toClient = upstream.GetStream().CopyToAsync(client.GetStream(), _stop.Token);
                await Task.WhenAny(toBroker, toClient);
            }
            catch (Exception ex) when (ex is IOException or SocketException or OperationCanceledException)
            {
                // A closed connection ends the pipe.
            }
        }

        public void Dispose()
        {
            _stop.Cancel();
            _listener.Stop();
            _stop.Dispose();
        }
    }
}
