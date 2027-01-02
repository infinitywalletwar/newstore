# The cluster on kind: scripts and commands

Every script in this folder and every command for a session on the cluster.

- Who may run the cluster, and when: [`AGENTS.md`](../../AGENTS.md), "On the Mac". Compose and the cluster never run
  at the same time, one task at a time owns the Mac's cluster, and the cluster belongs to the checkout that created
  it.
- The rules for charts, pins, secrets and memory: [`.claude/rules/cluster.md`](../../.claude/rules/cluster.md).
- Why it is built this way: ADR 0028 to ADR 0036 in [`docs/adr/`](../../docs/adr/).

## Start, stop, delete

Stop Compose first (`docker compose down`): `up.sh` refuses to start beside it.

| Script | What it does |
|---|---|
| `deploy/kind/up.sh [--values load\|e2e] [--from <step>] [--only <step>]` | Creates the registry and the cluster if missing, then installs each step with `helm upgrade --install` and waits. Safe to run again. It prints the time each step took. |
| `deploy/kind/down.sh [--registry]` | Deletes the cluster; with the flag, the registry container and its images too. |
| `deploy/kind/stop.sh` and `deploy/kind/start.sh` | Stop the three node containers to free their memory, and start them again with everything on them (about a minute, ADR 0028). `start.sh` refuses to start beside Compose, as `up.sh` does. |
| `deploy/kind/images.sh` | Builds every image with `docker compose build` and pushes it to the registry as `localhost:5001/newstore/<name>:<tag>`. Its last line is the tag. |

- Start it, or bring it up to date after a change: `deploy/kind/up.sh`. It takes 13 to 18 minutes in CI (runs
  51379330021 and 51391140167).
- `--values load` (the load test and the proofs) or `--values e2e` (the browser tests) adds each chart's test values.
  CI picks one per job and never switches.
- `deploy/kind/up.sh --only services` rebuilds the images and upgrades every service's release.
- `deploy/kind/up.sh --only observability` loads the dashboards.
- Delete it: `deploy/kind/down.sh`. Free its memory for a while and keep everything: `deploy/kind/stop.sh`, then
  `deploy/kind/start.sh`.

## Reach it

Ports on the Mac, all on 127.0.0.1:

| Port | What |
|---|---|
| 8443 | The Gateway, HTTPS: the app at `https://localhost:8443` |
| 8180 | Keycloak, through the Gateway: `http://localhost:8180` |
| 4566 | Floci |
| 8105 | FakePay |
| 3000 | Grafana: `http://localhost:3000` |
| 9090 | Prometheus |
| 5001 | The registry |

No service has a port of its own on the cluster. One service, as an operator would reach it:

```sh
kubectl -n newstore port-forward svc/catalog 8101:8080
```

To trust the front door with `curl`, copy the cluster's CA:

```sh
kubectl get secret newstore-ca -n cert-manager -o jsonpath='{.data.tls\.crt}' | base64 -d > ca.crt
curl --cacert ca.crt https://localhost:8443/healthz
```

## Look and undo

```sh
kubectl -n newstore get pods -o wide
kubectl -n newstore logs deploy/<name>
helm -n newstore history <release>
helm -n newstore rollback <release>
```

`helm rollback` goes to the previous revision; name a revision to pick another. Each service is its own release
(`deploy/kind/services.txt`); FakePay's is in `stubs`.

## Checks without a cluster

CI's `charts` job runs them: `deploy/helm/tests/check-charts.sh`, `deploy/helm/tests/check-budget.sh` and
`deploy/helm/tests/check-secrets.sh`.

- `check-budget.sh` also prints the two workers' free room at rest and fails when it is under twice the largest pod
  that starts at rest, under twice catalog's Job or surge pod beside the rollback proof's third copies, or under a
  quota's headroom (`.claude/rules/cluster.md`, "The memory rule"). A planted object or values file shows a failure
  without a cluster: `check-budget.sh --objects <manifest.yaml>` or `check-budget.sh <values.yaml>`.

## The smoke checks

As `kind-smoke` runs them against the cluster:

```sh
tests/smoke/front-door.sh https://localhost:8443 ca.crt
tests/smoke/routing.sh https://localhost:8443 ca.crt
tests/smoke/seed.sh https://localhost:8443/api http://localhost:4566 ca.crt
tests/smoke/views.sh https://localhost:8443 ca.crt
```

## What each check proves

CI's `kind-smoke` runs the first four.

- `deploy/kind/check-cluster.sh`: proves the nodes, the fence (with the API server's `GOMEMLIMIT`, ADR 0028), and
  `newstore`'s LimitRange, quota, pod security and default-deny policy by what each refuses.
- `deploy/kind/check-data.sh`: proves the secret store and the data layer from pods.
  - Every `ExternalSecret` synced, a role refused by another service's database, Redis's password and its memory
    bound, and that a pod without the client label cannot open Floci's, Postgres's, Kafka's or Redis's port.
  - A pod that `newstore`'s quota refuses is tried again for up to 6 minutes (`apply_within_quota` in `lib.sh`),
    because the autoscalers' extra copies share the quota.
- `deploy/kind/check-policies.sh [--values load|e2e]`: for each line of `deploy/kind/paths.txt`, a throwaway pod with
  the caller's labels tries the callee's port; an `allow` line must connect and a `deny` line must not. It prints the
  table.
  - It first waits until every autoscaler is at its minimum: its probes share `newstore`'s quota with the
    autoscalers' extra copies (ADR 0035).
  - The pods start in batches of 32 (512 MiB of requests), and each batch is read and deleted before the next: all
    67 of `newstore`'s at once would not fit beside Community's copy (ADR 0039).
- `deploy/kind/check-stop.sh <namespace> <deployment> [<pod>]`: deletes one of the workload's pods and proves it is
  gone within 15 s, with the host's shutdown line in its log, and that its replacement becomes ready. `kind-smoke`
  runs it for the courier and the worker.
- `deploy/kind/check-images.sh`: checks every pin of `versions.env`, and every image an add-on chart names at its
  pin, with `docker buildx imagetools inspect`: each must have `linux/arm64` (the Mac) and `linux/amd64` (CI).

## Load tests on the cluster

The scripts are those of `tests/load/`. [`tests/load/README.md`](../../tests/load/README.md), "last-copy.js on kind",
has the measurements and the reasons behind every bound here.

- `deploy/kind/k6.sh <script> [-e NAME=value …]`: runs a script of `tests/load/` as the Job `k6` in `newstore`,
  follows its log and exits with its result. The cluster must be up with `--values load`.
  - It first waits (up to 7 minutes) until every autoscaler is back at its minimum, because the Job's 512 MiB comes
    from the same quota headroom as the autoscalers' extra copies (ADR 0035).
- `deploy/kind/k6-front-door.sh [--summary <file>] <script> [-e NAME=value …]`: runs the same script from k6 in a
  container on the host's network, through `https://localhost:8443`, and exits with k6's code. `--summary` keeps k6's
  summary as JSON.
  - It runs with the Job's environment (`deploy/kind/k6-job.yaml`) without the Job's own `STEADY_VUS`
    (`k6_front_door_env` in `lib.sh`), so its steady load gets the VUs CI's bound needs.
  - kind's latency gate for `last-copy.js` runs here, with `LATENCY_BOUNDS=steady` and CI's steady bound: the burst's
    p99 is printed against 8 s and only warns when over (`report_latency` in `tests/load/lib.sh`; the owner,
    2026-12-23).
  - On a CPU model listed in `slow_cpu_models` (the AMD EPYC 7763) CI passes `LATENCY_BOUNDS=report` instead, so the
    steady bound and the drops only warn too, and correctness still gates; an unknown model gates (the owner,
    2026-12-24; ADR 0036).
- The Job gates correctness only, because on GitHub's AWS-hosted runners the pod network between the gateway and the
  Job's pod stalls (ADR 0036, #261).
  - On an AWS-hosted runner CI's Job step does not block: it prints the Job's result as a warning naming #261.
  - Everywhere else, and when the runner's cloud cannot be read, it blocks.

## The autoscalers' proof

`deploy/kind/autoscaling-proof.sh` proves these, in this order (ADR 0035):

1. Five HPAs read their metrics (KEDA makes Delivery's) and every autoscaler is at its minimum, checked from 45 s
   after the load test's Job ended, or at once when no Job ran.
2. A backlog on `delivery.positions` that Delivery cannot read yet (Kafka's producer tool, in transactions of 30 s,
   #292) takes Delivery from 2 to 3. It fails unless the lag, judged from the HPA's own status, asks for the third
   copy, whether or not CPU asked first.
3. 200 searches a second through the front door take an HTTP service from 2 to 3 copies. The order is deliberate,
   so that the HTTP services' third copies do not hold the quota Delivery's needs.
4. Every autoscaled Deployment returns to 2.

- CI's `kind-autoscale` runs it on a cluster of its own, right after `up.sh`, so no Job ran there. In `kind-smoke`,
  after the load test, it took about 12 minutes, most of it two waits for the HPAs' 300 s window.
- `kind-smoke` still waits, after its load test and before its rolling restart, until every autoscaler is at its
  minimum, from 45 s after the Job ended, so the surge pods have room in the quota.
- A run that fails or is stopped clears the backlog it made, or says to run
  `deploy/kind/autoscaling-proof.sh --clear`.

## The three proofs under a steady load

ADR 0034. Each runs `tests/load/rollout.js` (50 searches a second for 120 s through `https://localhost:8443`) with k6
in a container on the host's network, and fails on one failed request or one 5xx, and on one dropped arrival
everywhere but in the drain, where dropped arrivals are a warning (#258; the owner, 2026-12-30). The cluster must be
up with `--values load`. CI's `kind-smoke` runs all three on every pull request, `rollout-proof.sh` without `--drain`.

- `deploy/kind/rollout-proof.sh [--drain]`: a rolling restart of `gateway` and `catalog`, and with `--drain` a drain
  of `newstore-worker2`.
  - It refuses to start unless every workload whose budget allows one copy down has two ready copies.
  - It fails when a consumer group still lags after 2 minutes or a container restarted (and prints why).
  - With `--drain` it refuses to drain unless `newstore-worker` has room for the largest budgeted pod on
    `newstore-worker2` (exit 3, "no room: placement"), prints each eviction a budget refused, and exits 4 when the
    drain times out.
  - It prints k6's counts on every run (`judge_load` in `lib.sh`): requests, failed, 5xx, dropped arrivals of all
    arrivals, the slowest request.
  - With `--drain` dropped arrivals do not fail it: they are a warning that names #258, the count, the slowest
    request and the runner's cloud and CPU model, because on GitHub's runners the drain starves the runner's CPU and
    k6 drops arrivals while no request fails (ADR 0034, the note of 2026-12-30).
  - The drain is not a gate: `nightly.yml`'s job `kind-drain` runs it on a fresh cluster, because a drain leaves
    `newstore-worker` too full for another, and only when the workflow is started by hand (`workflow_dispatch`:
    `gh workflow run nightly`, on the owner's go-ahead), not on its schedule: of 12 runs 3 measured a drain, because
    the pods of the drained worker rarely fit on the kept one (#333; the owner, 2026-12-30).
- `deploy/kind/check-consumer-stop.sh`: deletes a pod of `orders` and of `delivery`; each leaves its consumer groups
  within 5 s of being gone, and Delivery's other copy keeps consuming positions.
- `deploy/kind/check-rollback.sh`: upgrades `catalog` with a readiness path that answers 404, with
  `--wait --rollback-on-failure`; the old pods keep serving and Helm puts the previous revision back.
  - It first waits (up to 7 minutes) until every autoscaler is at its minimum, then prints the nodes' memory: catalog's
    migration Job and then its new pod need 256 MiB each on one worker, the room the autoscalers' extra copies take
    (ADR 0034, the note of 2027-01-02).
  - `kind-smoke` runs it right after `check-policies.sh`, which waits for the same minimum before its probes, and
    before the stops, so there the wait is over at once.
  - When the rollback does not finish within `rollout status`'s 180 s, it prints the samples so far, catalog's pods
    with their nodes and `newstore`'s last 40 events before its FAIL line.
