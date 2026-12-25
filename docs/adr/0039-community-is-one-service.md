# 0039. Community is one service, and it is never in the money path

## Status

Accepted

## Date

2026-12-25

## Context

Phase 8 adds what a viewer does besides watching and buying: reactions, subscriptions and views in stage 8a, then comments, reviews, a watch history and notifications. That data is written often (a view per play, a like per click), read on every video page, and worth little on its own: a page without a like count is still a page where a viewer can watch and buy. Goal 7 of the phase asks to show exactly that, a page that degrades when the social part is down.

Two limits shape the answer. On the cluster, `newstore`'s quota is 5,120 MiB of memory requests, and the pods at rest ask for 4,000 of it, which leaves 1,120 MiB of headroom (`deploy/helm/platform/values.yaml`, ADR 0035). In Compose, before Community, the containers that run added up to 11,840 MiB of limits (`compose.yaml`), against the rule's 12 GB (AGENTS.md, "Local stack"), which the Phase 8a plan reads as 12 GiB, 12,288 MiB.

## Decision

1. **One new service, Community,** with its own database `community` and the shared Redis. It is built from Catalog's template: PostgreSQL with the outbox and the inbox (ADR 0008), Kafka, `AddNewStoreAuth` with the audience `community`, and the readiness checks. Redis is a Degraded check, never an Unhealthy one, so Community stays ready without it. Inside the service the code is split by feature folder (Reactions, Subscriptions, Views, and later Comments, Reviews, Notifications), so that cutting one part out into a service of its own later is a move, not a rewrite.
2. **What Community may be asked:** the browser's social reads and writes, through the gateway, with the user's token (the realm's `gateway` client carries the audience `community`). Nothing else.
3. **What Community may never be:** a step of the reserve, pay or confirm path, or the callee of another service. Orders, Inventory, Payments and Delivery never learn that it exists, so a Community outage cannot fail a purchase.
4. **Community calls no service.** It learns what a video and a channel are from Catalog's snapshots (ADR 0042) and who owns which copy from Inventory's `CopyAssigned`, both through Kafka, and it tells Catalog the counts the same way. So it has no Keycloak client of its own, as Delivery has none.
5. **The accepted gap: copies sold more than 7 days before Community's first start may be unknown to it.** Only the last 7 days of a topic are certain to be there. Kafka deletes whole log files: `log.retention.hours` is "The number of hours to keep a log file before deleting it", default 168, and a log file is closed for the next one after `log.roll.hours`, "The maximum time before a new log segment is rolled out", default 168, or when it reaches `log.segment.bytes`, "The maximum size of a single log file", default 1 GiB ([Kafka, broker configs](https://kafka.apache.org/42/configuration/broker-configs/)). So a message older than 7 days may still be there, in a log file Kafka has not deleted yet, or may be gone. Neither `compose.yaml` nor the cluster's Kafka sets another value for any of the three. A new consumer group starts at the earliest message the topic still holds (`AutoOffsetReset.Earliest`, `src/Shared/Messaging/Kafka/KafkaConsumerService.cs`). Community may call no service, so it cannot ask Inventory for the ones Kafka no longer holds: those buyers' reviews carry no "bought a copy" mark, and a creator's "copies sold per day" starts on Community's first day. The totals, which come from Inventory, stay right. On a practice stack whose data is reset often this is accepted; the production answer would be a one-off export from Inventory into Community's database.

## Alternatives considered

| | A. Everything in Catalog | B. One new service, Community (chosen) | C. Three services: Engagement, Comments, Notifications |
|---|---|---|---|
| New pods on the cluster | 0 | 2 (one service, two copies) | 6 |
| Memory requests on the cluster | 0 | about 512 MiB (2 × 256 MiB, Catalog's size, `deploy/helm/services/catalog/values.yaml`), 768 with a third copy | about 1,536 MiB, more than the 1,120 MiB of headroom |
| Catalog's read path | gains write-heavy tables next to its cached reads | unchanged: it stores one small stats row per video | unchanged |
| Watching when the social part is down | Catalog is the social part, so they fail together | works; the counts are Catalog's stored copy | works |

- **A. Everything in Catalog.** The cheapest to build: no new pod, no new database, no new events. But the social part's failure becomes Catalog's: a burst of likes would share Catalog's database and connection pool with every catalog read, and goal 7, a page that degrades, cannot be shown at all.
- **C. Three services.** Each part could fail and scale on its own, but six pods ask for about 1,536 MiB of requests, more than the cluster's 1,120 MiB of headroom, and in Compose three containers at even 256 MiB each would take the limits past 12 GiB (11,840 + 768 = 12,608 MiB). It would also add fan-out between three owners, which 8a's features do not need.

## Consequences

- Watching and buying work with Community stopped: the gateway's other routes and the services on the money path do not depend on it, and a video card shows the last counts Catalog stored. Phase 8a's plan proves it by running the four existing browser specs with Community stopped.
- One more database, role and container. The role needs a fresh PostgreSQL volume on a stack from before this change (`docker compose down -v` once; AGENTS.md, "Commands"). Its pools add 22 to Compose's connection ceiling (20 for requests and 2 for readiness, ADR 0002): ten containers with a database × 22 = 220, where nine × 22 = 198 already stood against `max_connections=200`, of which PostgreSQL keeps 3 for superusers ([Connection Settings, `superuser_reserved_connections`](https://www.postgresql.org/docs/current/runtime-config-connection.html#GUC-SUPERUSER-RESERVED-CONNECTIONS)). The owner raised Compose's `max_connections` to 250 on 2026-12-25, the value the cluster's Postgres runs with (`deploy/helm/platform/values.yaml`, `maxConnections: 250`): 220 of the 247 the roles may use. It costs shared memory ("Increasing its value leads to higher allocation of those resources, including shared memory", [`max_connections`](https://www.postgresql.org/docs/current/runtime-config-connection.html#GUC-MAX-CONNECTIONS)), inside postgres's unchanged 512 MiB limit. With 250 configured, postgres read 132.6 MiB of it (25.90 %) in one sample at rest, before the load test, in `compose-smoke` of run 51826245960 at `e0c6250`. That is not the cost of the 50 slots: the reading with 200 (129.7 MiB) came from another run on another runner, and between the two runs Kafka, whose image and settings did not change, moved from 445 to 417.1 MiB. No peak under load was measured.
- In Compose, Community's limit is 256 MiB, the owner's choice of 2026-12-25 from a measurement (76.71 MiB at rest in `compose-smoke` of run 51776254594), which takes the running limits to 12,096 of 12,288 MiB. On the cluster, its chart, its two copies and its share of the quota and of PostgreSQL's connections are measured and chosen in their own change.
- Community is allowed to be down; the web app turns a social control off when its call fails. A feature that would need Community for a purchase, or that would need Community to call another service, does not fit this decision and needs a new one.
- The gap above stays until someone needs the older copies; then the export is a script, not a call.
