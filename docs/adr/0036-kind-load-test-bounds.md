# 0036. kind runs a lighter last-copy load under CI's bounds

## Status

Accepted (the owner, 2026-12-21). The load's numbers are measured on AMD runners; on the Intel Xeon 6975P-C runner the burst still collapses (open).

## Date

2026-12-21

## Context

`tests/load/last-copy.js` has two jobs: the burst (1,000 buyers for the last 10 copies) proves the last copy is sold once; the steady load (up to 300 buys a second) holds a latency rule. On the Mac's Compose stack the rule is 1 s; CI's `compose-smoke` uses `P99_MS=3500` and `BURST_P99_MS=8000`, and every arrival must start (`dropped_iterations` 0). The Phase 5 plan started kind's `kind-smoke` at the same bounds and asked for kind's own bounds, from three runs, if kind missed them (its answer 2). The correctness thresholds never change.

On kind one GitHub runner (`ubuntu-24.04`, 4 CPUs) hosts the whole cluster: three nodes and about 40 pods (Postgres, Kafka, Keycloak, the observability stack, two copies of each service), and k6 itself. With the full load it misses the bounds.

## What the full load measured on kind (GitHub's runners; never the Mac)

Runs that passed every correctness threshold (10 copies, every other buyer sold out, no failed request, numbers 1 to 10 in both editions; Postgres's own count agreed in run 50707314995):

| Run | Runner CPU | Where k6 ran | burst p99 | steady p99 | dropped (of about 5,325) |
|---|---|---|---|---|---|
| 50060905130 A | AMD EPYC 9V74 | the Job | 8.79 s | 5.11 s | 2,349 |
| 50060905130 C | AMD EPYC 9V74 | the runner, through the front door | 6.84 s | 5.46 s | 2,256 |
| 50707314995 job-1 | AMD EPYC 9V74 | the Job | 6.28 s | 6.09 s | 1,725 |
| 50707314995 job-2 | AMD EPYC 9V74 | the Job | 5.51 s | 5.22 s | 1,367 |
| 50707314995 host-1 | AMD EPYC 9V74 | the runner, through the front door | 6.25 s | 4.55 s | 1,524 |
| 50714592234 | AMD EPYC 9V74 | the Job | 5.90 s | 5.85 s | 1,738 |
| 50757207986 | AMD EPYC 7763 | the Job | 11.52 s | 11.59 s | 3,459 |
| 50763123824 | AMD EPYC 9V45 | the Job | 7.40 s | 5.67 s | 2,352 |

On the Intel Xeon 6975P-C runners the Job's burst collapsed in 6 of 6 runs (50039001678, 50699295946): reserves waited until k6's 60 s timeout, and correctness failed. The successful requests' `http_req_duration` reached 56 s, and that metric "is equal to `http_req_sending + http_req_waiting + http_req_receiving`" ([k6 metrics reference](https://grafana.com/docs/k6/latest/using-k6/metrics/reference/)), so the time was spent waiting for the answer, not in DNS or connecting; every failure's text was `request timeout`.

**Why it is slow: the runner's CPU, then Postgres's WAL, then the pools.** During the full load `vmstat` read 0 % idle with 58 to 98 runnable threads on 4 CPUs. In Postgres the busiest second had up to 20 sessions of orders and of inventory waiting on `LWLock:WALWrite` (a commit waiting for the WAL to reach the disk), while waits on the edition's row lock reached 4, the longest 0.2 s. Every Orders and Inventory pod held all 10 of its pooled connections. No Polly retry fired, Kestrel queued no connection, the thread pool's queue stayed at 0 to 2, and server-side durations stayed under 7.5 s (run 50707314995).

## Decision

**kind runs a lighter load; the bounds stay CI's.** `deploy/kind/k6-job.yaml` sets `BUYERS=500` (the burst: 500 buyers for 10 copies) and `STEADY_RATE=100` (100 buys a second, 200 VUs), with `P99_MS=3500`, `BURST_P99_MS=8000` and no dropped arrival. `last-copy.js` reads both (defaults 1,000 and 300), so Compose and the Mac run the full load unchanged, and the full load stays their gate. Every correctness threshold is the same; `sold_out` expects every buyer but the 10 winners (990 by default, 490 on kind).

- **The steady rate is a third.** The steady load misses its bound because of its rate: 300 buys a second on a saturated 4-CPU runner. A third leaves CPU headroom and keeps the latency rule meaningful.
- **The burst is half.** The burst's size is its arrival rate: every buyer presses Buy at the same moment. 500 buyers for 10 copies keep the race real: 490 must lose cleanly, and the copy numbers must still be 1 to 10. Fewer buyers also means fewer sign-ins before it (Keycloak used up to 1.2 cores for them).

**Measured with the lighter load** (GitHub's runners):

| Run | Runner CPU | Buyers | Correct | burst p99 | steady p99 (100 a second) | dropped |
|---|---|---|---|---|---|---|
| 50795608627 job-1 | AMD EPYC 9V45 | 250 | yes | 1.71 s | 59 ms | 0 |
| 50795608627 job-2 | AMD EPYC 9V45 | 250 | yes | 1.70 s | 62 ms | 0 |
| 50795608627 job-3 | AMD EPYC 9V45 | 500 | yes | 1.96 s | 49 ms | 0 |
| 50786688077 runs 1–3 | Intel Xeon 6975P-C | 500 | **no** | 60 s | 19–38 ms | 0 |

On the AMD runner the lighter load meets CI's bounds with room: the burst's p99 under 2 s against 8 s, the steady load's under 0.1 s against 3.5 s. **On the Intel Xeon 6975P-C runner the burst still collapses** at half its size, as the full load did in 6 of 6 earlier runs there: reserves waited until k6's 60 s timeout, and in one run 498 buys got a 5xx at about 37 s, when Orders' calls to Inventory hit the 30 s total timeout of its resilience pipeline. The steady load is easy on that runner too, so the collapse belongs to the burst, and the delay is behind Orders. Its mechanism is not measured: the two runs with the diagnosis landed on AMD runners. **Open.**

## Alternatives considered

- **Keep the full load and loosen the bounds.** From the eight runs above: steady p99 15 s, burst p99 15 s and up to 4,600 of about 5,325 arrivals not started (each the worst plus about a third). Rejected by the owner: at 4,600 dropped arrivals the bound hardly checks the steady load, and 15 s is no latency rule.
- **Correctness only on kind** (no latency bound): the gate would still prove the last copy, but a gross slowdown would pass unseen.
- **`synchronous_commit = off` for kind's Postgres.** Commits would stop waiting for the WAL flush. "The risk that is taken by using asynchronous commit is of data loss, not data corruption", within "three times `wal_writer_delay`" ([Asynchronous Commit](https://www.postgresql.org/docs/current/wal-async-commit.html)); a crash could lose a confirmed sale, which the test exists to protect.
- **Wider pools for Orders and Inventory.** The sessions wait on the WAL, not on a connection; and the connection budget is at 246 of 250 at the autoscalers' maximum (ADR 0002).
- **A larger runner.** More CPUs would carry the full load; GitHub's larger runners cost money and need a runner label.

## Consequences

- The full load (1,000 buyers, 300 buys a second, 1 s on the Mac, 3.5 s and 8 s in CI) is still proved on Compose; kind proves the last copy with two copies of each service, the Kubernetes path and the autoscalers under a lighter load.
- A change that makes the stack much slower still fails kind's gate, by the same bounds as Compose's CI.
- If a later runner is slower again, the lever is the load (`BUYERS`, `STEADY_RATE`), not the bounds.
