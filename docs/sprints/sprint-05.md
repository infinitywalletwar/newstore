# Sprint 5

**Dates:** 2026-11-25 to 2026-12-08

**Goal:** Phase 3: buying a DVD shows the courier moving live until Delivered, including with two Delivery instances. In CI, a new buyer buys the DVD edition with a pin and watches the courier reach Delivered, and the two-host test proves that a position consumed by one instance reaches a browser on the other; on the Mac, the map keeps moving after `docker compose stop delivery`.

Sprint 4 reached its goal ahead of its end date, as Sprint 3 did, so this sprint starts on 2026-11-25. Sprint 4's review and retro, with the Phase 2 mock interview, go in [`sprint-04.md`](sprint-04.md).

## Plan

The tasks of [the Phase 3 plan](../plans/2026-11-24-phase-3-delivery.md), in four waves. A wave starts when the previous one has merged; up to three tasks run at once.

| Wave | Issue | Task |
|---|---|---|
| A | #155 | 1 Messaging streams |
| A | #156 | 2 Orders: the delivery address and `ShipmentRequested` |
| B | #157 | 3 The Delivery service |
| C | #158 | 4 The courier |
| C | #159 | 5 Live tracking |
| C | #160 | 6 The web app |
| D | #161 | 7 Phase 3 done |

The Stage 3 roadmap topics (real-time and SignalR, scaling SignalR, high-frequency events) are written, so they can be read before wave A.

## Review

The goal is reached, in CI and on the Mac. All seven tasks merged between 2026-11-25 and 2026-12-05:

- CI's `e2e` job (`tests/e2e/delivery.spec.ts`, run against the `compose.e2e.yaml` overlay) signs up a new buyer, buys the DVD edition with a pin on the map and watches the courier reach Delivered. The first green run took 37.6 s, with no retry.
- Delivery's two-host test proves that a position consumed by one instance reaches a browser connected to the other, through the Redis backplane.
- On 2026-12-06 the owner ran the check on the Mac: the courier moved live, and after `docker compose stop delivery` mid-trip the map kept moving.

So Phase 3 is done.

How a paid order becomes a courier moving on the buyer's map:

```mermaid
sequenceDiagram
    participant O as Orders
    participant K as Kafka
    participant D1 as Delivery 1
    participant D2 as Delivery 2
    participant R as Redis
    participant G as Gateway (BFF)
    participant B as Browser
    O--)K: ShipmentRequested, through the outbox
    K--)D1: a shipment, ON CONFLICT DO NOTHING
    Note over D1,D2: the courier claims a trip (FOR UPDATE SKIP LOCKED, a lease)
    D2--)K: each position, straight to the stream (no outbox)
    K--)D1: a batch of positions
    Note over D1: insert ON CONFLICT (shipment_id, seq) DO NOTHING, last_seq only grows, commit after the batch
    D1->>R: push to the shipment's group
    R->>D2: the backplane
    B->>G: WebSocket upgrade (cookie, Origin checked)
    G->>D2: round robin, Bearer from the session
    B->>D2: Track(shipment): a snapshot from the database
    D2-->>B: positions, applied only if seq is higher
```

An order goes to Delivery through the outbox, because losing it would lose a parcel. A position goes straight to a Kafka stream, because the next one replaces it a second later (ADR 0022). Delivery consumes positions in batches and stores them idempotently by `(shipment_id, seq)`. Any instance can then push a position to any browser, because SignalR's groups go through Redis. The gateway proxies WebSockets with `skipNegotiation`, so there are no sticky sessions, and it checks `Origin` on the upgrade instead of `X-CSRF` (ADR 0023). After a reconnect the browser calls `Track` again, gets a snapshot, and drops anything with a lower `seq`. A courier is a lease: if one stops, another takes the trip over and its `seq` repeats, which the stores ignore.

The Phase 3 mock interview ran on 2026-12-05 and 2026-12-06, as round 13 (`roadmap/mock-interviews-log.md`):

| Question | Result |
|---|---|
| Q1. A WebSocket opened from another site while signed in by cookie, and the REST defence, re-asked from rounds 10 and 11 | Half on each part. CORS doesn't apply to WebSockets ✓; the `Origin` check and the `X-CSRF` header weren't named. |
| Q2. A browser on Delivery A, a position read by Delivery B, then Redis goes down | Didn't know. |
| Q3. Why there are no sticky sessions, and what long polling without `skipNegotiation` breaks | Didn't know. |
| Q4. A reconnect to the other instance that missed `seq` 41 to 45 | Skipped. |
| Q5. Why an order goes through the outbox and a position doesn't, and a repeated position | Why ✓. The idempotency key has to be deterministic, `(shipment_id, seq)`; the guard `last_seq < seq` that stops a status going back wasn't named. |

Between Q1 and Q4 the round turned into a long session on SameSite, CSRF, CORS and service-to-service tokens, with a cheat sheet. The next round re-asks Q2, Q3, Q5's second half and the `X-CSRF` header.

## Retro

The owner skipped their part of this retro on 2026-12-06.

### What the sprint built (Claude)

The phase took from 2026-11-25 to 2026-12-05, and the owner's check on the Mac came on 2026-12-06. Then came a round of fixes after Dependabot's merges. CI on `main` is green after the last merge (0935d3e).

| Pull request | Issue | What |
|---|---|---|
| #162 | | The Phase 3 plan, with its decisions in the README and AGENTS.md |
| #164 | #155 | Wave A, Task 1: messaging streams, consumed in batches without the inbox, ADR 0022 |
| #163 | #156 | Wave A, Task 2: Orders' delivery address and `ShipmentRequested` |
| #169 | #157 | Wave B, Task 3: the Delivery service, its shipments and their API |
| #171 | #158 | Wave C, Task 4: the courier, a leased trip that produces each position to Kafka |
| #172 | #159 | Wave C, Task 5: live tracking: the SignalR hub, the Redis backplane, round robin in the gateway, CSRF by `Origin`, ADR 0023 |
| #170 | #160 | Wave C, Task 6: the web app's checkout pin and live tracking page |
| #177 | #161, #10, #15–#17 | Wave D, Task 7: Phase 3 done, with the browser test and the final review's fixes |
| #168, #178 | | Dependabot holds Npgsql and EF Core majors until .NET 11, and PostgreSQL majors |
| #182 | | `xunit.v3` 4.0.4, which fixed `main` after #181 |
| #183 | | A courier takeover test that failed when a claim met a locked row |
| #165, #173–#176, #179–#181 | | Dependabot: PostgreSQL 19.0, Redis 8.12, the OTel collector 0.166, Floci 2.6, setup-node 7.2 and minor packages |

Still open: #152 (three flaky tests from Phase 2), #110 (Phase 1b follow-ups), #102 (CI's load-test latency) and #92 (.NET 11).

### How the agent worked (Claude)

**Cost:** the ledger recorded about 2.5M tokens, from the pre-flight scan to the final review. Some agents' lines are missing: three task reviews, Task 5's fix round and Task 7. So the real total is higher. The biggest single agent was Task 5, the live tracking, at more than 400k tokens.

**What the reviews caught before merge:**

- The plan said that a shipment's pickup time came from the batch's newest position. A catch-up batch would then set pickup to a later time, even to the time of delivery. It now comes from the earliest position past Preparing, in the same transaction (Task 5).
- The tracking page leaked its connection after the page closed, and a `not-found` from the hub kept retrying forever (Task 6).
- A test named for "the seq repeats after a takeover" didn't show a repeat. It was renamed, and a real repeat test was added (Task 4).
- The final review found that the tracking page gave up on any error that wasn't a 404. A 502 comes for about 10 s after an instance stops, so the page gave up during exactly the owner's check. It also found that a 401 on the hub's upgrade looped "Reconnecting…" forever. Both were fixed in #177 before the check.

**What failed after merge, and why CI didn't catch it:**

- **PostgreSQL 19 refused the Mac's data directory (#174).** A new major can't open the old major's files. CI starts with empty volumes every run, so it passed. The owner ran `down -v` once, and #178 holds PostgreSQL majors in Dependabot from now on.
- **`main` went red after #181.** That PR updated `xunit.v3`'s other packages to 4.0.4 but left `xunit.v3` itself at 4.0.3 (NU1608). Its `build-test` was red, and it was merged anyway. #182 fixed it.
- **A courier test failed once on `main` (2026-12-06).** A claim uses `FOR UPDATE SKIP LOCKED`, and the app's own stream handler locks a shipment's row while it stores that trip's positions. So one tick can find nothing, as a real courier's tick can. The test now ticks again at the same clock time until the claim lands. A forced 300 ms lock made the old test fail every time and the new one pass (#183).

**The main session's own mistakes:**

- **The first two fixes for the courier test were wrong.** One waited for a stored `seq` and timed out when the whole class ran. The other waited for the trip to be held and missed a takeover that finishes in the same tick. Both were caught locally, before a push.
- **Wave C's agents pushed the Mac's memory to its limit.** OrbStack's VM was killed once, and the owner's other containers restarted. Task 7 then didn't start the stack on the Mac.
