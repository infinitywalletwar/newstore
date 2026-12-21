# 0036. kind's own load-test bounds

## Status

Proposed: the numbers wait for the owner's word (the Phase 5 plan's answer 2).

## Date

2026-12-21

## Context

`tests/load/last-copy.js` has two jobs: the burst (1,000 buyers for the last 10 copies) proves the last copy is sold once; the steady load (up to 300 buys a second) holds a latency rule. On the Mac's Compose stack the rule is 1 s; CI's `compose-smoke` uses `P99_MS=3500` and `BURST_P99_MS=8000`, and every run must start every arrival (`dropped_iterations` 0). The Phase 5 plan started kind's `kind-smoke` at the same bounds and said: if kind misses them, measure three runs and give kind bounds of its own, with an ADR; the correctness thresholds never change.

On kind the whole system runs on one 4-CPU GitHub runner: three nodes, Postgres, Kafka, Keycloak, the observability stack, two copies of each service and k6 itself. It misses the bounds.

## The measurements (GitHub's runner, `ubuntu-24.04`, 4 CPUs; never the Mac)

Runs on the AMD runners (EPYC 9V74; EPYC 7763 and EPYC 9V45 in the last two rows), every correctness threshold passed (10 copies, 990 sold out, no failed request, numbers 1 to 10 in both editions, which Postgres's own count confirmed in run 50707314995):

| Run | Where k6 ran | burst reserve p99 | steady reserve p99 | dropped arrivals (of about 5,325) |
|---|---|---|---|---|
| 50060905130 A | the Job | 8.79 s | 5.11 s | 2,349 |
| 50060905130 C | the runner, through the front door | 6.84 s | 5.46 s | 2,256 |
| 50707314995 job-1 | the Job | 6.28 s | 6.09 s | 1,725 |
| 50707314995 job-2 | the Job | 5.51 s | 5.22 s | 1,367 |
| 50707314995 host-1 | the runner, through the front door | 6.25 s | 4.55 s | 1,524 |
| 50714592234 | the Job (the gate's own step) | 5.90 s | 5.85 s | 1,738 |
| 50757207986 | the Job (the gate's own step; AMD EPYC 7763) | 11.52 s | 11.59 s | 3,459 |
| 50763123824 | the Job (the gate's own step; AMD EPYC 9V45) | 7.40 s | 5.67 s | 2,352 |

**Why it is slow: the runner's CPU, then Postgres's WAL, then the pools.** During the burst `vmstat` read 0 % idle with 58 to 98 runnable threads on 4 CPUs. In Postgres the busiest second had 19 sessions of orders and 16 to 20 of inventory waiting on `LWLock:WALWrite` (a commit waiting for the WAL to reach the disk), while waits on the edition's row lock reached 4, the longest 0.2 s. Every Orders and Inventory pod held all 10 of its pooled connections, and one Orders pod had up to 84 requests waiting for one. No Polly retry fired, Kestrel queued no connection, and the thread pool's queue stayed at 0 to 2. Server-side durations stayed under 7.5 s.

**A failure the bounds do not cover.** On the Intel Xeon 6975P-C runners the burst collapsed in 6 of 6 Job runs (runs 50039001678 and 50699295946): reserves waited until k6's 60 s timeout and the correctness thresholds failed. k6's `http_req_duration` of the requests that succeeded reached 56 s, and that metric "is equal to `http_req_sending + http_req_waiting + http_req_receiving`" ([k6 metrics reference](https://grafana.com/docs/k6/latest/using-k6/metrics/reference/)), so the time was spent after the connection was made, waiting for the answer, not in DNS or connecting; every failure's text was `request timeout`, none a dial or lookup error. The mechanism is not measured yet (Task 11's report). These bounds do not hide it: a collapsed run still fails on correctness.

## Decision (proposed)

kind's Job (`deploy/kind/k6-job.yaml`) sets its own bounds, each the worst of the seven runs before it plus about a third (the eighth, run 50763123824, passed them):

| Bound | Compose (Mac / CI) | kind, proposed | Worst measured |
|---|---|---|---|
| `P99_MS`, the steady reserve's p99 | 1,000 / 3,500 ms | 15,000 ms | 11,590 ms |
| `BURST_P99_MS`, the burst's p99 | 3,000 / 8,000 ms | 15,000 ms | 11,520 ms |
| `DROPPED_ITERATIONS_MAX`, arrivals not started | 0 / 0 | 4,600 | 3,459 |

The runner's model moves the numbers by half: the first six runs (EPYC 9V74) stayed under 6.1 s and 2,349; the seventh (EPYC 7763) reached 11.6 s and 3,459. **Read the last row honestly:** at 4,600 of about 5,325 arrivals, the bound hardly checks the steady load any more; on kind the gate then guards the last copy's correctness and gross regressions, not the latency. The alternative below (a lower steady rate on kind) keeps a meaningful latency bound and is the one I would choose; it needs a measurement first.

`last-copy.js` reads `DROPPED_ITERATIONS_MAX` (default 0), so Compose's runs keep `count==0` in effect. Every correctness threshold stays: `checks`, `copies_confirmed` 10, `sold_out` 990, `http_req_failed` 0, `server_errors` 0, `steady_vu_turns`.

## Alternatives considered

- **Keep Compose's CI bounds on kind.** Every run on the runner fails on latency, so the gate would say nothing.
- **`synchronous_commit = off` for kind's Postgres.** Commits would stop waiting for the WAL flush. Rejected: "The risk that is taken by using asynchronous commit is of data loss, not data corruption", within "three times `wal_writer_delay`" ([Asynchronous Commit](https://www.postgresql.org/docs/current/wal-async-commit.html)); a crash could lose a confirmed sale, which is what the test exists to protect.
- **Wider pools for Orders and Inventory.** The sessions wait on the WAL, not on a connection, so more connections would wait in the same place; and the connection budget is at 246 of 250 at the autoscalers' maximum (ADR 0002).
- **A lower steady rate on kind** (for example 100 or 150 buys a second, a `STEADY_RATE` the Job sets): it would likely serve every arrival and keep a tight `dropped_iterations`, but it changes what the steady load measures and is not measured yet (one TEMP run would do it).
- **A larger runner.** More CPUs would lift the saturation; GitHub's larger runners cost money and need a runner label.

## Consequences

- kind's gate guards against gross regressions and against a broken last copy; the latency rule itself stays on the Mac (1 s).
- dropped arrivals up to 3,000 of about 5,325 mean the steady load is not served in full on kind; the number says how far.
- A collapse on the Intel runners still fails the gate, by its correctness thresholds.
