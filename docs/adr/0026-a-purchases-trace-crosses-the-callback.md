# 0026. A purchase's trace crosses the provider's callback

## Status

Accepted

## Date

2026-12-06

## Context

Phase 4's done-when asks that one purchase show as a single trace through every service in Grafana. Before this change a purchase made three traces:

1. **The Pay click.** `POST /orders/{id}/pay` runs through the gateway, Orders, Inventory's hold, Payments' create and FakePay's session in one trace, because each HTTP call carries `traceparent`.
2. **The provider's webhook.** The buyer then pays on FakePay's page, which carries no trace of ours. When FakePay calls `POST /webhooks/fakepay`, the request arrives in a new trace (or in FakePay's own), and `PaymentSucceeded` is enqueued inside it. The outbox keeps the trace of the request that enqueued an event and the relay and the consumer continue it (ADR 0008), so everything after the webhook (the saga, Inventory's confirm, `CopyAssigned`, Media, `ShipmentRequested`, Delivery) joins that second trace, not the first.
3. **The Buy click.** `POST /orders` is a separate request of the same person, minutes earlier.

The outbox already solves the same problem across Kafka: it stores the W3C `traceparent` with the row and the relay starts its span from it. The gap the outbox cannot cross is the buyer's visit to the provider's page.

What "one purchase" and "every service" mean is fixed by the plan's Global Constraints: one purchase is the Pay click and what it causes; the services of its trace are `nginx`, `gateway`, `orders`, `inventory`, `payments`, `fakepay`, `media`, and `delivery` for a DVD. Catalog is not one of them: its copy of "copies left" comes from Inventory's periodic snapshot sweep, which no request causes.

## Decision

- **Store the Pay click's `traceparent` with the payment attempt.** `PaymentAttempt.TraceParent` (`trace_parent`, `varchar(55)`, nullable; a W3C `traceparent` is `version "-" trace-id "-" parent-id "-" trace-flags`, 2 + 32 + 16 + 2 hex characters and three dashes, [Trace Context, traceparent Header Field Values](https://www.w3.org/TR/trace-context/#traceparent-header-field-values)). `PaymentService.CreateAsync` writes `Activity.Current.Id` when its format is W3C, as `Outbox.Enqueue` does, in the same `INSERT … ON CONFLICT DO NOTHING` that decides which call creates the attempt; a repeated create keeps the first value.
- **Continue it at the callback, as the parent.** `WebhookEndpoint.HandleAsync` starts `payment callback` (`PaymentsTelemetry.StartCallback`, source `NewStore.Payments`, `ActivityKind.Internal`) right after it finds the attempt, with the parsed stored value as the parent context, and ends it after the commit. The guarded status move, the outbox row and the commit run inside it, so `PaymentSucceeded` or `PaymentFailed` stores the callback span's `traceparent`, and the relay and every consumer after it stay in the Pay click's trace.
- **Link to the webhook's request.** The span carries one `ActivityLink` to the webhook request's activity, so the provider's own trace can still be found from the purchase. OpenTelemetry describes links for this shape: "Links exist so that you can associate one span with one or more spans, implying a causal relationship", with the example of an operation that "is queued to be executed" whose "execution is asynchronous" ([OpenTelemetry, Traces, Span Links](https://opentelemetry.io/docs/concepts/signals/traces/#span-links)). .NET takes links only when the activity starts: "links must be added during `StartActivity()` and are immutable afterwards" ([Adding distributed tracing instrumentation, Optional: Links](https://learn.microsoft.com/dotnet/core/diagnostics/distributed-tracing-instrumentation-walkthroughs#optional-links)).
- **Fall back to today's behaviour.** A duplicate webhook and an unknown session return before the span starts. An attempt with no stored value (made before this change) or a value that does not parse (`ActivityContext.TryParse` returns false) gets no callback span, and the webhook's work stays in the webhook's own trace.
- **The order id on every span of a purchase.** `order.id` goes on the request spans of `POST /orders` and `POST /orders/{id}/pay`, on `payment callback`, and on the `process` span of each of Orders' three saga handlers, so the Buy click's trace and the Pay click's trace are found from one order.

## Alternatives considered

- **The provider sends our `traceparent` back.** FakePay is ours, so it could echo a header. Stripe has a place for it too: metadata set on a Checkout Session comes back in `checkout.session.completed` ("When Stripe sends an Event to your webhook endpoint, it includes the corresponding object and any metadata the object contains", [Stripe, Metadata, Events and webhook endpoints](https://docs.stripe.com/metadata#events-and-webhook-endpoints)). It lost because it puts our tracing into each provider's contract: every provider needs its own field and its own reading of it, and FakePay's API changes for a concern of Payments'. The attempt row is already ours, already looked up by every webhook, and works with any provider.
- **A link only, no parent.** The callback would start its own trace (the webhook's) and link to the Pay click. That is the more literal reading of OpenTelemetry's example, but the purchase would still be two traces in Tempo, and the done-when asks for one. The link is kept, the other way round.
- **Join the Buy click too.** The Pay click could continue the Buy click's trace by storing a `traceparent` on the order. Two requests of one person, minutes apart, are two units of work; stretching one trace over them makes it longer still and joins work that one click did not cause. The `order.id` tag on both request spans finds the pair.
- **Trace Inventory's snapshot sweep into the purchase.** Catalog's "copies left" changes because of the purchase, but the sweep that publishes it runs on a timer and batches every edition that changed. Giving a batch one purchase's parent would hang the other purchases' changes under the wrong trace. Catalog stays out of "every service".

## Consequences

- A trace can stay open as long as the payment session: `Payments:SessionLifetime` is 30 minutes by default and may be up to 24 hours. A trace view shows the callback span long after its parent ended, with a gap between them; the gap is the time the buyer spent on the provider's page.
- A trace id (a random value with no meaning outside our telemetry) sits in Payments' database, as one already sits in every outbox row. It is not personal data by itself, but it joins the payment to the buyer's requests in Tempo.
- The webhook's own trace now holds only the request span and its database calls; the work it caused is in the purchase's trace, one link away.
- A rule for later code (in `AGENTS.md`): a trace that must survive a wait is continued from a stored `traceparent`, and the span that continues it links to the request that woke it.
