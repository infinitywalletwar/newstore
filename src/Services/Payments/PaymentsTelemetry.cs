using System.Diagnostics;

using NewStore.Payments.Payments;

namespace NewStore.Payments;

/// <summary>
/// Payments' <see cref="ActivitySource"/>. The name starts with <c>NewStore.</c>, so <c>AddServiceDefaults</c> collects it.
/// </summary>
public static class PaymentsTelemetry
{
    public static readonly ActivitySource Source = new("NewStore.Payments");

    /// <summary>
    /// The span that continues the Pay click's trace when the provider calls back. Null when the attempt has no stored trace,
    /// when it does not parse, or when nothing listens.
    /// </summary>
    /// <remarks>
    /// The buyer paid on the provider's page, which carries no trace of ours, so the webhook arrives in a trace of its own. The
    /// span takes the trace stored with the attempt as its parent, so the purchase stays one trace, and links to the webhook's
    /// request, so that trace can still be found from here (ADR 0026).
    /// </remarks>
    public static Activity? StartCallback(PaymentAttempt attempt, Activity? webhookRequest)
    {
        ArgumentNullException.ThrowIfNull(attempt);

        // An attempt from before the column existed, or a damaged value: the webhook stays in its own trace, as before.
        if (!ActivityContext.TryParse(attempt.TraceParent, null, out var payClick))
        {
            return null;
        }

        // Links can only be given at the start; they cannot be added to a running activity.
        ActivityLink[] links = webhookRequest is null ? [] : [new ActivityLink(webhookRequest.Context)];
        var activity = Source.StartActivity("payment callback", ActivityKind.Internal, payClick, links: links);
        activity?.SetTag("order.id", attempt.OrderId.ToString());
        activity?.SetTag("payment.id", attempt.Id.ToString());
        return activity;
    }
}
