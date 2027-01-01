---
paths:
  - "/src/Services/**/*.cs"
  - "/src/Shared/Messaging/**"
  - "/src/Shared/Contracts/**"
  - "/src/Shared/ServiceDefaults/HealthChecks/**"
  - "/tests/Messaging.Tests/**"
---

# Kafka messages: events and streams

The rules for anything that publishes or consumes a Kafka message, and for the readiness checks around it.
`AGENTS.md` has the rule above them: publish every event through the transactional outbox, and make every consumer
idempotent.

## Events (`NewStore.Messaging`, ADR 0008)

- **Publish.** Call `IOutbox.Enqueue(event, topic, key)` in the same unit of work as the business change, then
  `SaveChangesAsync`. The key is the aggregate's id.
- Never produce an event to Kafka directly. The one exception is a stream (below).
- **Consume.** Write an `IIntegrationEventHandler<TEvent>` and register it with
  `AddMessaging<TContext>(m => m.AddHandler<TEvent, THandler>("topic"))`.
- The handler needs no idempotency code: it runs inside the inbox transaction, once per message id, and its writes
  commit with the inbox row.
- **The model.** The context's model calls `modelBuilder.AddOutbox()` and `modelBuilder.AddInbox()`, and the
  service's migration creates `outbox_messages` and `inbox_messages`. `AddTopic` creates topics at startup.
- **Contracts.** An event that another service consumes is a record in `NewStore.Contracts`
  (`src/Shared/Contracts/<Producer>/`), because the consumer picks the class by the CLR full name in the `type`
  header. The record holds its topic name and partition count as constants, and both ends declare the topic with
  them.
- **A shared topic.** When several events share a topic, its name and partition count live in one static class named
  for the producer (`PaymentEvents`, `OrderEvents`), and the key is the aggregate's id. An event that has a topic to
  itself keeps the constants on the record, as `EditionSnapshot` does.
- **Ignored types.** A consumer of a shared topic declares each event type on it that it doesn't handle with
  `m.AddIgnoredType<TEvent>(topic)`, as Payments does for `ShipmentRequested` and Delivery for `RefundRequested`.
  A declared type is skipped without a warning; a type nobody declared still logs a Warning, because it may be a
  contract the consumer should know.
- **Cleanup.** `MessagingCleanupService` deletes published outbox rows one day after publishing and inbox rows after
  seven days (`Messaging:OutboxRetention`, `Messaging:InboxRetention`). A consumer that replays older messages raises
  the inbox retention first, or they are handled again.

## A handler that calls another service

- It lets `HttpRequestException` and timeouts propagate, or throws `TransientFailureException`.
- The consumer retries those without a limit, except an `HttpRequestException` with a 4xx status other than 408 and
  429, which is permanent.
- Any other exception is dead-lettered after `MaxHandlerAttempts`.
- A client behind a resilience pipeline converts Polly's `ExecutionRejectedException` (an open circuit, a timeout or
  a rate-limiter rejection) to `TransientFailureException`.

## Readiness

- Kafka is in no readiness check, with one exception: `topics` is Unhealthy until `TopicCreator` has made the topics
  once (a latch, like the warm-up).
- `TopicCreator` runs in the background, so the host starts and `/health/live` answers without Kafka.
- The cost: a pod that starts during a Kafka outage stays unready and serves nothing until Kafka is back, while a
  pod that is already ready stays ready through an outage and keeps serving reads.
- Everything that produces (the relay, `IStreamProducer`) and every consumer waits for the topics.
- The relay's `outbox-relay` check fails only when the relay's loop stalls, never because Kafka is down
  (`OutboxRelayHealthCheck`). It is tagged `live`, and `/health/ready` runs only the checks without that tag
  (`MapDefaultEndpoints` gives it a predicate, because without one the middleware
  ["runs all registered health checks"](https://learn.microsoft.com/aspnet/core/host-and-deploy/health-checks#filter-health-checks)),
  so a stalled relay fails liveness only: the pod keeps serving until the kubelet restarts it (ADR 0034, the note of
  2026-12-31).
- A service that is slow on its first request (OpenID keys, its own token, connections) calls `AddReadinessWarmUp`:
  `/health/ready` is unhealthy until the warm-up has worked once, and after that readiness no longer depends on it.
  Orders does this. `WarmUp:Enabled=false` turns it off in a test.

## Streams (`NewStore.Messaging`, ADR 0022)

- A stream is a high-frequency message that the next one replaces and that its producer can make again from its own
  state, such as the courier's positions on `delivery.positions`. Everything else is an event and goes through the
  outbox.
- A new stream needs its own decision record that says why losing one message is harmless.
- **Produce.** Call `IStreamProducer.ProduceAsync(topic, key, message, ct)`. It awaits Kafka's acknowledgement (the
  idempotent producer, `acks=all`) and throws when there is none.
- Work that must not be lost, such as the courier's last position, is marked done only after that acknowledgement.
- **Consume.** Write an `IStreamHandler<TMessage>` and register it with
  `m.AddStreamHandler<TMessage, THandler>(topic)`.
- The handler gets batches of up to `Messaging:StreamBatchSize` (200) messages or `Messaging:StreamBatchWindow`
  (200 ms), in a consumer group of its own, `<ClientId>.<topic>`, with no inbox and no dead-letter topic.
- Offsets are committed after the handler returns, a batch that throws is retried without a limit, and a message
  that can't be read is skipped.
- So a stream handler is idempotent by a natural key (Delivery's: `ON CONFLICT DO NOTHING` on `(shipment_id, seq)`,
  and `WHERE last_seq < @seq`), and it never throws because of one bad message: it drops it and logs it.
- A stream's record lives in the service that produces and consumes it, with its topic and partition constants, as
  `CourierPosition` does in Delivery. It moves to `NewStore.Contracts` when another service consumes it.
