using System.Diagnostics.Metrics;

namespace NewStore.Payments;

/// <summary>
/// The meter is named <c>NewStore.Payments</c>, so <c>AddServiceDefaults</c> exports it without registration.
/// </summary>
public sealed class PaymentsMetrics : IDisposable
{
    private readonly Meter _meter = new("NewStore.Payments");
    private readonly Counter<long> _webhooks;

    public PaymentsMetrics() =>
        _webhooks = _meter.CreateCounter<long>(
            "payments.webhooks", unit: "{webhook}", description: "Webhook deliveries from the payment provider, by result.");

    /// <summary>The values of the <c>result</c> tag: one per delivery, a small fixed set.</summary>
    public static class WebhookResults
    {
        /// <summary>Too large, a bad signature or a stale timestamp: nothing was looked at or changed.</summary>
        public const string Refused = "refused";
        public const string Duplicate = "duplicate";
        public const string UnknownSession = "unknown_session";
        public const string Succeeded = "succeeded";
        public const string Failed = "failed";
        /// <summary>The attempt was no longer in <c>Created</c>, so the event moved nothing.</summary>
        public const string NoChange = "no_change";
    }

    public void RecordWebhook(string result) =>
        _webhooks.Add(1, new KeyValuePair<string, object?>("result", result));

    public void Dispose() => _meter.Dispose();
}
