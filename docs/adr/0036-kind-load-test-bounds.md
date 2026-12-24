# 0036. kind runs a lighter last-copy load under CI's bounds

## Status

Accepted (the owner, 2026-12-21), and amended the same day: kind's latency gate runs from k6 on the runner through the front door, and the in-cluster Job gates correctness only ("The split", below). The Intel Xeon 6975P-C runners turned out to be GitHub's AWS-hosted ones; the stall there is #261. Amended again the same day: on an AWS-hosted runner the Job does not block ("The Job on AWS-hosted runners", below). Amended on 2026-12-23: kind's burst is 250 buyers, the bounds unchanged ("kind's burst is 250 buyers", below). Amended again the same day: on kind the burst's p99 is printed and warns, and no longer fails the run ("kind's burst p99 is a warning", below); and on the slowest CPU model compose-smoke's latency bounds warn too ("The slowest runner warns", below). Amended on 2026-12-24: the same rule on kind's front door ("The same rule on kind", below).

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

**kind runs a lighter load; the bounds stay CI's.** `deploy/kind/k6-job.yaml` sets `BUYERS=500` (the burst: 500 buyers for 10 copies) and `STEADY_RATE=100` (100 buys a second, 200 VUs; since 2026-12-23 the front door's run has the 370 its bound needs and the Job keeps 200), with `P99_MS=3500`, `BURST_P99_MS=8000` and no dropped arrival. `last-copy.js` reads both (defaults 1,000 and 300), so Compose and the Mac run the full load unchanged, and the full load stays their gate. Every correctness threshold is the same; `sold_out` expects every buyer but the 10 winners (990 by default, 490 on kind). (Since 2026-12-23 `BUYERS=250`, so 240 on kind: "kind's burst is 250 buyers" below.)

- **The steady rate is a third.** The steady load misses its bound because of its rate: 300 buys a second on a saturated 4-CPU runner. A third leaves CPU headroom and keeps the latency rule meaningful.
- **The burst is half.** The burst's size is its arrival rate: every buyer presses Buy at the same moment. 500 buyers for 10 copies keep the race real: 490 must lose cleanly, and the copy numbers must still be 1 to 10. Fewer buyers also means fewer sign-ins before it (Keycloak used up to 1.2 cores for them). (Halved again on 2026-12-23, to 250: below.)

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
- **Correctness only on kind** (no latency bound anywhere on kind): the gate would still prove the last copy, but a gross slowdown would pass unseen. The split below keeps a latency bound, from the runner.
- **`synchronous_commit = off` for kind's Postgres.** Commits would stop waiting for the WAL flush. "The risk that is taken by using asynchronous commit is of data loss, not data corruption", within "three times `wal_writer_delay`" ([Asynchronous Commit](https://www.postgresql.org/docs/current/wal-async-commit.html)); a crash could lose a confirmed sale, which the test exists to protect.
- **Wider pools for Orders and Inventory.** The sessions wait on the WAL, not on a connection; and the connection budget is at 246 of 250 at the autoscalers' maximum (ADR 0002).
- **A larger runner.** More CPUs would carry the full load; GitHub's larger runners cost money and need a runner label.

## Consequences

- The full load (1,000 buyers, 300 buys a second, 1 s on the Mac, 3.5 s and 8 s in CI) is still proved on Compose; kind proves the last copy with two copies of each service, the Kubernetes path and the autoscalers under a lighter load.
- A change that makes the stack much slower still fails kind's gate, by the same bounds as Compose's CI. (Since 2026-12-23 kind's burst only warns, and since 2026-12-24 so do its steady bound and drops on a CPU model of `slow_cpu_models`: the sections below.)
- If a later runner is slower again, the lever is the load (`BUYERS`, `STEADY_RATE`), not the bounds.

## The split (the owner, 2026-12-21)

### Context

A diagnosis with 1 s samplers in every layer (run 50828375846) found where the burst's minute goes, and the Intel runners turned out to be a cloud, not a CPU: the job log's set-up group names it (`Cloud: AWS` or `Cloud: Azure`), and every Intel Xeon 6975P-C runner was on AWS, every AMD one on Azure. The in-cluster Job's burst stalled on 5 of 5 AWS runs and on 0 of 7 Azure runs. On the AWS run, every server-side layer finished the burst within seconds (the gateway's POSTs ≤ 5 s, Postgres with no active session a second after the burst, the runner 72 to 85 % idle), while 277 of the gateway's sockets from the k6 pod held response bytes in their transmit queue for 53 to 58 s. So the stall is in the pod network between the gateway and the Job's pod, inside kind, on AWS's runners. k6 on the runner through the front door passed on an AWS runner (run 50039001678, the full load). The element that drops or delays the packets is not named; the candidates (kindnet's NetworkPolicy queue, conntrack, kube-proxy's drop of INVALID packets) and the counters ready to name it are in #261.

### Decision

- **kind's latency gate runs from k6 on the runner, through the front door.** `deploy/kind/k6-front-door.sh last-copy.js` runs the script with the Job's environment (`deploy/kind/k6-job.yaml`, so the same lighter load) from k6 in a container on the runner's network, through `https://localhost:8443`: Envoy, the gateway, two copies of Orders and Inventory. CI's `kind-smoke` passes `LATENCY_BOUNDS=on` and CI's bounds (`P99_MS=3500`, `BURST_P99_MS=8000`, no dropped arrival). Every correctness threshold gates there too. (Since 2026-12-23 it passes `steady`, and `report` on a CPU model of `slow_cpu_models` since 2026-12-24: the sections below.)
- **The in-cluster Job stays, and gates correctness only.** `k6-job.yaml` sets `LATENCY_BOUNDS=off`: `last-copy.js` then leaves out the burst's and the steady load's p99 bounds and `dropped_iterations`, and keeps every correctness threshold (10 copies confirmed, every other buyer sold out, no failed request, no 5xx, every check, the steady VUs' guard). The Job still proves the in-cluster path: its quota share, the policy that admits it, the gateway's Service.
- **Compose and the Mac do not change.** `LATENCY_BOUNDS` is on by default, so `compose.load.yaml` and CI's `compose-smoke` run the full load with every bound. (Since 2026-12-23 `compose-smoke` runs `report` on a CPU model of `slow_cpu_models`: "The slowest runner warns", below.)
- `tests/load/check-thresholds.sh` proves what each place gates on from the options k6 reads (`k6 inspect` in the pinned image), and CI's `charts` job runs it: the defaults carry every threshold; the Job's environment carries the correctness thresholds alone, each with the defaults' expression except `sold_out`; `LATENCY_BOUNDS=on` with CI's bounds brings the three latency thresholds back with those numbers; any other value of `LATENCY_BOUNDS` stops the script.

**Why.** The latency bound is a property of the system, and a pod network that stalls on one cloud's runners is not our system: on those runners the bound measured the runner, and the gate failed whatever the code did. From the runner the requests take the way a buyer's do (the front door), which is the latency that matters; the Job keeps proving what only a pod can.

### Alternatives considered

- **Keep the latency gate in the Job.** It fails on every AWS runner (5 of 5) whatever the change, so a red `kind-smoke` would say nothing about the code.
- **Name the dropping element first, then fix it** (another CNI, kindnet's policies off in CI, or a kernel setting). The right fix in the long run, and #261 keeps it open; but each candidate is unproven until a measuring run lands on AWS (about 40 % of runs), and turning kindnet's policy enforcement off would leave `check-policies.sh` proving nothing.
- **Pre-open k6's connections before the burst.** If the queue holds only a connection's first packets, connections opened before the burst would skip it; kindnet says "When a new connection is attempted, the first packet is intercepted" and "The resulting verdict is cached" ([kindnet, network policies](https://kindnet.sigs.k8s.io/docs/user/network-policies/)). It changes the script Compose runs too, and would hide the stall rather than explain it.
- **A larger runner,** whose size we choose: "Usage in public repositories is also billed at the per-minute rate" ([GitHub, larger runners, Billing](https://docs.github.com/en/actions/concepts/runners/larger-runners#billing)).
- **Detect `Cloud: AWS` and skip or excuse the Job there.** The gate would be blind on those runs, and a real regression on an AWS run would pass. (Superseded on 2026-12-21: the owner took this, as "The Job on AWS-hosted runners" below, once the Job's correctness failed on AWS too.)

### Consequences

- On an AWS runner the Job's burst can still stall, and a stall fails its correctness thresholds: requests time out at k6's 60 s ("Default timeout is 60 seconds", [k6, Params](https://grafana.com/docs/k6/latest/javascript-api/k6-http/params/)), and a winner whose answer comes after the 30 s hold has expired cannot pay. Such a run is red, as it should be, until #261 is fixed. (Superseded on 2026-12-21 by "The Job on AWS-hosted runners" below: on an AWS runner the Job's failure is now a warning, not a red run.)
- A slowdown that only the in-cluster path has (the gateway's Service from a pod) is no longer caught on kind; the front door's path and Compose's CI still catch a slowdown of the services.
- The interview question this answers: "Your load test is red on some CI runners and green on others. How do you find out whether it is your code or the machine, and what do you gate on meanwhile?"

## The Job on AWS-hosted runners (the owner, 2026-12-21)

### Context

The split moved the latency gate off the stalled path, but the stall breaks the Job's correctness too. On the final head of the split, the run on an Azure runner passed every step (run 50890922096, attempt 1). Its rerun landed on an AWS runner (attempt 2): there the front door's run passed every threshold, latency included (burst p99 3.17 s, steady p99 58 ms, 10 sold, 490 sold out, nothing failed), and the Job failed `copies_confirmed`, `sold_out` and `checks` with 96 requests timed out at 60 s and no winner paid in time. The owner chose between accepting a red run on AWS, a non-blocking Job there, dropping the Job from the gate, measuring #261 first and pre-opening k6's connections.

### Decision

- **On an AWS-hosted runner the Job does not block `kind-smoke`.** Its step still runs it, then prints a warning that names #261 and the Job's own result ("passed" or "failed (exit n)") and ends green. GitHub's `::warning` command "Creates a warning message and prints the message to the log" ([workflow commands, warning](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-commands#setting-a-warning-message)), so the run's summary shows it too.
- **Everywhere else it blocks,** and the rule fails closed: an Azure runner, another cloud, no `Cloud:` line, or a file that cannot be read all block.
- **"AWS" is decided as the job log decides it.** The runner prints the groups of `.setup_info`, a file in its root directory, in the set-up step; the root is the parent of the directory that holds `Runner.Worker` ([actions/runner ADR 0354](https://github.com/actions/runner/blob/main/docs/adrs/0354-runner-machine-info.md): "The runner will look for a file `.setup_info` under the runner's root directory"). `runner_cloud` (in `deploy/kind/lib.sh` then, in `tests/load/lib.sh` since 2026-12-24) finds the running `Runner.Worker`, reads that file's `Cloud:` line, and `job_blocks` says whether the Job blocks. `tests/load/check-thresholds.sh` checks the rule on set-up files for AWS, Azure, another cloud, no `Cloud:` line, a broken and a missing file.

**Why.** On an AWS runner the front door's run, which comes first, has already proved the last copy correct and fast on the same cluster. A red Job there says only that #261 is open; a gate that is red on about 40 % of the runs (the share that landed on AWS so far) for a known, tracked reason teaches everyone to ignore it.

### Alternatives considered

- **Accept the red run on AWS until #261 is fixed.** Honest, but `kind-smoke` stays red on every AWS run (about 40 % so far) whatever the change.
- **Drop the Job from the gate** and keep it for the Mac. Simpler, but no runner would prove the in-cluster path (the Job's quota share, the policy that admits it).
- **Decide by CPU model,** as earlier rounds did. The first Azure run with an Intel CPU (Intel Xeon 6973P-C, run 50890922096 attempt 1) shows the CPU does not name the cloud.

### Consequences

- On an AWS runner a regression that only the in-cluster path shows passes unseen; the warning keeps the Job's result in the run's summary. The rule goes when #261 is fixed.
- The interview question this answers: "A test fails on some CI machines for a known infrastructure reason. Do you skip it there, and how do you keep that from hiding a real failure?"


## kind's burst is 250 buyers (the owner, 2026-12-23)

### Context

Since the split, kind's latency gate is k6 on the runner through the front door, with 500 buyers. Its burst's reserve p99 (`http_req_duration{name:reserve}`, bound `BURST_P99_MS=8000`) in the 17 runs of `kind-smoke` from 50890922096 to 51142346253, read from each job log:

| The runner's cloud | Runs | Burst p99, lowest to highest |
|---|---|---|
| AWS (Intel Xeon 6975P-C) | 8 | 3.17, 3.45, 3.51, 3.55, 3.69, 3.99, 4.25, 4.48 s |
| Azure (AMD EPYC 9V74, 9V45 and 7763; Intel Xeon 6973P-C and Platinum 8573C) | 9 | 3.28, 5.17, 5.29, 5.41, 5.53, 6.25, 6.50, 7.11, 8.02 s |

Run 51142346253 attempt 1 (head f9810d9, a commit that changed only documents; Azure, AMD EPYC 9V74) failed at 8.02 s: "thresholds on metrics 'http_req_duration{name:reserve}' have been crossed". Correctness held in that run: 10 copies confirmed, 490 sold out, 0 of 3,832 requests failed, no 5xx, no dropped arrival. Its rerun passed at 7.11 s. The steady load kept its room in all 17 runs (p99 26.7 ms to 1.42 s against 3.5 s). Why the burst is slower on the Azure-hosted runners is not measured.

### Decision

- **kind's burst is 250 buyers.** `deploy/kind/k6-job.yaml` sets `BUYERS=250`, and `k6-front-door.sh` takes the Job's environment, so the front door's run and the Job carry the same burst. `sold_out` follows by itself: every buyer but the 10 winners, 240.
- **Nothing else changes.** The bounds stay `P99_MS=3500`, `BURST_P99_MS=8000` and no dropped arrival; `STEADY_RATE` stays 100; every correctness threshold stays. The script needs no other change: `sold_out` is `BUYERS - COPIES`, and the steady load's VUs follow `STEADY_RATE` alone (2 × 100). (Later the same day they followed the bound too: `tests/load/README.md`, "Enough VUs to reach the bound".)
- **Compose and the Mac keep the full load,** 1,000 buyers and 300 buys a second, the script's defaults.
- `tests/load/check-thresholds.sh` pins it: with the Job's environment, and with the front door's options, k6 reads 250 buyers, 100 buys a second and `sold_out` `count==240`; with the defaults, 1,000 buyers and 300 a second.

**Why.** A bound is worth having when a run over it says the code got slower. With 500 buyers, unchanged code on Azure-hosted runners spread from 3.28 to 8.02 s, and the run over the bound was on a commit that changed only documents and passed on its rerun: on those runners the gate had become a coin toss. The burst's size is its arrival rate, because every buyer presses Buy at the same moment, so halving the buyers halves the rate, and the 8 s bound stays a real bound. 240 buyers still lose the race for 10 copies, so the race stays real. This is the lever the Consequences above name: the load, not the bounds. The only measurement with 250 buyers before this change is the Job's, when it still gated latency: 1.71 and 1.70 s, against 1.96 s with 500, on an AMD EPYC 9V45 runner (run 50795608627, the table above).

### Alternatives considered

- **Raise the burst's bound to 12 s and keep 500 buyers.** The worst run so far, 8.02 s, would pass with room. But on the AWS-hosted runners, where the burst took 3.17 to 4.48 s, a burst 2.7 times slower than the slowest of them would still pass, and kind's bound would no longer be `compose-smoke`'s 8 s.
- **Merge as it is and rerun a red run.** Nothing changes now. But one Azure run in nine failed on unchanged code and two more took 6.50 and 7.11 s, so red runs would come back, and a gate that turns green on a rerun teaches everyone to rerun it rather than read it.

### Consequences

- On kind the burst proves the last copy with 250 buyers for 10 copies; the 1,000-buyer burst is proved on Compose (`compose-smoke` and the Mac).
- The gate's runs with 250 buyers are in Task 11's pull request (#259).
- The interview question this answers: "Your latency gate fails now and then on the slower CI runners, on commits that change no code. Do you raise the bound, shrink the load or rerun until green, and what does each cost?"

## kind's burst p99 is a warning (the owner, 2026-12-23)

### Context

With 250 buyers, the front door's burst p99 (`http_req_duration{name:reserve}`, bound `BURST_P99_MS=8000`), as the owner was shown it:

| The runner's cloud and CPU | Burst p99 |
|---|---|
| AWS, Intel Xeon 6975P-C | 2.46, 2.90, 3.43 s |
| Azure, AMD EPYC 9V74 | 3.16, 3.42 s |
| Azure, AMD EPYC 7763 | 5.91, 8.52 s |

Run 51368605127 attempt 2 (Azure, AMD EPYC 7763) failed at 8.52 s: "thresholds on metrics 'http_req_duration{name:reserve}' have been crossed". Everything else held in that run: 10 copies confirmed, 240 sold out, 0 of 3,063 requests failed, no 5xx, no dropped arrival, and the steady p99 2.48 s against its 3.5 s. Halving the burst had not been enough on the slowest runner: the same 8 s bound that 250 buyers were meant to keep real was crossed on a run whose every check passed.

### Decision

- **On kind the burst's p99 is printed and does not fail the run.** CI's front-door run passes `LATENCY_BOUNDS=steady`: `last-copy.js` then gates on the steady load's p99 (`P99_MS=3500`), on `dropped_iterations` and on every correctness threshold, and gives the burst's reserves a threshold that cannot fail, `p(99)>=0`, so that k6 keeps them as a metric of their own and prints their p99. `k6-front-door.sh --summary` keeps k6's summary export, and `report_latency` (`tests/load/lib.sh`; `report_burst_p99` in `deploy/kind/lib.sh` until the next section) prints the p99 next to its bound of 8 s; when it is at or over, it adds a GitHub Actions warning that names the runner's cloud and CPU, as the Job's result on AWS is reported. The step ends with k6's own exit code, and the report never fails.
- **kind keeps gating correctness and the steady bound:** exactly 10 sold, every copy number once, no server error, nothing dropped, steady p99 under 3.5 s.
- **Compose keeps gating the burst's latency** at `BURST_P99_MS=8000` under the full load (1,000 buyers): `compose-smoke` did not set `LATENCY_BOUNDS` then, so it was `on`. (Since the next section it passes `LATENCY_BOUNDS` from `latency_bounds`: `on`, or `report` on a CPU model of `slow_cpu_models`, where the burst only warns too.)
- **The bound stays 8,000 ms everywhere**; nothing is raised. The in-cluster Job is unchanged: it never gated latency (`LATENCY_BOUNDS=off`), so `job_blocks` and #261 are untouched, and it keeps its 200 steady VUs (`STEADY_VUS` in `k6-job.yaml`), while the front door's follow its bound (370; `tests/load/README.md`, "Enough VUs to reach the bound").
- `tests/load/check-thresholds.sh` proves it from the options k6 reads: with the front door's options the steady bound, `dropped_iterations` and every correctness threshold are there and the burst's is `p(99)>=0`; with `compose-smoke`'s bounds the burst's is `p(99)<8000`. It also checks the report (`report_latency`) on summary exports written in k6's format: under the bound no warning, at or over a warning with the cloud and the CPU, no summary a warning that it could not be read, and a zero exit every time.

**Why.** A gate that turns red on a run whose every copy sold right, on unchanged code, on one kind of runner, teaches everyone to rerun it. The burst's latency on a 4-CPU runner that hosts the whole cluster measures that runner more than the code; the burst's correctness and the steady load's latency are what kind is there to prove. The warning keeps the number in front of the reader, and the run's summary shows it.

### Alternatives considered

- **Raise kind's burst bound to 12 s.** The worst run so far, 8.52 s, would pass. But on the AWS-hosted runners, where the burst took 2.46 to 3.43 s, a burst 3.5 times slower than their slowest would still pass, kind's bound would no longer be `compose-smoke`'s 8 s, and the next slower runner would bring the same question back.
- **Leave it and rerun a red run.** Nothing changes, and on the slowest Azure runner (AMD EPYC 7763: 5.91 and 8.52 s) a red run comes back now and then; a gate that turns green on a rerun stops being read.

### Consequences

- **What is lost:** on kind a real regression of the burst's latency is now caught only on Compose. A change that slows the burst on kind alone (Envoy, the Gateway, two copies of each service) shows as a warning, not a red run.
- `compose-smoke` still fails a burst p99 at or over 8 s under the full 1,000-buyer load, on every CPU model but one of `slow_cpu_models` (the next section).
- The interview question this answers: "Which performance checks belong on a shared CI runner?"

## The slowest runner warns (the owner, 2026-12-23)

### Context

Once the steady load had the VUs its bound needs (`tests/load/README.md`, "Enough VUs to reach the bound"), six runs of `compose-smoke` on one commit (run 51418408615, attempts 1 to 6) sold every copy right and gave a steady p99 of 0.58 and 1.40 s on AMD EPYC 9V45, 0.07 s on AWS's Intel Xeon 6975P-C, 0.23 s on AMD EPYC 9V74 and 2.91 s on Intel Xeon Platinum 8573C, all green, and **5.10 s on AMD EPYC 7763**, red on the steady bound and on 605 dropped arrivals together.

That 7763 run was overloaded. Its progress lines show the busy VUs growing from 632 at 15.7 s, when the rate reached 300 a second, to all 1,105 at 20.7 s while 1,500 buys arrived: the stack completed about 205 buys a second, then about 165 once k6 had to drop arrivals. In an overloaded run the latency grows until the pool of VUs is full, so its p99 (max 5.28 s, about 1,105 ÷ 205 a second) is set by the pool, not by the code. With the earlier 600 VUs the same arithmetic puts such a run's p99 near 2.9 s, under the bound, with the dip showing as drops alone (an estimate). What both detect is the stack completing fewer than 300 buys a second for several seconds on that runner, with every copy sold right.

On kind the 7763's steady load passed (run 51368605127 attempt 2: steady p99 2.48 s against 3.5 s, 0 dropped, with 200 VUs then); one run, and it is the only kind run on a 7763 read here.

### Decision

- **On the CPU model AMD EPYC 7763, compose-smoke's latency gates warn.** The steady bound (`P99_MS=3500`), the burst's (`BURST_P99_MS=8000`) and `dropped_iterations` are printed and do not fail the job; when one is over, a GitHub Actions warning names the CPU, the values and the bounds. Correctness gates there as everywhere: exactly 10 sold, every copy number once, every other buyer sold out, no server error, no failed request.
- **On every other model nothing changes,** and **an unknown or unreadable model gates:** the rule fails closed, as `job_blocks` does.
- **The list is one named place:** `slow_cpu_models` in `tests/load/lib.sh`, one model a line next to its reason and its run, so adding or removing a model is one line.
- **How:** compose-smoke reads the model once (`runner_cpu_model`: the first `Model name:` line of `lscpu`, because a host with several sockets or kinds of core prints one a model) into `RUNNER_CPU_MODEL`. `compose_latency_bounds` (since 2026-12-24 `latency_bounds <model> on`) turns it into `LATENCY_BOUNDS`: `report` for a listed model, `on` otherwise. With `report`, `last-copy.js` gives all three latency thresholds expressions that cannot fail (`p(99)>=0`, `count>=0`) so k6 still measures them, and `report_latency` prints them from k6's summary export against the bounds. The step ends with k6's exit code.
- **kind did not change then:** its burst already only warned everywhere (the section above), and its steady bound and drops kept gating on every model, because the one 7763 run on kind met them. (Superseded on 2026-12-24: "The same rule on kind", below.)
- `tests/load/check-thresholds.sh` proves each side: the model a runner gets (listed, others, a partial name, an empty one), the thresholds k6 reads with `LATENCY_BOUNDS=report` (the same load and correctness thresholds, latency that cannot fail), the first model of several `Model name:` lines, an unreadable `lscpu` gating, and `report_latency` warning with the CPU and the values and never failing.

**Why.** On the 7763 the gate measured the runner: unchanged code was red in the one 7763 run of six, and a red that turns green on a rerun teaches everyone to rerun it. The other runners keep the hard gate, and the 7763's numbers stay in front of the reader as a warning.

### Alternatives considered

- **Leave it red and rerun.** Nothing changes, and a run that lands on a 7763 (one in six here) can be red on correct code.
- **Raise CI's `P99_MS` to 6 s.** At 300 a second that means 1,855 steady VUs, which k6 would have to hold within its 1 GiB, and it would weaken the gate on the runners where the steady p99 is 0.07 to 1.4 s: a regression would have to be many times slower to fail. It might not even rescue a dip like the 7763's, whose backlog was still at its cap when the scenario ended.

### Consequences

- **What is lost:** a slowdown that lands on a 7763 passes with a warning; the next run on another runner catches it.
- Correctness still gates on the 7763, so a lost or doubled copy fails there as everywhere.
- The list needs keeping: a model goes on it or off it only with runs that show it.
- The interview question this answers: "Some of your CI runners are too slow for your latency gate. How do you keep the gate without making it a coin toss?"

## The same rule on kind (the owner, 2026-12-24)

### Context

Two `kind-smoke` runs of other pull requests, on `main`'s version of the test and both on Azure's AMD EPYC 7763, failed the front-door step on the steady bound and the drops with every copy sold right:

| Run | Steady p99 (bound 3.5 s) | Dropped | Burst p99 | Correctness |
|---|---|---|---|---|
| 51467116497 attempt 1 | 5.15 s | 302 | 6.88 s | 10 confirmed, 240 sold out, 0 of 2,779 failed |
| 51469688462 attempt 1 | 3.49 s | 29 | 4.07 s | 10 confirmed, 240 sold out, 0 of 3,045 failed |

The first round's 7763 run on kind (51368605127 attempt 2: 2.48 s, 0 dropped) and this change's own (51464407029: 2.96 s, 0 dropped, with the warm-up) were inside the bound. So on kind this model is at the edge, not always over.

### Decision

- **On a listed slow CPU model, kind's front-door step warns on the steady bound and the drops too.** It runs `last-copy.js` with `LATENCY_BOUNDS=report` and prints the steady p99, the burst's p99 and the drops against `P99_MS=3500`, `BURST_P99_MS=8000` and 0 through `report_latency`, with a warning that names the runner's cloud, its CPU and the values. Correctness gates there as everywhere.
- **On every other model nothing changes:** `LATENCY_BOUNDS=steady`, so the steady bound and the drops gate, and the burst warns (decision 1). An unknown or unreadable model gates: the rule fails closed.
- **One list and one reading for both stacks:** `slow_cpu_models` and `runner_cpu_model` in `tests/load/lib.sh`. `latency_bounds <model> <the step's bounds elsewhere>` gives `report` for a listed model and the step's own bounds otherwise: `on` in compose-smoke, `steady` on kind's front door.
- **The in-cluster Job is unchanged** (`LATENCY_BOUNDS=off`, `job_blocks`, #261).
- `tests/load/check-thresholds.sh` proves each side for kind: on the listed model `report` (the front door's load and correctness thresholds, latency that cannot fail); on another model or an unknown one `steady`, with its gating steady bound and drops.

**Why.** On the 7763 kind's steady load is at the edge of its bound, so the gate there says more about the runner than about the change. The same list keeps one rule for both stacks.

### Alternatives considered

- **Leave kind's bound gating on every runner and rerun.** Nothing changes, and a 7763 on kind can be red on correct code; a gate that turns green on a rerun stops being read.

### Consequences

- **What is lost:** on kind a slowdown of the steady load that lands on a 7763 passes with a warning; the next run on another runner catches it, and `compose-smoke` gates it on every model but the listed one.
- The list now decides for both stacks: adding a model relaxes both, so it still needs runs that show it.
