# Load tests

## social.js: 1,000 users like a video and report a view at once, twice (Phase 8a)

The proof of 8a's counters (the design's "not proven" row 1): `USERS` users (1,000 unless `-e USERS=` says otherwise) like the seeded video "Sourdough in Zero Gravity" and report a view at the same moment, then do both again. After the first pass Catalog's card shows exactly `USERS` more likes and views than before the run, and the second pass changes neither.

Against the Compose stack, seeded, with the load overlay (it passes Keycloak's admin to k6 and lets Community take the client `k6`'s tokens):

```sh
docker compose -f compose.yaml -f compose.load.yaml up -d --wait
docker compose -f compose.yaml -f compose.load.yaml run --rm k6 run /scripts/social.js -e BASE_URL=http://gateway:8080
```

On kind, with the cluster up with `--values load`, through the front door: `deploy/kind/k6-front-door.sh social.js -e USERS=250`.

What it does:

- `setup()`: sets the weak password policy as `last-copy.js` does (below) and puts the old one back in `teardown()`; makes sure the client `k6` has the audience `community` (`ensureK6Client`); creates the users `k6-social-<run>-<n>`, new for each run, because Community counts a viewer's view once in 30 minutes and an earlier run's users would be repeats; reads the baseline `likes` and `views` from Catalog's card (`GET /api/videos?ids=<id>`); fixes the first pass's moment 20 s later and the second's 62 s after that.
- Scenario `burst`: one VU per user, one iteration each (`per-vu-iterations`). A VU signs in, waits for the moment, then sends `PUT /api/videos/{id}/reaction` with `{"value":"like"}` and `POST /api/videos/{id}/views`.
- Scenario `count_after_burst`: one VU reads the card every 2 s from the moment until both counts reach the baseline + `USERS`, for up to 60 s, and records them. A scenario, because `teardown()` runs once, after every scenario.
- Scenario `again`: the same users sign in again from 30 s before the second moment, wait for it, and send both calls again.
- `teardown()`: reads the card every 2 s for 60 s; the first read that is not the baseline + `USERS` ends the watch. Both counts of the watch's last read are recorded; when that read fails, the gauges get -1 and the run fails, so a watch that lost sight of the card cannot pass on an older read.

| Threshold | Meaning |
|---|---|
| `checks: rate==1` | Every sign-in and admin call, and the four count checks, passed. |
| `http_req_failed{name:like}: rate==0` | Every like answered 204: each like's own `responseCallback` expects 204 and nothing else ([k6, Params](https://grafana.com/docs/k6/v2.4.x/javascript-api/k6-http/params/)). |
| `http_req_failed{name:view}: rate==0` | Every view call answered 202, the same way. |
| `likes_added_after_burst`, `views_added_after_burst: value==USERS` | After the first pass the card shows exactly `USERS` more likes and views. A Gauge keeps the last value added, which a threshold reads as `value` ([k6, Gauge](https://grafana.com/docs/k6/v2.4.x/javascript-api/k6-metrics/gauge/)). |
| `likes_added_after_again`, `views_added_after_again: value==USERS` | 60 s after the second pass, still exactly `USERS` more: it changed neither. |

The burst's latency is `burst_like_duration` and `burst_view_duration`, two trends of the first pass's requests, printed with their median, p95, p99 and max and gated by nothing. A run takes about 3 minutes after `setup()`: 20 s of sign-ins, up to 60 s for the first counts, the second pass, 60 s of watching. Like `last-copy.js`, a response no check expects is printed with its `X-Trace-Id` (`unexpected.js`).

CI runs it in `compose-smoke`, with 1,000 users through the gateway, after the last-copy test, and in `kind-smoke`, with 250 users through the front door, after the last copy's front-door step (no Job in the cluster: #261). A failure in `compose-smoke`, or one that `ReactionBurstTests` reproduces, is the hot row's; one that shows only on kind is the runner's (the plan's EA). The numbers (1,000 and 250 users, 60 s) are the plan's.

## rollout.js: a steady load while pods are replaced (Phase 5, ADR 0034)

50 searches a second (`GET /api/videos`) for 120 s through the cluster's front door, `https://localhost:8443` (`ORIGIN` changes it): 6,000 requests. `RATE` and `DURATION` change the rate and the length; `deploy/kind/autoscaling-proof.sh` runs it at 200 a second to make an HPA act (ADR 0035), with two VUs for each request a second. The load is small on purpose: any copy serves it, so a failed request means a pod was replaced badly, not that the stack was slow. It runs beside a change to the cluster, never alone in CI:

- `deploy/kind/rollout-proof.sh`: a rolling restart of `gateway` and `catalog`;
- `deploy/kind/check-consumer-stop.sh`: one pod of `orders` and one of `delivery` deleted;
- `deploy/kind/check-rollback.sh`: a release of `catalog` whose new pod never becomes ready, rolled back by Helm.

- `deploy/kind/rollout-proof.sh --drain`: the same with a drain of `newstore-worker2` after the restart. Not a pull-request gate: `nightly.yml`'s job `kind-drain` runs it when the workflow is started by hand (`gh workflow run nightly`), not every night: of 12 runs 3 measured a drain, because the pods of the drained worker rarely fit on the kept one (#333; ADR 0034). Its dropped arrivals warn and do not fail it (`DROPPED_ARRIVALS=report`, below).

Each starts k6 in a container on the host's network (`deploy/kind/lib.sh`, `start_load`), with the cluster's CA mounted and `SSL_CERT_FILE` pointing at it, so the certificate is checked. The executor is `constant-arrival-rate`: a request starts every 20 ms whether or not the last one has answered, so a slow moment costs requests in flight instead of slowing the test down. All 100 VUs exist before the first request (the lesson of #102 below).

| Threshold | Meaning |
|---|---|
| `http_req_failed: rate==0` | No request had a status outside 200 to 399, k6's "expected" range by default. |
| `server_errors: count==0` | No 5xx, counted on its own so the summary names the kind of failure. |
| `dropped_iterations: count==0` | k6 started all 6,000 requests: it never ran out of VUs. |

With `DROPPED_ARRIVALS=report`, which only `rollout-proof.sh --drain` passes (`load_dropped_arrivals` in `deploy/kind/lib.sh`), the last one is `count>=0` and cannot fail: k6 still counts the drops, and the script prints them on every run and warns, naming #258, when there are any (`judge_load`). A failed request and a 5xx fail every run. Any other value of `DROPPED_ARRIVALS` than `gate` (the default) or `report` stops the script.

Measured on GitHub's runner (kind, `--values load`; never on the Mac):

| Run | What ran beside the load | Requests | Failed | Dropped | p99 / max |
|---|---|---|---|---|---|
| Still cluster (CI run 49618886275) | nothing | 6,001 | 0 | 0 | 33.99 ms / 182.76 ms |
| Consumer stops (CI run 49635473263) | a pod of orders and of delivery deleted | 6,000 | 0 | 0 | 14.06 ms / 145.33 ms |
| Failed release (CI run 49635473263) | catalog's helm upgrade fails and rolls back | 6,000 | 0 | 0 | 8.38 ms / 21.78 ms |
| Rolling restart, every pull request (CI run 49923580902) | gateway and catalog restarted | 6,000 | 0 | 0 | 82.21 ms / 1.28 s |
| Drain with the sleep (CI run 49693624331, values-2 and values-3) | restart, then a drain of newstore-worker2 | 5,963 and 5,857 | 0 and 0 | 37 and 144 | 2.40 s / 5.79 s and 3.58 s / 5.75 s |
| Drain without the sleep (CI run 49693624331, prestop0-3) | the same, gateway and catalog at `preStopSeconds: 0` | 5,823 | 14 (all 5xx) | 177 | 3.77 s / 7.35 s |

The drains' dropped arrivals come from a stall during the drain (#258): the slowest request took up to about 5.8 s in the drains with the sleep above, 2.16 to 6.79 s in the first experiment's drains and 1.78 to 15.08 s in the second's, whose drain came while the request path was still warming up (ADR 0034, the note of 2026-12-30). Two experiments on 21 fresh clusters found the runner's CPU starved by the drain while no request failed (ADR 0034, the note of 2026-12-30), so in the drain a dropped arrival is a warning, and a failed request or a 5xx still fails it. The drain runs by hand, not on pull requests and not every night (ADR 0034, #333).

## last-copy.js on kind (Phase 5, ADR 0036)

kind runs the script twice, with two copies of Orders and of Inventory and the same lighter load, from two places (the owner, 2026-12-21; ADR 0036):

| Run | From | Gates on |
|---|---|---|
| `deploy/kind/k6-front-door.sh --summary <file> last-copy.js -e LATENCY_BOUNDS=steady -e P99_MS=3500` | k6 in a container on the runner, through `https://localhost:8443` (Envoy, then the gateway) | every correctness threshold and CI's steady bound: steady p99 under 3.5 s, no dropped arrival. The burst's p99 is printed against 8 s and only warns when over (since 2026-12-23, below). On a CPU model of `slow_cpu_models` CI passes `LATENCY_BOUNDS=report`: the steady bound and the drops only warn too (since 2026-12-24, "The slowest runner warns" below) |
| `deploy/kind/k6.sh last-copy.js` | the Job `k6` in `newstore`, against `http://gateway:8080` | every correctness threshold; no latency bound (`LATENCY_BOUNDS=off` in `deploy/kind/k6-job.yaml`, with its own `STEADY_VUS=200`); in CI it does not block on an AWS-hosted runner (below) |

CI's `kind-smoke` runs the front door's first, then the Job, after the smoke checks and the policy probes; `telemetry.sh` and the dashboard check follow them, as in `compose-smoke`, and then a wait until every autoscaler is back at its minimum, so the rolling restart's surge pods have room in the quota. The autoscalers' proof runs in `kind-autoscale`, on a cluster of its own (2026-12-25). The latency gate is not in the Job because on GitHub's AWS-hosted runners the pod network between the gateway and the Job's pod stalls for about a minute during the burst, while every service has finished (#261). On an AWS-hosted runner the stall also breaks the Job's correctness, so there CI prints the Job's result as a warning naming #261 and does not fail the run; on every other runner, and when the cloud cannot be read, the Job blocks (the owner, 2026-12-21; `runner_cloud` in `tests/load/lib.sh`, `job_blocks` in `deploy/kind/lib.sh`). `k6-front-door.sh` takes the Job's environment from `k6-job.yaml` without the Job's own `STEADY_VUS` (`k6_front_door_env` in `lib.sh`), so both runs have the same buyers and rates, and changes the addresses: the front door's steady load gets the 370 VUs its bound needs, the Job keeps its 200. `k6.sh` first waits until every autoscaler is back at its minimum, because the Job's 512 MiB of requests comes from the same quota headroom as the autoscalers' extra copies (ADR 0035); the front door's run needs no quota.

`LATENCY_BOUNDS` is `on` by default: the burst's p99, the steady load's p99 and `dropped_iterations` gate. `steady` drops the burst's bound and keeps the other two; the burst's reserves keep a threshold that cannot fail, `p(99)>=0`, only so that k6 measures them as a metric of their own and prints their p99. `report` gates none of the three and measures all of them the same way, for `compose-smoke` and kind's front door on a CPU model of `slow_cpu_models` ("The slowest runner warns", below). `off` drops all three. Every value keeps every correctness threshold, and any other value stops the script. `tests/load/check-thresholds.sh` checks what each place gates on with `k6 inspect`, without a stack (CI's `charts` job runs it).

**kind runs a lighter load under CI's bounds** (the owner, 2026-12-21): `deploy/kind/k6-job.yaml` sets `BUYERS=250` (250 buyers for the 10 copies, since 2026-12-23; 500 before) and `STEADY_RATE=100` (100 buys a second; the front door's steady VUs follow its bound, "Enough VUs to reach the bound" below: 370; the Job sets its own `STEADY_VUS=200`, the count it has had, because no bound is in force there). The script's defaults stay 1,000 buyers and 300 buys a second, so Compose and the Mac run the full load with every bound. Every correctness threshold is the same; `sold_out` expects every buyer but the 10 winners (240 on kind).

**The burst went from 500 to 250 buyers** (the owner, 2026-12-23; ADR 0036, "kind's burst is 250 buyers"). With 500, the front door's burst p99 in 17 runs was 3.17 to 4.48 s on the AWS-hosted runners (8 runs) and 3.28 s once, then 5.17 to 8.02 s, on the Azure-hosted ones (9 runs). Run 51142346253 failed at 8.02 s against the 8 s bound on a commit that changed only documents, with every correctness threshold met, and passed at 7.11 s on its rerun.
- Why: the bound must stay a real bound. On the slow runners it had become a coin toss on unchanged code; half the buyers is half the burst's arrival rate, and 240 losers still make the race real.
- Alternatives: raise `BURST_P99_MS` to 12 s for kind (a burst 2.7 times slower than the slowest AWS run would pass, and kind's bound would differ from `compose-smoke`'s), or merge as it is and rerun each red run (a gate that turns green on a rerun stops being read).
- Interview: "Your latency gate fails now and then on the slower CI runners, on commits that change no code. Do you raise the bound, shrink the load or rerun until green, and what does each cost?"

**kind's burst p99 is a warning** (the owner, 2026-12-23; ADR 0036, "kind's burst p99 is a warning"). With 250 buyers the front door's burst p99 was 2.46 to 3.43 s on the AWS-hosted runners, 3.16 and 3.42 s on AMD EPYC 9V74 and 5.91 and 8.52 s on AMD EPYC 7763. Run 51368605127 attempt 2 failed at 8.52 s with 10 copies sold, 240 sold out, no error, nothing dropped and the steady p99 at 2.48 s. Now kind's front-door run passes `LATENCY_BOUNDS=steady`, and CI's step prints the burst's p99 from k6's summary export next to its bound (`report_latency` in `tests/load/lib.sh`), with a GitHub warning that names the runner's cloud and CPU when it is at or over 8 s. Everything else on that run still fails the step, which ends with k6's exit code. `compose-smoke` still gates the burst at 8 s under the full load, on every CPU model but one of `slow_cpu_models` (below).
- Why: on the slowest shared runner the burst's latency measured the runner, and a gate that fails on correct, unchanged code gets rerun rather than read.
- Alternatives: raise kind's bound to 12 s (a burst 3.5 times slower than the slowest AWS run would pass, and kind's bound would differ from `compose-smoke`'s), or leave it and rerun the red runs.
- What is lost: on kind a real regression of the burst's latency is caught only on Compose.
- Interview: "Which performance checks belong on a shared CI runner?"

Why: one 4-CPU CI runner hosts the whole cluster (about 40 pods). With the full load the runner read 0 % idle with up to 98 runnable threads, Postgres's sessions waited on the WAL flush, and the steady p99 was 4.6 to 11.6 s with up to 3,459 arrivals not started (ADR 0036 has the eight runs). Measured with the lighter load:

| Run | Runner CPU | Buyers | Correct | burst p99 | steady p99 | dropped |
|---|---|---|---|---|---|---|
| 50795608627 job-1 | AMD EPYC 9V45 | 250 | yes | 1.71 s | 59 ms | 0 |
| 50795608627 job-2 | AMD EPYC 9V45 | 250 | yes | 1.70 s | 62 ms | 0 |
| 50795608627 job-3 | AMD EPYC 9V45 | 500 | yes | 1.96 s | 49 ms | 0 |
| 50786688077 runs 1–3 | Intel Xeon 6975P-C | 500 | no | 60 s | 19–38 ms | 0 |

The rows above are the Job's, when it still gated on latency. On the Intel Xeon 6975P-C runners, which are GitHub's AWS-hosted ones, the Job's burst stalls (reserves wait until k6's 60 s timeout), with the full load and with this one: the stall is in the pod network between the gateway and the Job (#261). The front door's runs are in Task 11's pull request (#259).

Two copies took part: CI checks in Prometheus that two processes of Orders counted `POST /orders` and two of Inventory counted reservations (each process reports its own `service.instance.id`, the label `instance`).

## last-copy.js: 1000 buyers, 10 copies, through the gateway

Two jobs, in one run. The **burst** (scenarios `last_copy` and `expiry`) proves requirement C-4: the last copy is sold once, however many buyers press the button at the same time, and that a buyer who wins pays and gets the copy through the whole checkout (gateway, Orders, Inventory, Payments, FakePay). The **steady load** (scenario `steady`) holds the latency rule: reserve p99 under 1 s on the Mac when buyers arrive at a rate the stack serves. The owner split the two on 2026-11-13, after a diagnosis showed that the p99 of 1,010 requests arriving within 0.3 s is the time the stack needs to drain them, and that it moved between 1.3 and 3.0 s with the Mac's load (see "The rule" below).

Run it against the Compose stack (needs Docker; the stack is about 3 GB). The overlay passes the container URLs and the credentials to k6. To run the script yourself against the stack's published ports, the defaults are `BASE_URL=http://localhost:8100` (the gateway), `FAKEPAY_URL=http://localhost:8105` and `KEYCLOAK_URL=http://localhost:8180` (all on the Mac, so they agree). You must also pass the credentials, none of which has a default: `-e CREATOR_PASSWORD=<password>` (the sample creator `orbital-kitchen`, who creates the test editions) and `-e KEYCLOAK_ADMIN_USER=<user> -e KEYCLOAK_ADMIN_PASSWORD=<password>` (`tests/load/keycloak.js` uses the admin API to create the client `k6`, set the password policy and create the buyers). `setup()` fails with a message when one is missing. The stack must be seeded: Inventory asks Catalog who owns the sample video.

```sh
docker compose -f compose.yaml -f compose.load.yaml up -d --wait
docker compose -f compose.yaml -f compose.load.yaml run --rm k6
docker compose -f compose.yaml -f compose.load.yaml down -v
```

The last line wipes the stack's data, so an agent runs it only with the owner's word ([`AGENTS.md`](../../AGENTS.md), "The owner's standing rules").

To try the other reserve strategy (ADR 0007), set `RESERVE_STRATEGY=ConcurrencyToken` when you run `up`. `P99_MS` (default 1000) is the steady load's bound and `BURST_P99_MS` (default 3000) the burst's; CI sets `P99_MS` to 3500 and `BURST_P99_MS` to 8000.

What it does:

- `setup()` (takes about 4 s on the Mac, printed as `setup took`):
  1. Reads the realm's password policy and sets it to `hashAlgorithm(pbkdf2-sha256) and hashIterations(1)`. **This is test-only and unsafe anywhere else:** a password hash with one iteration can be guessed offline in no time if the hashes leak. It is here so that the buyers (step 3) can be created and signed in within seconds. `teardown()` puts the old policy back (the realm has none, so it sets an empty one), and `setup()` does the same if it fails, because "If the `Setup` function ends abnormally (e.g throws an error), the `teardown()` function isn't called" ([k6 test lifecycle](https://grafana.com/docs/k6/v2.4.x/using-k6/test-lifecycle/)); `teardown()` restores it in a `finally`.
  2. Creates the public client `k6` (password grant, tokens that last 30 minutes), as a stand-in for the browser, with the audiences `orders`, `inventory` and `community` (a client that exists without one gets it added). The gateway, Orders, Inventory and Community accept it as a second user client (`Auth__UserClients__1: k6` in `compose.load.yaml`).
  3. Creates the buyers `k6-buyer-0`, `k6-buyer-1` and on, in batches of 50 requests (`http.batch`): one for each burst buyer, twenty for the expiry scenario and one for each steady VU (1,375 with the Mac's bound, 2,125 with `compose-smoke`'s; 1,020 before the steady VUs followed the bound). A buyer that already exists (a second run on the same stack) is fine.
  4. Signs in as the creator and creates two editions of 10 copies each through the gateway (`POST /api/editions`).
  5. Creates 100 more editions of 1,000 copies each for the steady load.
  6. Returns the editions, the buyers and `startAt = now + 20 s`.
- Scenario `last_copy`: 1000 virtual users, one iteration each, each a different buyer. A VU signs in with a password token (tagged `login`), waits for `startAt`, then posts `POST /api/orders` (tagged `reserve`). The 10 who get a `201` pay: `POST /api/orders/{id}/pay` (tagged `pay`; a 409 `order-busy` or a 503 is retried up to 3 times after 100 ms), then `POST /test/sessions/{id}/pay` at FakePay (the session id is the last segment of `checkoutUrl`), then poll `GET /api/orders/{id}` every 500 ms for up to 60 s until `Completed`. The other 990 must get `409 sold-out`.
- Scenario `expiry`: 10 holders post `POST /api/orders` for the second edition and never pay. After the TTL, the 1 s sweep and a 2 s margin (33 s with the default 30 s TTL; the script computes it from `RESERVATION_TTL_SECONDS`) 10 new buyers post `POST /api/orders`, must get `201` and pay like winners. An order that is never paid stays `Reserved` with a past `reservedUntil` until a later Pay heals it (ADR 0017), so the proof that the copies are back on sale is the new buyers' `201`s and the numbers 1 to 10 in `teardown()`, not the holders' order status.
- Scenario `steady` (starts 68 s in with the default TTL, after the burst and the expiry scenario have finished: `20 s + TTL + sweep + 2 s + 15 s`): a `ramping-arrival-rate` executor that starts with a 21 s warm-up in which every VU signs in and nobody buys ("The sign-in warm-up", below), then measures 10 to 300 buys a second over 15 s, then 300 a second for 10 s, about 5,325 buys ((10 + 300) / 2 × 15 + 300 × 10). 300 a second is about a million buys an hour, far above what Phase 1 expects; the stack's measured steady p99 at that rate is well under 1 s (table below), so the rate is a load the stack carries, not a limit it was tuned to. Each VU signs in once, in the warm-up, as a buyer of its own, and buys from the 100 editions in turn, so a buyer is not handed its open order back (a 200) while its hold is open. Its VUs follow the rate and the bound ("Enough VUs to reach the bound", below): 1,105 in `compose-smoke`, 355 on the Mac. With the 30 s TTL a VU never comes back to an edition during the 25 s scenario; the threshold `steady_vu_turns` fails if one would (below). A VU makes about arrivals ÷ VUs buys: the busiest made 5 or 6 in every `compose-smoke` run with 1,105 VUs (`steady_vu_turns` max; 4.8 on average), 9 with the earlier 600, and 25 to 36 in earlier Mac runs, when fewer VUs were preallocated; the Mac's 355 make about 15 (not measured). 100 editions leave a wide margin and `STEADY_EDITIONS` stays 100. Every buy must be a `201` (nobody is refused), and `dropped_iterations` must be 0 (k6 could start every arrival; with these VUs a drop means, up to a VU's first connection, that the p99 bound is broken too). Nobody pays: the holds expire and go back on sale.
- `teardown()` reads both editions back with the creator's token (every route through the gateway needs one): `copiesLeft` is 0, and the copy numbers are exactly 1 to 10, with no gap and no duplicate.
- `late_start_ms` is how many milliseconds after `startAt` each VU was ready. A negative value means it waited for the others, so the burst was simultaneous; a positive p95 means Keycloak was too slow to sign everyone in within 20 s.

When a response is not one a check expects (an order that is neither `201` nor `409 sold-out`, any 5xx, a failed pay or sign-in), the script prints it: the scenario, the request's name, the status, the `X-Trace-Id` the front door returns and the first 300 characters of the body (`tests/load/unexpected.js`). That way the next failure like #300 names the component that answered. It prints at most one such line a VU, because k6 gives its VUs no shared state, so the run's count cannot be capped across them. It is output only: no check, threshold or metric changes, and an error inside the printing is swallowed, so the check after it always runs. `check-thresholds.sh` pins that a failed check still fails the run, also when the printing throws.

The thresholds, and what failing each one means:

| Threshold | Meaning |
|---|---|
| `checks: rate==1` | Every check passed: every winner paid and got a number, the new buyers after expiry got `201`, numbers 1..10 in both editions. |
| `copies_confirmed: count==10` | Exactly 10 buyers won. More is overselling, fewer is a lost copy. |
| `sold_out: count==990` | Every other buyer got a clean `409 sold-out`. |
| `http_req_failed: rate==0` | No 5xx and no connection error. A `409` counts as a good answer here. |
| `server_errors: count==0` | No response was a 5xx, counted on its own. |
| `http_req_duration{name:reserve}: p(99)<BURST_P99_MS` | The burst's reserves (and the expiry scenario's): the slowest 1% took less than `BURST_P99_MS` (3000 ms by default, a soft bound; `compose-smoke`'s is 8000). On kind's front door, and in `compose-smoke` on a CPU model of `slow_cpu_models`, it is `p(99)>=0`, which cannot fail: CI prints the p99 against 8 s and warns when it is over (`LATENCY_BOUNDS=steady` and `report`, since 2026-12-23). |
| `http_req_duration{name:reserve-steady}: p(99)<P99_MS` | **The rule.** The steady load's `POST /api/orders`: the slowest 1% took less than `P99_MS` (1000 ms by default on the Mac; CI's `P99_MS` is 3500 by the owner's decision, because the runner is slower and noisier, so CI guards against gross regressions only). In `compose-smoke` and on kind's front door, on a CPU model of `slow_cpu_models`, it only warns, as the burst's bound and `dropped_iterations` do ("The slowest runner warns", below). |
| `steady_vu_turns: max<=100` | No steady VU walked past its 100th edition. A 101st buy would meet the VU's own open order and answer `200`, so `steady: the buy is 201` would fail; this threshold names that cause. The metric is the turn number of each steady iteration, so its max in the summary is the most editions one VU used. |
| `dropped_iterations: count==0` | k6 started every arrival the steady load asked for. It counts iterations "that weren't started due to lack of VUs (for the arrival-rate executors)" ([k6 metrics reference](https://grafana.com/docs/k6/v2.4.x/using-k6/metrics/reference/)). All `STEADY_VUS` are initialized before the scenario starts (`preAllocatedVUs` = `maxVUs`), so a drop means every VU was busy. There are enough of them that this happens only once more than 1 % of the steady buys have taken longer than `P99_MS` ("Enough VUs to reach the bound", below): a drop fails the run together with the p99 bound, not before it, and says the run measured fewer buys than it asked for. History (#102): with 150 preallocated and a ceiling of 600, CI dropped 39 and 109 iterations on PR #124 while the busiest moment needed only 185 to 220 VUs, so the drops came while k6 was allocating VUs during the test; then with 600 (2 for each buy a second) the drops came once the buys averaged 2 s, while the p99 was still inside 3.5 s. Under a deliberately slowed stack the steady load of the 30 s TTL code is somewhat busier than `main`'s (30 busy VUs against 4 at 0.3 CPU); the cause is unknown and #102 tracks it. |
| `login`, `pay`, `fakepay-pay`, `poll` p(99) < 60 s | Not limits: with a threshold on the tag, the k6 summary printed that tag's own line in every run (observed, not from the docs). |

`compose.load.yaml` shortens Inventory's reservation TTL to 30 seconds and its sweep interval to 1 second, so the expiry scenario takes about half a minute, not 10 minutes. The TTL has one source, `RESERVATION_TTL_SECONDS` (default 30, below 60 because Compose writes it as `00:00:SS`): Compose gives it to Inventory and to k6, which computes the expiry wait and the steady start from it. It also switches on FakePay's test endpoints and lets the client `k6` in at the gateway, Orders, Inventory and Community (Community for `social.js`, below). It is for this test only; a stack started without it keeps the 10-minute TTL. It also switches the gateway's rate limits off (`Gateway__RateLimiting__Enabled: "false"`), because a steady buyer makes several buys in the 25 s measured window (the busiest 5 or 6 in `compose-smoke` and on kind's front door, 10 in kind's Job, `steady_vu_turns` max; up to 36 in earlier Mac runs with fewer VUs) and this test measures the last copy, not the limiter.

**Why not 3 s (#102).** The overlay used to set 3 s, on the reasoning that a winner has 3 s between its `201` and its Pay (Pay's first step is a Hold) and that no run had shown a winner refused as expired. Then CI did: Orders reserves in Inventory first and saves its own order after, so a winner's `201` arrives later than Inventory's commit, by the reserve's own latency. On a slow runner the burst's reserve had a median of 4.5 to 5.3 s (p99 4.7 to 5.6 s) in the two failing runs (#112 and #123), against 2.2 to 2.5 s (p99 2.3 to 2.7 s) in passing runs. The hold was swept before Pay, the order became `Expired`, Pay answered `409 order-expired`, and the winners' `pay is 200` and copy-number checks failed. Production keeps a 10-minute TTL and was not affected. The test now keeps the TTL several times above the slowest reserve it has seen: 30 s. Slowing Orders, Inventory and the gateway to 0.1 CPU on the Mac makes the burst's reserve about 11 s: with 3 s the failure reproduces, with 30 s every check passes (see the pull request for the runs). A TTL is a configuration of the test, so it needs its own margin, like any timeout.

CI's `BURST_P99_MS` is 8000 (and its `P99_MS` stays 3500). The burst's bound is soft by design (1,000 buyers within 0.3 s queue at every hop), and CI's burst p99 ranged 2.3 to 5.6 s on the same code; the bound only guards against gross regressions. The CI job prints the runner's CPU model and count (`lscpu`) before k6, so #102 can check whether the slow runs come from slower runners.

**Enough VUs to reach the bound** (the owner, 2026-12-23; #102). `compose-smoke` failed three times that day on `dropped_iterations` alone: 117 (run 51351028857, AMD EPYC 9V74, steady p99 2.34 s), 63 (51390605543, AMD EPYC 7763, 2.16 s) and 223 (51391004887, AMD EPYC 7763, 2.5 s), with no error and the steady p99 inside 3.5 s each time. The steady load had 600 VUs, 2 for each buy a second, and at 300 a second they are all busy once the buys average 2 s: "nothing dropped" was a stricter latency rule than the bound. Now the VUs follow the rate and the bound:

`STEADY_VUS = ⌈rate a second × P99_MS / 1000⌉ + ⌈arrivals / 100⌉ + 1`

| Where | Rate a second | `P99_MS` | Steady arrivals | Steady VUs (before) | Buyers created (before) |
|---|---|---|---|---|---|
| `compose-smoke` | 300 | 3,500 | 5,325 | 1,105 (600) | 2,125 (1,020) |
| the Mac | 300 | 1,000 | 5,325 | 355 (600) | 1,375 (1,020) |
| kind's front door | 100 | 3,500 | 1,825 | 370 (200) | 640 (270) |
| kind's Job | 100 | none in force | 1,825 | 200, its own `STEADY_VUS` (200) | 470 (270) |

- Why the margin is 1 % of the arrivals: k6 "starts rate number of iterations evenly across the timeUnit", and "a VU can only run a single iteration (and its event loop) at a time" ([k6, arrival-rate VU allocation](https://grafana.com/docs/k6/v2.4.x/using-k6/scenarios/concepts/arrival-rate-vu-allocation/)). So when every VU is busy, at most rate × bound of them started within the last bound's length, and every other busy VU has run longer than the bound. With ⌈arrivals / 100⌉ + 1 VUs beyond rate × bound, that is more than 1 % of the steady buys at or over the bound, which puts the p99 there too. So a drop means, up to the connection time of a VU's first buy, that over 1 % of the buys reached the bound: it fails with the p99 bound, not before it. It is the same page's estimate, `preAllocatedVUs = [median_iteration_duration * rate] + constant_for_variance`, with the bound as the duration and the p99's 1 % as the constant.
- **The sign-in warm-up** (the owner's ruling, 2026-12-24, within this decision). A steady VU signs in on its first turn, and k6 spread the arrivals evenly over all the VUs in every run (`steady_vu_turns` max 5 or 6 with 1,105 VUs), so with the bound's VU count nearly every VU signed in inside the measured window. k6 itself does not promise which VU runs an arrival ("you can't predict the specific VU", the same page). Keycloak logs one timestamped line for each token it issues, and the three red runs whose logs CI printed show what that did:
  - Keycloak issued at most about 100 to 110 tokens a second, while the first turns asked for up to about 200 a second by 10 s.
  - Once the reserves grew, Keycloak's rate fell to 20 to 60 a second, so the last steady VUs signed in 19.7 s (AMD EPYC 7763) and 21.4 s (AMD EPYC 9V45) into the steady load, inside the hold.
  - With the earlier 600 VUs the sign-ins were over by 11 s.

  Signing in is the load generator's preparation, not what the bound measures. So the steady scenario now starts with 20 s at its VUs / 15 arrivals a second (74 in `compose-smoke`), in which an arrival only signs its VU in, then 1 s down to 10 a second; the measured ramp and hold follow, the same as before. The warm-up's sign-ins are tagged `steady-login`, which no threshold names. A failed one fails `signed in`, so `checks` fails the run, as for any sign-in. `steady_warmup_signins` counts them, and `steady_signin_at_s` says when each finished, in seconds after the steady scenario started (its max is the last). A VU the warm-up never reached signs in during the measured window and counts in `steady_late_signins`. Both CI load steps (`compose-smoke` and kind's front door) print both counts from k6's summary export with `report_signins` (`tests/load/lib.sh`), as `the steady VUs' sign-ins: 1105 in the warm-up, 0 inside the measured window (steady_late_signins)`, and add a GitHub warning when any VU signed in late. That is printing only, with no threshold: a late sign-in makes the measured window heavier, so it can turn a run red but never green, and a k6 upgrade that hands arrivals to VUs differently shows under its own name.
  - Why: the steady bound should measure the buys, and every VU still buys as a signed-in buyer of its own.
  - Alternative: sign every buyer in during `setup()` and hand the VUs their tokens. Each VU would get a copy of all 1,105 tokens in `setup()`'s data, which k6 copies into every VU (below).
  - Costs: 21 s more per run, in `compose-smoke`, on kind's front door and in kind's Job alike. A drop in the warm-up still counts in `dropped_iterations`, but it would take the sign-ins to average over 15 s (all the VUs busy at VUs / 15 a second).
- A buyer for each VU: each steady VU signs in as `k6-buyer-<its VU id - 1>`, and setup creates a buyer for every VU of the test. VU ids are "sequentially generated starting from ... one" ([k6-execution](https://grafana.com/docs/k6/v2.4.x/javascript-api/k6-execution/)), so no two steady VUs share a buyer. The old `idInTest % BUYERS` gave VUs 1,000 apart one buyer, and with 1,000 buyers and 100 editions both would buy the same edition on the same turn and get their own open order back (a `200`, not a `201`).
- What it costs the runner, measured in `compose-smoke` with `docker stats` and the k6 container's cgroup `memory.peak` (a sampler in this change's CI runs, removed after): with the old 600 steady VUs, k6 peaked at 608 MiB of its 1 GiB and 48 % of a CPU (run 51410688933); with 1,105 it reached 923 MiB (run 51411905752), because every VU gets "a fresh copy" of `setup()`'s data and the buyer list in it had grown to 2,125 names ([k6, test lifecycle](https://grafana.com/docs/k6/v2.4.x/using-k6/test-lifecycle/)). Each VU now computes its buyer's name instead, and k6 peaked at 621 MiB and 21 % of a CPU (run 51416830456). Keycloak, which signs in one more buyer for each steady VU, peaked at 763 MiB of its 1 GiB, against 672 MiB before. All three runs were on AMD EPYC 9V45 runners.
- Why: `dropped_iterations` stays a gate, because a run that could not start every arrival measured a lighter load than it reports, but it may no longer fail a run whose latency met the bound.
- Alternatives: drop `dropped_iterations` as a gate (a run that ran out of VUs would pass on a p99 taken from fewer buys than asked); one fixed count such as 1,100 everywhere (right for `compose-smoke`, three times what the Mac's 1 s needs); `maxVUs` above `preAllocatedVUs` (k6 then allocates VUs mid-test, which "can overload the load generator and skew results", the same page, and which caused #102's first drops).
- Interview: "What does k6's `dropped_iterations` tell you, and when is it your load generator's fault?"

**The slowest runner warns** (the owner, 2026-12-23; ADR 0036, "The slowest runner warns"). With the VUs above, six runs of `compose-smoke` on one commit (run 51418408615) gave a steady p99 of 0.07 to 2.91 s on five runners, all green, and 5.10 s on an AMD EPYC 7763, red on the steady bound and 605 drops together while every copy sold right. That run was overloaded: its busy VUs grew from 632 at 15.7 s to all 1,105 at 20.7 s while 1,500 buys arrived, so the stack completed about 205 buys a second, then about 165, of the 300 offered. In such a run the p99 is set by the size of the VU pool, not by the code (max 5.28 s ≈ 1,105 ÷ 205 a second); what it shows is the stack falling behind 300 a second on that runner. So on that CPU model `compose-smoke`'s latency only warns:
- `slow_cpu_models` in `tests/load/lib.sh` lists the models, one a line next to its reason and its run (today `AMD EPYC 7763 64-Core Processor`).
- The job's "Show the runner's CPU" step reads the model once (`runner_cpu_model`: the first `Model name:` line of `lscpu`) into `RUNNER_CPU_MODEL`. The load step asks `latency_bounds "$RUNNER_CPU_MODEL" on` for `LATENCY_BOUNDS`: `report` on a listed model, `on` on any other, and `on` when the model is unknown or unreadable (fail closed).
- With `report`, k6 gates correctness only, and `report_latency` prints the steady p99, the burst's p99 and the drops against `P99_MS`, `BURST_P99_MS` and 0, with a GitHub warning that names the CPU and the values when one is over. The step ends with k6's exit code.
- Alternatives the owner was offered: leave it red and rerun (a 7763 lands about one run in six here), or raise CI's `P99_MS` to 6 s (1,855 steady VUs, and a gate that a regression would pass by far on the other runners).
- What is lost: a slowdown that lands on a 7763 passes with a warning, and the next run on another runner catches it.
- Interview: "Some of your CI runners are too slow for your latency gate. How do you keep the gate without making it a coin toss?"

**The same rule on kind** (the owner, 2026-12-24; ADR 0036, "The same rule on kind"). Two `kind-smoke` runs on a 7763 failed the front-door step on the steady bound and the drops with every copy sold right: 51467116497 (steady p99 5.15 s, 302 dropped) and 51469688462 (3.49 s, 29 dropped). Two others on a 7763 passed (2.48 s and 2.96 s). So the front-door step reads the model the same way, asks `latency_bounds "$model" steady`, runs `report` on a listed model and `steady` on any other or an unknown one, and reports through the same `report_latency`. The in-cluster Job is unchanged.
- Alternative offered: leave kind's bound gating everywhere and rerun.
- What is lost: on kind a slowdown of the steady load that lands on a 7763 passes with a warning. One list now relaxes both stacks, so a model goes on it only with runs that show it.

## The rule, and what the fixes changed (fix round 1, 2026-11-13)

The first three runs below (before the fixes) missed 1 s in the burst. A diagnosis (traces per hop, the kernel's `ListenOverflows`, six experiments) found:

- Every hop queues the 1,010 requests that arrive within 0.3 s at processes that have not served a request yet: Orders fetched the OpenID metadata, the signing keys and its own token on the first buy, and opened its connections to Inventory then.
- Orders' TCP accept queue overflowed (`ListenOverflows` 78 to 483 per run); a lost SYN is retransmitted after the initial retransmission timeout, 1 s by [RFC 6298 section 2.1](https://www.rfc-editor.org/rfc/rfc6298) ("the sender SHOULD set RTO <- 1 second"), which matches the 1 s step in the hop timings.
- In 9 of 18 runs exactly 10 buys got a 503: Orders' client for Inventory uses the standard resilience pipeline, whose concurrency limiter allows 1,000 calls and has a queue of 0 (Microsoft Learn, "Standard resilience handler defaults": "Queue: 0, Permit: 1_000"). That is a bug, not noise.

The fixes: a queue of 1,000 on that limiter in `AddServiceClient` (shared, so Inventory's client for Catalog has it too). **The queue's worst case is about 60 s:** the standard handler lists the rate limiter first (outermost) and the total timeout second ([table](https://learn.microsoft.com/dotnet/core/resilience/http-resilience#standard-resilience-handler-defaults)), so a call can wait for a permit (each holder is bounded by the 30 s total timeout) and then run up to 30 s; the caller's token cancels a queued wait, and for a Kafka saga handler that time is spent inside the inbox transaction. The owner kept the queue because it removes the 503s, a one-shot warm-up that keeps Orders' `/health/ready` unhealthy until the OpenID metadata, the keys, the token and one call to Inventory have worked once, and Kestrel's listen backlog of 4,096 in `AddServiceDefaults` (default 512, from `SocketTransportOptions.Backlog` in the ASP.NET Core source; [listen(2)](https://man7.org/linux/man-pages/man2/listen.2.html): a larger value "is silently capped" to `net.core.somaxconn`, whose default is 4096 since Linux 5.4; `docker run --rm mcr.microsoft.com/dotnet/aspnet:10.0 cat /proc/sys/net/core/somaxconn` printed 4096 on the Mac). The owner then decided to split what the rule measures: the 1 s rule is for a steady arrival rate, and the burst keeps every correctness check with a soft latency bound. The gateway has no warm-up: its first requests were not shown to wait for it.

Three runs on the Mac after the fixes, each from a fresh `down -v` and `up -d --build --wait`, then 60 seconds, then k6 with the default thresholds (`P99_MS=1000`, `BURST_P99_MS=3000`). "Load" is the 1-minute load average from `uptime` before k6 started. All three runs: exit code 0, every threshold passed, 7,733 to 7,734 of the same number of checks passing, exactly 10 winners with copy numbers 1 to 10 in both editions, 990 `sold-out`, no 5xx, no dropped iteration, `late_start_ms` negative for every VU, `ListenOverflows` 0 at the gateway, Orders and Inventory after the run, and no `OnRateLimiterRejected` in Orders' log.

| Run | Load | burst reserve p50 / p95 / p99 | steady reserve p50 / p95 / p99 | login p50 / p99 | pay p50 / p99 (20 calls) | poll p50 / p99 | setup |
|---|---|---|---|---|---|---|---|
| 1 | 4.1 | 810 ms / 873 ms / 881 ms | 9.4 ms / 18 ms / **47 ms** | 1.33 s / 2.64 s | 302 ms / 530 ms | 6.6 ms / 20 ms | 4.0 s |
| 2 | 4.7 | 786 ms / 855 ms / 861 ms | 8.9 ms / 29 ms / **219 ms** | 1.25 s / 2.41 s | 293 ms / 597 ms | 7.9 ms / 11 ms | 3.7 s |
| 3 | 3.7 | 938 ms / 996 ms / 1.00 s | 9.0 ms / 15 ms / **25 ms** | 1.31 s / 2.54 s | 310 ms / 585 ms | 5.1 ms / 14 ms | 3.7 s |

Before the fixes the burst's reserve p99 was 1.44, 2.08 and 1.57 s (table below), and 1.2 s in a debugging run. A debugging run of the finished code with loose thresholds, load 6.7, gave a burst p99 of 927 ms and a steady p99 of 254 ms. The burst now fits under 1 s on the Mac in these runs, but it stays a soft bound (3 s) because the diagnosis measured the same code between 1.3 and 3.0 s under other Mac loads. Peak memory (`docker stats`, MiB, highest of the three runs): Keycloak 750, Kafka 527, k6 492 (limit 1 GB), Orders 289, Inventory 264, PostgreSQL 166, Gateway 168, Catalog 126, Payments 120, OpenTelemetry Collector 111, FakePay 56, Redis 9.

## Through the gateway before the fixes (Task 9, 2026-11-13)

Three runs on the Mac, each from a fresh `down -v` and `up -d --wait`, then 60 seconds, then k6 with the default `P99_MS=1000`. "Load" is the 1-minute load average from `uptime` just before k6 started; the Mac was not otherwise idle (other agents' tools, a browser). All three runs: exactly 10 orders `Completed` with copy numbers 1 to 10 in both editions, 990 `sold-out`, expired reservations back on sale, no 5xx, 2,159 of 2,159 checks passing, `late_start_ms` negative for every VU (the burst was simultaneous). **All three missed the rule of 1 s for reserve p99** and the run was reported to the owner without changing a threshold or a pool size.

| Run | Load | login p50 / p95 / p99 | reserve p50 / p95 / p99 | pay p50 / p95 / p99 (20 calls) | poll p50 / p95 / p99 | fakepay-pay p50 / p99 | setup |
|---|---|---|---|---|---|---|---|
| 1 | 6.5 | 1.14 s / 1.93 s / 2.00 s | 1.08 s / 1.36 s / **1.44 s** | 530 ms / 1.04 s / 1.04 s | 4 ms / 14 ms / 15 ms | 1.2 ms / 2.8 ms | 3.6 s |
| 2 | 4.2 | 1.34 s / 2.39 s / 2.44 s | 1.59 s / 2.07 s / **2.08 s** | 522 ms / 999 ms / 1.00 s | 10 ms / 30 ms / 34 ms | 3.2 ms / 5.0 ms | 4.2 s |
| 3 | 7.8 | 1.26 s / 2.13 s / 2.24 s | 1.51 s / 1.55 s / **1.57 s** | 418 ms / 802 ms / 802 ms | 7 ms / 22 ms / 31 ms | 1.4 ms / 6.2 ms | 4.3 s |

One earlier debugging run on a stack that was not freshly created, with `P99_MS=5000`, had reserve p99 1.2 s at load 4.

Peak memory (`docker stats`, sampled in a loop during each run; MiB, highest of the three runs): Keycloak 696 (limit 1 GB), Kafka 528, k6 380, Orders 253, Inventory 238, PostgreSQL 150, Gateway 133, Payments 122, Catalog 112, OpenTelemetry Collector 102, FakePay 52, Redis 8. Nothing was killed. The k6 service's limit is 1g.

The measured `reserve` is now `POST /api/orders` (gateway, Orders, Inventory's reserve, an Orders insert). Before the hop, Inventory alone ran 0.44 to 0.73 s (see below), so the extra hop and the second database cost about 0.7 to 1.4 s at p99 when 1000 buyers arrive in the same instant.

## Results before Task 9 (straight to Inventory)

The sections below measured Inventory directly, before the gateway and Orders were in the path.

Phase 1b, Task 3: reserve takes a caller-supplied id, looks it up before taking a copy and again when a reserve fails, and every call checks a JWT. ConditionalUpdate, Mac with other work running. "Load" is the 1-minute load average from `uptime` when the run started.

First measurement (commit 59baef1):

| Run | Load | reserve p99 | confirm p99 | Result |
|---|---|---|---|---|
| 1, first run after `up` | 12 to 14 | 1.09 s | not recorded | reserve threshold crossed |
| 2, same stack | 12 to 14 | below 1 s (not recorded) | below 1 s | passed |
| 3, same stack | 12 to 14 | 783 ms | 339 ms | passed |

After the review fix (commit a4ad119, which adds the second id lookup on every failed reserve; the 990 sold-out buyers now do it too):

| Run | Load | reserve p99 | confirm p99 | Result |
|---|---|---|---|---|
| 1 | 9.9 | 771 ms | 361 ms | passed |
| 2 | 8.3 | 716 ms | 351 ms | passed |
| 3 | 8.8 | 1.06 s | 448 ms | reserve threshold crossed |

Every run sold exactly 10 copies, numbered 1 to 10 in both editions, with 990 `sold-out`, no 5xx and all 59 checks passing. The threshold was not changed. Reserve p99 for 1000 simultaneous buyers sits between about 0.7 s and 1.1 s on this Mac, so a single run near 1 s is noise or a real regression only when it repeats.

#97: ConditionalUpdate reserves in one statement and looks the id up only when that statement took no copy (ADR 0013, "Amendment, 2026-11"). One session on the Mac, 2026-11-13, other work running; the stack now includes Payments and FakePay. Every run is a fresh `down -v` and `up -d --wait`, then 60 seconds before k6 starts (except base run 1), with `P99_MS=5000` so every run finishes. "Load" is the 1-minute load average from `uptime` just before k6 started. Runs are in the order they ran. "Before Task 3" is Inventory at c63e6c0 (no id lookups, no JWT check) in the same stack and with the same k6 script.

| Run | Inventory | Load | reserve p99 | reserve median | confirm p99 |
|---|---|---|---|---|---|
| base 1, no 60 s pause | Task 3 (a77c6d1) | 11.1 | 1.26 s | 988 ms | 647 ms |
| base 2 | Task 3 | 6.7 | 1.12 s | 900 ms | 602 ms |
| base 3 | Task 3 | 7.6 | 1.03 s | 736 ms | 596 ms |
| new 1 | this change (d956d3a) | 4.1 | 727 ms | 566 ms | 427 ms |
| new 2 | this change | 5.5 | 436 ms | 376 ms | 286 ms |
| pre 1 | before Task 3 (c63e6c0) | 6.9 | 586 ms | 477 ms | 465 ms |
| new 3 | this change | 8.8 | 663 ms | 580 ms | 360 ms |
| pre 2 | before Task 3 | 8.2 | 657 ms | 502 ms | 407 ms |
| base 4 | Task 3 | 7.1 | 992 ms | 834 ms | 402 ms |
| pre 3 | before Task 3 | 6.0 | 295 ms | 218 ms | 259 ms |

Every run sold exactly 10 copies with 990 `sold-out`, no failed request and every check passing. Reserve p99 with this change, 0.44 to 0.73 s, is back in the range of the code before Task 3, 0.30 to 0.66 s, and below Task 3, 0.99 to 1.26 s; the medians show the same (376 to 580 ms, 218 to 502 ms, 736 to 988 ms). A run varies by a few hundred milliseconds on this Mac (before Task 3: 295 ms and 657 ms), so compare ranges, not single runs. CI's `P99_MS` is 3500 by the owner's decision (guard against gross regressions).

CI numbers for the same code (head 49cba7a, run 43358510750, three attempts, `P99_MS` 2000 at the time): reserve p99 1.95 s (pass), 1.62 s (pass), 2.75 s (fail at 2000). The runner is slower and noisier than the Mac, so the numbers above and these are not comparable one to one.
