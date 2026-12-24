using Microsoft.AspNetCore.TestHost;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;

namespace NewStore.Catalog.Tests;

public class StartupTests(KafkaServer kafka)
{
    // The Testing environment leaves the key absent, so test both shapes: absent (null) and empty.
    [Theory]
    [InlineData(null)]
    [InlineData("")]
    public void Startup_fails_when_connection_string_is_missing_or_empty(string? value)
    {
        using var factory = new NewStoreAppFactory<Program>();
        factory.UseMediaBaseUrl();
        if (value is not null)
        {
            factory.Settings["ConnectionStrings:Catalog"] = value;
        }

        var ex = Assert.Throws<InvalidOperationException>(() => factory.CreateClient());

        Assert.Contains("ConnectionStrings:Catalog", ex.Message);
    }

    [Theory]
    [InlineData("")]
    [InlineData("/relative")]
    public void Startup_fails_when_the_media_base_url_is_missing_or_relative(string value)
    {
        using var factory = new NewStoreAppFactory<Program>
        {
            Settings = { ["ConnectionStrings:Catalog"] = "Host=127.0.0.1;Port=1;Database=catalog;Username=catalog;Password=catalog;Timeout=2" },
        };
        factory.UseKafka(kafka);
        factory.Settings["Catalog:MediaBaseUrl"] = value;
        var logs = new LogCapture();
        using var app = factory.WithWebHostBuilder(b => b.ConfigureTestServices(s => s.AddLogging(l => l.AddProvider(logs))));

        // The validation fails inside the app's own Run, which then disposes the host. The factory waits for that start on
        // another thread and may reach the disposed host first: then it throws ObjectDisposedException, not the validation
        // error. Either way the host logged the error before it was disposed, so the test reads the log.
        Assert.ThrowsAny<Exception>(() => app.CreateClient());

        var failure = Assert.Single(logs.Snapshot(), l => l.EventId.Name == "HostedServiceStartupFaulted");
        Assert.Contains("Catalog:MediaBaseUrl must be an absolute http or https URL", failure.Exception?.Message);
    }

    [Theory]
    [InlineData("00:00:00")]
    [InlineData("-00:00:10")]
    public void Startup_fails_when_the_snapshot_pass_interval_is_zero_or_negative(string value)
    {
        using var factory = new NewStoreAppFactory<Program>
        {
            Settings = { ["ConnectionStrings:Catalog"] = "Host=127.0.0.1;Port=1;Database=catalog;Username=catalog;Password=catalog;Timeout=2" },
        };
        factory.UseKafka(kafka);
        factory.Settings["Catalog:SnapshotPassInterval"] = value;
        var logs = new LogCapture();
        using var app = factory.WithWebHostBuilder(b => b.ConfigureTestServices(s => s.AddLogging(l => l.AddProvider(logs))));

        // As above: the host logs the validation error, then the factory may see the disposed host instead.
        Assert.ThrowsAny<Exception>(() => app.CreateClient());

        var failure = Assert.Single(logs.Snapshot(), l => l.EventId.Name == "HostedServiceStartupFaulted");
        Assert.Contains("Catalog:SnapshotPassInterval must be at least 1 ms", failure.Exception?.Message);
    }
}
