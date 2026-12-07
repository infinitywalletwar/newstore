using NewStore.TestSupport;

namespace NewStore.Payments.Tests;

/// <summary>What <c>payments.webhooks</c> counts. The tests of this collection run one after another in one app.</summary>
[Collection("payments")]
public class MetricsTests(PaymentsFixture fixture)
{
    [Fact]
    public async Task Each_delivery_counts_one_result()
    {
        using var recorder = new MetricRecorder("NewStore.Payments");
        using var client = fixture.CreateClient();
        var paid = await fixture.GetAttemptAsync((await fixture.CreatePaymentAsync()).Id);
        var expired = await fixture.GetAttemptAsync((await fixture.CreatePaymentAsync()).Id);
        var completedId = $"evt_{Guid.NewGuid():N}";

        await TestWebhooks.PostAsync(client, completedId, TestWebhooks.Completed, paid.ProviderSessionId!);                  // succeeded
        await TestWebhooks.PostAsync(client, completedId, TestWebhooks.Completed, paid.ProviderSessionId!);                  // duplicate
        await TestWebhooks.PostAsync(client, $"evt_{Guid.NewGuid():N}", TestWebhooks.Completed, "cs_nobody_knows");           // unknown_session
        await TestWebhooks.PostAsync(client, $"evt_{Guid.NewGuid():N}", TestWebhooks.Completed, paid.ProviderSessionId!, secret: "wrong"); // refused
        await TestWebhooks.PostAsync(client, $"evt_{Guid.NewGuid():N}", TestWebhooks.Expired, expired.ProviderSessionId!);   // failed
        await TestWebhooks.PostAsync(client, $"evt_{Guid.NewGuid():N}", TestWebhooks.Completed, expired.ProviderSessionId!); // no_change

        var results = recorder.Measurements("payments.webhooks").Select(m => (string)m.Tags["result"]!).Order().ToArray();
        Assert.Equal(["duplicate", "failed", "no_change", "refused", "succeeded", "unknown_session"], results);
        Assert.All(recorder.Measurements("payments.webhooks"), m => Assert.Equal(1, m.Value));
    }
}
