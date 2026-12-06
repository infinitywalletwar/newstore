# Sprint 6

**Dates:** 2026-12-07 to 2026-12-20

**Goal:** Phase 4: one purchase shows as a single trace through every service in Grafana. In CI, a new buyer buys a DVD at `https://localhost:8443`, and the browser test finds that purchase's trace through Grafana with spans from Nginx, the gateway, Orders, Inventory, Payments, FakePay, Media and Delivery; on the Mac, the owner opens the same trace from the checkout dashboard and watches consumer lag rise and fall on the Kafka dashboard.

Sprint 5 reached its goal ahead of its end date, as Sprints 3 and 4 did, so this sprint starts on 2026-12-07. Sprint 5's review and retro, with the Phase 3 mock interview, go in [`sprint-05.md`](sprint-05.md).

## Plan

The tasks of [the Phase 4 plan](../plans/2026-12-06-phase-4-front-door.md), in four waves. A wave starts when the previous one has merged; up to three tasks run at once, and at most one of them starts the Compose stack on the Mac.

| Wave | Issue | Task | Starts the stack |
|---|---|---|---|
| A | to be created | 1 The gateway behind a proxy | no |
| A | to be created | 2 The telemetry stores and Grafana | yes |
| A | to be created | 3 One purchase, one trace | no |
| B | to be created | 4 Nginx, the front door | yes |
| B | to be created | 5 Rate limiting | no |
| B | to be created | 6 Metrics for the checkout and messaging | no |
| C | to be created | 7 Consumer lag and the dashboards | yes |
| D | to be created | 8 Phase 4 done | yes |

The Stage 4 roadmap topics (reverse proxy and API gateway, rate limiting, OpenTelemetry across async boundaries, metrics, logs and Grafana) are written in parallel with wave A, so they can be read before each task's review. Caching with HybridCache was written for Phase 1a.

## Review

## Retro

### What I learned

### What was hard

### Open questions

### What the sprint built (Claude)

### How the agent worked (Claude)
