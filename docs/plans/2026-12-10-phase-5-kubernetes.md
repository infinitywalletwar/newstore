# Phase 5: Kubernetes Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task. The `code-writer` agent (`~/.claude/agents/code-writer.md`) builds each task, and the main session reviews it before the owner sees the pull request. The tasks run in five waves, up to three at a time, each in its own git worktree and branch; see "Running tasks at once". Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The whole of newstore runs on a kind cluster, on the Mac and in CI, installed by one command, and the same tests pass against it: the browser tests, the smoke checks and the last-copy load test with two copies of Orders and of Inventory. A rolling update and a node drain drop no request, and two autoscalers are seen to act.

**Architecture:** A kind cluster with one control plane node and two workers, with each node's allocatable memory cut so the cluster can never take more than about 12 GiB. Operators run the stateful parts: CloudNativePG for Postgres and Strimzi for Kafka. Envoy Gateway (Gateway API) is the front door: it ends TLS with a cert-manager certificate, starts the trace and routes to a small Nginx that only serves files and to the YARP gateway, which stays the BFF. Secrets live in a secret store (Floci's Secrets Manager on kind, AWS in Phase 6) and reach pods through External Secrets. Each service is its own Helm release, built on one library chart that writes the probes, the shutdown, the security context and the network policy once. Compose stays the daily stack; kind is used in sessions, like AWS in Phase 6.

**Tech Stack:** as Phase 4, plus the pins below. The design's rule (call 8) is the newest release that is at least two weeks old on 2026-12-10, unless a newer one fixes something this phase needs. Each date was read from the project's release list on 2026-12-10.

| Component | Pin | Released | Note |
|---|---|---|---|
| kind | v0.33.0 (installed) | 2026-08-26 | |
| Node image | `kindest/node:v1.34.11@sha256:44e222ee2132dab25ff87301682f89eb82c7880ea3a1bf543bfe9708fd08d67d` | with kind v0.33.0 | Kubernetes 1.34, because kubectl v1.33.9 supports a server one minor version away ([version skew policy](https://kubernetes.io/releases/version-skew-policy/#kubectl)). |
| Helm | v4.3.2 (installed) | 2026-11-13 | v4.3.3 is four days old. |
| Registry | `registry:3.1.2` | 2026-09-24 | v3.1.3 and v3.1.4 are under two weeks old. The tag has `linux/arm64` and `linux/amd64`. |
| Gateway API CRDs | v1.6.1, from `oci://docker.io/envoyproxy/gateway-crds-helm` v1.10.0 | 2026-11-06 | [Envoy Gateway's matrix](https://gateway.envoyproxy.io/news/releases/matrix/): v1.10 with Gateway API v1.6.1 and Kubernetes v1.34 to v1.37. |
| Envoy Gateway | `oci://docker.io/envoyproxy/gateway-helm` v1.10.0 | 2026-11-06 | The design's v1.10.1 came out on 2026-12-10. |
| cert-manager | chart v1.21.3 | 2026-10-23 | |
| External Secrets Operator | chart 2.15.0 | 2026-11-10 | |
| CloudNativePG | chart 0.29.2, operator 1.30.2 | 2026-11-17 | **Changed from the design,** see "Found while writing this plan". PostgreSQL 18.7 on kind. |
| Strimzi | chart 1.3.1, Kafka 4.3.2 | 2026-11-04 | Compose stays on Kafka 4.4.0. |
| KEDA | chart 2.21.1 | 2026-11-15 | |
| metrics-server | chart 3.14.0, app 0.9.0 | 2026-08-19 | |
| kube-prometheus-stack | chart 94.1.0 (Prometheus operator v0.95.2, Prometheus v3.16.0) | 2026-11-26 | The design's 94.7.1 came out on 2026-12-10. Grafana's image tag is set to 13.3.2, the Compose version. |
| Loki | chart `loki` 21.6.2 from `https://grafana-community.github.io/helm-charts` | 2026-11-26 | The image tag is set to 3.7.11, the Compose version. |
| Tempo | chart `tempo` 3.2.1, same repository (Tempo 3.1.1) | 2026-10-21 | |
| OpenTelemetry Collector | chart `opentelemetry-collector` 0.183.2 | 2026-11-24 | The image tag is set to 0.166.0, the Compose version. |
| Keycloak, Redis, Floci, k6 | `quay.io/keycloak/keycloak:26.8.2`, `redis:8.12.0`, `floci/floci:2.6.0`, `grafana/k6:2.4.0` | | As `compose.yaml`. |
| Nginx for the app's files | `nginx:1.31.0-alpine` | | The same release as Compose's `nginx:1.31.0-alpine-otel`, without the OpenTelemetry module. Task 5 checks the tag. |
| kubeconform | `ghcr.io/yannh/kubeconform:v0.8.0`, in a container | 2026-06-04 | |

No new NuGet or npm package.

**Spec:** `.superpowers/sdd/2026-12-10-phase-5-kubernetes/phase-5-design.md` (a working file, ignored by git and deleted when the phase ends). The owner approved it on 2026-12-10; its last two sections, "The owner's answers" and "Calls made after the builder check", override anything earlier in it. This plan's pull request moves the design's decisions into [`README.md`](../../README.md) and the project-wide rules into [`AGENTS.md`](../../AGENTS.md), so after it merges those two are what to argue from. The owner can change any decision in this pull request.

All paths below are relative to the newstore repository root, `example/newstore/`. "The gateway" is our YARP BFF. "The Gateway" with a capital is the Gateway API object.

## What the design left open

| Input | Where it goes |
|---|---|
| Decision 1: the cluster, the fence, the ports | Task 1, ADR 0028 |
| Decision 2: namespaces, quotas, pod security | Task 1 (the objects), every chart task (its pods pass them) |
| Decision 3: a local registry, immutable tags | Task 1 (`images.sh`) |
| Decision 4: a library chart, one release per service | Task 3, ADR 0029 |
| Decision 5: one script, one versions file, no GitOps | Task 1 (`up.sh`, `versions.env`), ADR 0029 (the comparison with Helmfile and GitOps) |
| Decision 6: CloudNativePG; the connection budget | Task 4 (the cluster, databases, roles), Task 8 (the budget, ADR 0002 amended) |
| Decision 7: Strimzi | Task 4, ADR 0030 |
| Decision 8: Redis, Keycloak, Floci, FakePay | Task 4 (Redis, Floci), Task 6 (Keycloak, FakePay, ADR 0033) |
| Decision 9: Envoy Gateway; Nginx only serves files | Task 5, ADR 0032 |
| Decision 10: cert-manager, a self-signed CA | Task 5 |
| Decision 11: the gateway trusts a network, and a policy fences it | Task 2 (the setting), Task 5 (the policy, in the same pull request as the first use of the setting) |
| Decision 12: ConfigMaps; secrets from a store | Task 3 (ConfigMap and checksum), Task 4 (the store, ADR 0031) |
| Decision 13: migrations as a Helm hook; PID 1 | Task 3 |
| Decision 14: probes and shutdown | Task 2 (the host's side), Task 3 (the chart's defaults), Task 10 (the proof) |
| Decision 15: rollouts and disruption | Task 3 (strategy, budget and spread in the library chart), Task 10 (`rollout.js`, ADR 0034) |
| Decision 16: resources and autoscaling | Task 2 (the audit), Task 3 (templates), Task 11 (HPAs, the `ScaledObject`, ADR 0035) |
| Decision 17: network policies, deny by default | Task 1 (default-deny, and the proof that kindnet enforces it), each chart task (its allow rules), Task 8 (the audit of every path) |
| Decision 18: observability | Task 7 |
| Decision 19: CI | Task 1 (`kind-smoke`, the composite action), Task 3 (`charts`), Task 9 (`kind-e2e`), Task 12 (final shape, Compose e2e to nightly) |
| Decision 20: Compose for development, kind for a session | Task 1 (the guard, stop and start), AGENTS.md |
| Decision 21: "the same tests" | Task 2 (the checks become scripts both stacks call), Tasks 5 to 11 (each adds its rows to `kind-smoke`), Task 12 |
| Answer 1: the memory rule | Global Constraints; Task 1 proves the fence |
| Answer 2: kind's own load-test bounds, from three runs | Task 11 |
| Answer 3: two sprints | "Running tasks at once"; `docs/sprints/sprint-07.md` |
| Calls 1 to 8 | 1: Task 1 (port-forward and policies), Task 2 (scripts take an origin). 2 and 3: Task 1. 4: Task 3. 5: Task 2 lists, Task 11 uses. 6: Task 6. 7: Tasks 8 and 9 (`values-load.yaml`, `values-e2e.yaml`). 8: the table above. |
| "Not verified yet" | Each item is the first step of the task that depends on it, with its fallback. |
| The three thin subjects in Stage 5 (operators, External Secrets, KEDA) | The main session adds them to topics 01, 05 and 04 while wave A runs. |
| #92, the move to .NET 11 | Still waits. |

Found while writing this plan, and checked:

- **CloudNativePG 1.31.0 does not fit this cluster yet, and 1.30.2 has no PostgreSQL 19.** Version 1.31.0 came out on 2026-12-10, and its support table lists Kubernetes 1.35 to 1.37 as supported and 1.34 only under "Tested, but not supported" ([supported releases, v1.31.0](https://github.com/cloudnative-pg/cloudnative-pg/blob/v1.31.0/docs/src/supported_releases.md)). Version 1.30.2 (2026-11-17) supports Kubernetes 1.34, but PostgreSQL 15 to 18 only ([supported releases, v1.30.2](https://github.com/cloudnative-pg/cloudnative-pg/blob/v1.30.2/docs/src/supported_releases.md)), and its default image is `ghcr.io/cloudnative-pg/postgresql:18.7-system-trixie` ([versions.go](https://github.com/cloudnative-pg/cloudnative-pg/blob/v1.30.2/pkg/versions/versions.go)). PostgreSQL 19 on Kubernetes 1.34 needs 1.30.3, which also came out on 2026-12-10. So the plan pins chart 0.29.2 with operator 1.30.2 and **PostgreSQL 18.7 on kind**. Compose stays on 19.0, and the integration tests already run on `postgres:18.6` (`tests/Shared/NewStore.TestSupport/PostgresServer.cs`). The difference goes in ADR 0030 next to Kafka's. Task 12 opens a follow-up issue to move kind to 19 once 1.30.3 is two weeks old (2026-12-24). The owner can choose 1.30.3 now in this pull request.
- **In 1.30.2 a managed role takes its password from `passwordSecret`.** The design quoted 1.31's `password: {mode: secret}`. The 1.30.2 page shows `passwordSecret: {name: …}` ([declarative role management, v1.30.2](https://github.com/cloudnative-pg/cloudnative-pg/blob/v1.30.2/docs/src/declarative_role_management.md)).
- **Delivery's autoscaler stops at 3, not 4.** Delivery's API consumes `orders.orders`, which has 3 partitions (`OrderEvents.Partitions`), next to `delivery.positions` with 6. Call 5 sets the maximum to the smallest count, so it is 3.
- **One worker cannot hold everything, so a drain leaves pods Pending.** The pods on the two workers request about 8.6 GiB; one worker offers 5 GiB. While worker 2 is drained, its single-copy pods and the replacements of the second copies wait as Pending until it is uncordoned. That is expected. The proof asserts what a user sees: no failed request on the path that has two copies. Task 10 asserts first that each two-copy workload has a ready pod on worker 1.
- **The rollout test's k6 cannot run as a Job in the cluster.** A drain would evict it. It runs in a container on the host's network against `https://localhost:8443`, the address a browser uses. `kubectl drain` also needs `--delete-emptydir-data`, because every pod has an `emptyDir` for `/tmp` ([kubectl drain](https://kubernetes.io/docs/reference/kubectl/generated/kubectl_drain/)).
- **The gateway's chart moves from Task 8 to Task 5.** Envoy Gateway's traffic policies name their target with a local reference (`targetRefs`, [API reference](https://gateway.envoyproxy.io/docs/api/extension_types/)), so the 413 and 503 policies sit in `newstore` next to the gateway's routes. Task 5's two unverified items (Envoy's own 503, the forwarded headers) also need a real gateway pod behind the route.
- **Two test projects read the realm file.** `tests/Gateway.Tests` and `tests/Security.Tests` link `deploy/compose/keycloak/newstore-realm.json` into their output, import it into a Keycloak container and read client secrets from it (`RealmFile.ClientSecret`). Task 6 moves the file and gives those containers the same variables Compose gets.
- **`observability` cannot enforce the `baseline` pod security level.** The collector's agent mounts the node's log directory, and "HostPath volumes must be forbidden" at that level ([Pod Security Standards](https://kubernetes.io/docs/concepts/security/pod-security-standards/)).
- **The host's shutdown timeout is already 30 s.** "The default value is 30 seconds" ([Generic Host, shutdown timeout](https://learn.microsoft.com/aspnet/core/fundamentals/host/generic-host#shutdown-timeout)). Task 2 sets it in code anyway, so the number next to `terminationGracePeriodSeconds` is written down.
- **A network in the trusted list may need its IPv6 form.** "If the server is using dual-mode sockets, IPv4 addresses are supplied in an IPv6 format" ([proxy servers and load balancers](https://learn.microsoft.com/aspnet/core/host-and-deploy/proxy-load-balancer#forwarded-headers-middleware-options)). Task 2 has a test for a sender in that form.
- **Compose builds the last stage of `web/Dockerfile`.** A second target for the files-only image must not become the default, so Compose's `nginx` service names its target.
- **The Mac has no `yq`.** It has `jq`, and `/usr/bin/ruby` with the `yaml` and `json` libraries. Chart assertions turn rendered YAML into JSON with Ruby and assert with `jq`. Task 3 checks that the CI runner has Ruby; the fallback is a pinned `yq` container.

## Global Constraints

`AGENTS.md` binds every step. This section adds what is specific to Phase 5.

- **Every walkthrough has at least one Mermaid diagram** of what the task adds, with a few sentences under it, and **ends with three interview questions** its work answers; each task names both. **Each task names the Stage 5 topic** to read before reviewing it (`~/Dev/stdy/roadmap/stage-5-kubernetes/`). **Every claim about a tool's behaviour links its documentation** or shows the command that proved it.
- **The Mac's rules.** Installed and allowed: kind v0.33.0, Helm v4.3.2, kubectl v1.33.9, Docker, `jq`, `curl`. Nothing else is installed: no Homebrew, no `sudo`, no browser, `npm ci --ignore-scripts` only. Any other tool runs in a container or as a chart in the cluster. Never `docker compose down -v`.
- **Other projects are never touched.** The containers of the Compose projects `sql-labs` and `azure-local` are never stopped, restarted or removed.
- **One task at a time owns the Mac's cluster** ("Running tasks at once"). **Compose and kind never run together:** they use the same ports and the same memory.
- **The memory rule** (the owner's answer 1), in MiB:
  1. Requests fit: the sum of memory requests plus Kubernetes itself (1,650, an estimate Task 1 replaces with a measurement) stays under 12,288 (12 GiB). The design's table comes to 10,294 with Kubernetes included.
  2. Limits may overcommit: the table's limits come to 15,258, and the ceiling is 15,308 (≈14.95 GiB). The owner raised it from 14,541 by 256 on 2026-12-16, for the Envoy Gateway controller's second copy (Task 10, ADR 0032), by 128 on 2026-12-17, for catalog's 256 MiB after its OOM kills on kind, by 128 on 2026-12-21, for Tempo's 512 MiB (Task 11, ADR 0035), and by 255 on 2027-01-02, for Community's one copy (Phase 8a Task A2, ADR 0039).
  3. The fence: pods on the control plane node get at most 1,536, pods on each worker at most 5,120. With 450 for the three kubelets that is 12,226 (11.94 GiB) at most.
- **Requests and limits per pod** (memory in MiB as request / limit; these are the charts' values):

  | Group | Pods × request / limit |
  |---|---|
  | newstore | gateway 2 × 256 / 256; web 2 × 32 / 32; catalog 2 × 256 / 256 (192 until Task 11's OOM kills); inventory 2 × 320 / 320; orders 2 × 320 / 320; payments 1 × 192 / 192; media 1 × 256 / 256; media-worker 1 × 256 / 1,536 (512 / 1,536 until 2027-01-02, ADR 0035); delivery 2 × 256 / 256; delivery-courier 1 × 160 / 160; community 1 × 256 / 256 (Phase 8a Task A2); fakepay 1 × 96 / 96 |
  | Data and identity | Postgres 384 / 512; Kafka 768 / 1,024 (heap 512); Redis 128 / 128 (64 / 128 until 2026-12-31, ADR 0043); Keycloak 640 / 1,024; Floci 256 / 512 |
  | Operators and add-ons | CloudNativePG 100 / 200; Strimzi 256 / 384; Envoy Gateway controller 2 × 128 / 256 (two copies from Task 10); Envoy proxy 2 × 96 / 192; cert-manager (3 pods) 128 / 256 in all; External Secrets (3) 160 / 288 in all; KEDA (3) 224 / 384 in all; metrics-server 48 / 96 |
  | Observability | Prometheus 320 / 512, and in its pod the config reloader 16 / 32 (Task 7); Prometheus operator 64 / 128; kube-state-metrics 32 / 64; Grafana 256 / 384; Loki 192 / 384; Tempo 192 / 512 (384 until Task 11's OOM kills); collector 128 / 256; collector agent 3 × 48 / 96 |
  | Comes and goes | k6 Job 512 / 1,024; one surge pod per rollout; autoscalers' extra copies; migration Jobs |

  A .NET pod's memory request equals its limit. It has a CPU request (50m to 200m) and no CPU limit, and sets `DOTNET_PROCESSOR_COUNT=2`. The media worker is the exception: a low request, a high limit, and a CPU limit as in Compose.
- **If the measured numbers do not fit,** cut in this order and say so: (1) the collector agents run on the workers only; (2) the External Secrets webhook and cert controller are off on kind; (3) one worker, and the drain exercise becomes a rolling update only; (4) Keycloak returns to `start-dev`. A cut or a fallback that removes the second copies of the request path (cut 3 does) **stops and asks the owner** (call 2). A limit raised after an OOM kill changes the table in the same pull request; past a ceiling it stops and asks.
- **No newstore pod runs on the control plane node** (its taint stays). If Task 1 measures the static pods above 1,536, the control plane's allocatable goes up and the difference comes off the workers' unreserved headroom, not off a service (call 3).
- **Ports on the Mac,** all on `127.0.0.1` only: 8443 (the front door), 8180 (Keycloak, through the Gateway), 4566 (Floci), 8105 (FakePay), 3000 (Grafana), 9090 (Prometheus), 5001 (the registry). No per-service port: a check that needs one uses `kubectl port-forward` (call 1).
- **The front door** is `https://localhost:8443`, always `localhost`. Its role name in telemetry is `front-door`, on both stacks.
- **Images** are `localhost:5001/newstore/<name>:<tag>`; the tag is the git short SHA, with `-dirty-<8 hex of the diff's hash>` when the tree has uncommitted changes. `imagePullPolicy: IfNotPresent`. Never `latest`, never `local` in a chart.
- **Every image has `linux/arm64` and `linux/amd64`,** checked with `docker buildx imagetools inspect`. **Every version is pinned** in `deploy/kind/versions.env`; a chart or a script never names a version itself.
- **No secret value in git,** a values file included. Secrets are made by the seed Job with random values and reach pods through External Secrets. Two known exceptions, both test data and both named in ADR 0031: the realm's sample users, and Floci's fixed access key (Task 4 decides its form).
- **Probes and shutdown,** the same for every .NET workload: `startupProbe` and `livenessProbe` on `/health/live`, `readinessProbe` on `/health/ready`. Startup: every 2 s, 30 failures (about a minute). Liveness: every 10 s, 3 failures. Readiness: every 5 s, timeout 4 s (above the check's own 3 s, ADR 0001), 2 failures. `preStop` sleep 5 s, the host's `ShutdownTimeout` 30 s, `terminationGracePeriodSeconds: 45`. Sleep plus shutdown is less than the grace period.
- **Rollouts:** `RollingUpdate` with `maxUnavailable: 0` and `maxSurge: 1`. A PodDisruptionBudget with `maxUnavailable: 1` for a workload with two or more copies, none for one copy. Soft spread over nodes (`kubernetes.io/hostname`, `ScheduleAnyway`).
- **Who scales:**

  | Workload | Copies | Scales by |
  |---|---|---|
  | gateway, catalog, orders | 2 to 3 | HPA, CPU at 70 % of the request |
  | inventory | 2 (2 to 3 until Phase 8a Task A2, 2027-01-02) | HPA, CPU at 70 % of the request, maximum 2 |
  | delivery | 2 to 3 | KEDA: lag of `NewStore.Delivery.delivery.positions` on `delivery.positions`, and CPU |
  | web | 2 | fixed |
  | payments, media, media-worker, delivery-courier, fakepay, community (Phase 8a) | 1 | fixed |

  A workload has an HPA or a `ScaledObject`, never both ([KEDA FAQ](https://keda.sh/docs/2.21/reference/faq/)). An autoscaler's maximum never exceeds the partition count of the smallest topic the workload consumes.
- **Postgres connections.** `max_connections` is 250. The pool size is part of each workload's connection string (`Maximum Pool Size`), and each pod adds 2 for readiness (ADR 0001). The budget counts the autoscaler's maximum plus one surge pod:

  | Workload | Pool | Pods at most | Connections |
  |---|---|---|---|
  | orders | 10 | 4 | 48 |
  | inventory | 10 | 3 (4 until Phase 8a Task A2) | 36 |
  | catalog, delivery | 5 | 4 | 28 each |
  | payments, media | 8 | 2 | 20 each |
  | media-worker, delivery-courier | 4 | 2 | 12 each |
  | community (Phase 8a Task A2) | 5 | 2 | 14 |
  | Keycloak | 15 | 1 | 15 |
  | Migration Jobs, the operator and superuser slots | | | 15 |
  | **Total** | | | **248** (246 until Phase 8a Task A2, ADR 0002) |

  Task 8 owns these numbers and may trade between rows inside 250, with the reason in ADR 0002.
- **Kafka on kind:** one dual-role node; `default.replication.factor`, `min.insync.replicas` and the internal topics' factors are 1; topics are not created on first use; one plain listener on 9092. The values are 3 and 2 on EKS.
- **The load test's bounds on kind in CI** start at `P99_MS=3500` and `BURST_P99_MS=8000`. If kind misses them, Task 11 measures three runs and sets kind's own bounds with an ADR (answer 2). Compose's bounds do not change. No other assertion of any test changes.
- **CI:** the kind jobs pin kind v0.33.0 and Helm v4.3.2, have a 40-minute limit (the aim is under 25) and print `df -h`. One job applies one values set (`load` or `e2e`) at install and never switches.
- **ADR numbers,** assigned here: 0028 Task 1 (the cluster on kind), 0029 Task 3 (one chart per service, installed by a script), 0030 Task 4 (operators for Postgres and Kafka), 0031 Task 4 (secrets from a store), 0032 Task 5 (Envoy Gateway in the cluster), 0033 Task 6 (Keycloak in production mode, without its operator), 0034 Task 10 (rollouts without a dropped request), 0035 Task 11 (autoscaling), and 0036 Task 11 only if kind needs its own load-test bounds. Amended: 0024 (Tasks 2 and 5), 0005 (Task 3), 0002 (Task 8), 0027 (Task 7), 0025 (Task 11).
- **.NET stays on 10:** SDK 10.0.404.

## Contracts

Fixed here so that the tasks of one wave can run at once. A task that finds one of these unworkable stops and asks the main session; it doesn't change the shape on its own.

**The cluster (Task 1).** Its name is `newstore`, so the kubectl context is `kind-newstore` and the nodes are `newstore-control-plane`, `newstore-worker` and `newstore-worker2`. `newstore-worker` carries the node label `newstore/stateful=true`; pods with a volume select it. The pod network is `10.244.0.0/16`, set in the cluster file ([pod subnet](https://kind.sigs.k8s.io/docs/user/configuration/#pod-subnet)). The registry container is `kind-registry`.

| Port on the Mac | Node port | What |
|---|---|---|
| 8443 | 30443 | the Gateway's `https` listener |
| 8180 | 30180 | the Gateway's `keycloak` listener |
| 4566 | 30566 | `floci` |
| 8105 | 30105 | `fakepay` |
| 3000 | 30300 | Grafana |
| 9090 | 30090 | Prometheus |

**`deploy/kind/` (Task 1 creates; later tasks add lines):**

| File | Interface |
|---|---|
| `versions.env` | One `NAME=value` per pin: `KIND_NODE_IMAGE`, `REGISTRY_IMAGE`, `GATEWAY_CRDS_VERSION`, `ENVOY_GATEWAY_VERSION`, `CERT_MANAGER_VERSION`, `EXTERNAL_SECRETS_VERSION`, `CNPG_CHART_VERSION`, `STRIMZI_VERSION`, `KEDA_VERSION`, `METRICS_SERVER_CHART_VERSION`, `KUBE_PROMETHEUS_STACK_VERSION`, `LOKI_CHART_VERSION`, `TEMPO_CHART_VERSION`, `OTEL_COLLECTOR_CHART_VERSION`, `KUBECONFORM_IMAGE`, `K6_IMAGE`, and one `…_IMAGE` per image a chart of ours names. |
| `up.sh [--values load\|e2e] [--from <step>] [--only <step>]` | Runs the steps `cluster`, `addons`, `stubs`, `platform`, `observability`, `services` in order, each with `helm upgrade --install` and a wait. Safe to run again. `--values load` adds each chart's `values-load.yaml` where one exists and turns on the platform's `loadTest` part; `--values e2e` adds each `values-e2e.yaml`. Refuses to start while the Compose project `newstore` has running containers. |
| `down.sh [--registry]` | Deletes the cluster; with the flag, the registry container too. |
| `stop.sh`, `start.sh` | Stop and start the three node containers, if Task 1 finds that a restart works. |
| `images.sh` | `docker compose --profile kind build`, then tags and pushes every image; prints the tag on its last line. |
| `services.txt` | One release per line, in install order: `<release> <namespace> <chart directory>`. A task that adds a service adds a line. |
| `k6.sh <script> [-e NAME=value …]` (Task 8) | Runs a script from `tests/load/` as the Job `k6` in `newstore`, follows its log and exits with the Job's result. |
| `rollout-proof.sh` (Task 10) | The rollout proof of Decision 15. |

**Namespaces (Task 1 creates all of them, in the release `platform-base`):**

| Namespace | Holds | Pod security (enforce) | Quota: requests / limits, MiB |
|---|---|---|---|
| `newstore` | our services | `restricted` | 5,120 / 7,840 (6,912 until wave C's Media worker, 7,488 until catalog's 256 MiB, Task 11; 5,120 / 7,616 until Community's one copy, Phase 8a Task A2; 5,280 / 7,840 from then until `media-worker`'s request went to 256 MiB the same day, ADR 0035) |
| `data` | Postgres, Kafka, Redis | `restricted`; Task 4's fallback is `baseline` | 1,408 / 1,920 |
| `identity` | Keycloak | `baseline` | 704 / 1,088 |
| `stubs` | Floci, FakePay, the seed Job | `baseline` | 448 / 768 |
| `edge` | the Gateway, its certificate and its client policy; no pods | `restricted` | none |
| `observability` | the collectors, Prometheus, Loki, Tempo, Grafana | `privileged` (the agent's host path) | 1,408 / 2,688 (2,560 until Tempo's 512 MiB, Task 11) |
| one per operator | `envoy-gateway-system`, `cert-manager`, `external-secrets`, `cnpg-system`, `strimzi`, `keda` | the chart's own | none |

Each quota is the namespace's pods at rest plus its headroom; `newstore` has 1,024 of requests for the k6 Job, a surge pod and autoscalers (1,248 until catalog went to 256 MiB on 2026-12-17, Task 11; 1,120 until Community's one copy on 2027-01-02, Phase 8a Task A2). Each namespace with a quota has a `LimitRange` whose defaults are 64 / 128 MiB and a 50m CPU request. `newstore` and `identity` carry the label `newstore/routes=allowed`, which lets their routes attach to the Gateway. `newstore`, `data`, `identity` and `stubs` have a default-deny policy for ingress from Task 1 on; every task adds the allow rules its pods need.

**Addresses inside the cluster:**

| What | Address |
|---|---|
| Postgres (the `Cluster` named `postgres`) | `postgres-rw.data:5432` |
| Kafka (the `Kafka` named `kafka`, node pool `dual-role`) | `kafka-kafka-bootstrap.data:9092` |
| Redis | `redis.data:6379` |
| Keycloak | `http://keycloak.identity:8080`; management and health on 9000 |
| Floci | `http://floci.stubs:4566` |
| FakePay | `http://fakepay.stubs:8080` |
| The collector | `http://collector.observability:4317`; its agents are `collector-agent` |
| A service of ours | `http://<workload>:8080` inside `newstore` |

**Secrets (Task 4 creates every row, except `k6-keycloak-admin`, which is Task 8's; a chart only names the Secret it reads):**

| Key in the store | Kubernetes Secret, and its keys |
|---|---|
| `newstore/postgres/<role>` for `catalog`, `inventory`, `orders`, `payments`, `media`, `delivery`, `keycloak` | `data/postgres-role-<role>` (`kubernetes.io/basic-auth`: `username`, `password`). For each workload with a database, `newstore/<workload>-db` with `connection-string`: the host, the database, the role, the password and the workload's pool size. Eight of them: `catalog-db`, `inventory-db`, `orders-db`, `payments-db`, `media-db`, `media-worker-db`, `delivery-db`, `delivery-courier-db`. For Keycloak, `identity/keycloak-db` (`username`, `password`). |
| `newstore/redis` | `data/redis-auth` (`password`); `newstore/redis-connection` (`connection-string`) |
| `newstore/keycloak/admin` | `identity/keycloak-admin` (`username`, `password`); with `loadTest.enabled`, also `newstore/k6-keycloak-admin` |
| `newstore/keycloak/clients/<client>` for `gateway`, `orders`, `inventory`, `media` | `identity/keycloak-clients` (`GATEWAY_CLIENT_SECRET`, `ORDERS_CLIENT_SECRET`, `INVENTORY_CLIENT_SECRET`, `MEDIA_CLIENT_SECRET`); `newstore/<client>-client` (`client-secret`) |
| `newstore/fakepay/api-key`, `newstore/fakepay/webhook-secret` | `newstore/payments-fakepay` and `stubs/fakepay-keys` (`api-key`, `webhook-secret`) |
| `newstore/s3` | `newstore/media-s3` (`access-key`, `secret-key`) |

The store is one `ClusterSecretStore` named `newstore`. The front door's certificate is the Secret `edge/newstore-tls`, and its CA is `cert-manager/newstore-ca`.

**The `platform` chart (`deploy/helm/platform/`).** One chart, three releases, each with a fixed profile file under `profiles/`. Every template names its namespace, and release records live in `default`. Each part is one template file and one `enabled` flag, so tasks of one wave add files, not lines.

| Release (step of `up.sh`) | Profile | Parts it turns on |
|---|---|---|
| `platform-base` (`cluster`) | `base.yaml` | `namespaces`, `quotas`, `networkPolicies` |
| `platform-stubs` (`stubs`) | `stubs.yaml` | `floci`, `secretSeed` |
| `platform` (`platform`) | `main.yaml` | `secretStore`, `postgres`, `kafka`, `redis`, `keycloak`, `gateway`; `loadTest` only with `--values load` |

**The library chart `deploy/helm/newstore-service/` (Task 3).** A service's chart has one template file with one line, `{{ include "newstore-service.all" . }}`, and its values. The values are the contract:

```yaml
# deploy/helm/env/kind.yaml: what the environment decides. up.sh adds --set image.tag=<tag>.
image: { registry: localhost:5001/newstore, tag: "", pullPolicy: IfNotPresent }
env:
  publicOrigin: https://localhost:8443
  issuer: http://localhost:8180/realms/newstore
  keycloakUrl: http://keycloak.identity:8080
  kafkaBootstrapServers: kafka-kafka-bootstrap.data:9092
  otlpEndpoint: http://collector.observability:4317
  s3Url: http://floci.stubs:4566
  s3PublicUrl: http://localhost:4566
  fakepayUrl: http://fakepay.stubs:8080
  fakepayPublicUrl: http://localhost:8105
  podCidr: 10.244.0.0/16
  gateway: { name: newstore, namespace: edge }

# deploy/helm/services/orders/values.yaml: what the service decides.
workloads:
  orders:                      # names the Deployment, Service, ServiceAccount and the ConfigMap orders-config
    component: api             # api, worker, courier or web
    image: orders              # the repository under image.registry
    args: []
    service: true              # false: no Service (media-worker, delivery-courier); the pod still listens on 8080 for probes
    nodePort: 0                # a fixed node port; only fakepay has one
    replicas: 2
    resources: { requests: { cpu: 100m, memory: 320Mi }, limits: { memory: 320Mi } }
    config: {}                 # Section__Key: value; a value may use {{ .Values.env.* }}; becomes the ConfigMap, loaded with envFrom
    secrets: []                # - { env: ConnectionStrings__Orders, secret: orders-db, key: connection-string }
    clients: { postgres: true, kafka: true, redis: false }   # pod labels newstore/<name>-client: "true"
    callers: { workloads: [gateway], envoy: false, k6: false, anyone: false }   # who may open a connection to this workload;
                               # a name is a workload of newstore, <namespace>/<name> one elsewhere; anyone: a node port's visitors
    autoscaling: { mode: none, min: 2, max: 3, cpuPercent: 70, kafka: {} }   # mode: none or hpa; Task 11 adds keda
    routes: []                 # HTTPRoutes; only gateway and web have them
    probes: {}                 # optional: <startup|liveness|readiness>.<path|periodSeconds|failureThreshold|timeoutSeconds>
    shutdown: {}               # optional: preStopSeconds, graceSeconds
migration: { enabled: true, workload: orders, args: [migrate] }
```

What the library writes for every workload, from Global Constraints and with no value to turn it off: the three probes, `preStop`, the grace period, the rolling update's numbers, the spread, `shareProcessNamespace: true`, the security context that `restricted` asks for, a read-only root filesystem with an `emptyDir` at `/tmp`, a ServiceAccount with no token mounted, `DOTNET_PROCESSOR_COUNT`, `OTEL_SERVICE_NAME` (the workload's name) and `OTEL_EXPORTER_OTLP_ENDPOINT`, the ConfigMap's checksum as a pod annotation, a PodDisruptionBudget when the least number of copies is 2 or more, and a NetworkPolicy from `callers`. A workload can change a number or a path of a probe, or a number of the shutdown, not the shape.

Labels on every object: `app.kubernetes.io/name` (the workload), `app.kubernetes.io/instance` (the release), `app.kubernetes.io/part-of: newstore`, `app.kubernetes.io/component`. The migration Job has the workload's labels with `app.kubernetes.io/component: migrate`, and the workload's `newstore/postgres-client` label (call 4).

**The Gateway (Task 5).** `GatewayClass` `envoy`; `Gateway` `newstore` in `edge` with the listeners `https` (8443, TLS, hostname `localhost`, certificate `newstore-tls`) and `keycloak` (8180, HTTP). Routes: `gateway-api` (`/api`, `/auth`, `/signin-oidc`, `/signout-callback-oidc` to `gateway`), `gateway-hubs` (`/api/hubs` to `gateway`, no request buffer), `web` (`/` to `web`), and `keycloak` (Task 6, on the `keycloak` listener). `X-Trace-Id` is the trace id as 32 lower-case hex characters on every response.

**The gateway's options (Task 2):**

```csharp
public sealed class GatewayOptions
{
    // PublicOrigins, DestinationHealthChecks, SecureCookies, TrustedProxies, RateLimiting: exist
    public List<string> TrustedNetworks { get; set; } = [];   // CIDR ranges, such as 10.244.0.0/16
}
```

The forwarded-headers middleware is added when either list has an entry. Each `TrustedNetworks` entry must parse as a network with a prefix longer than 0, or the gateway does not start. In the cluster the gateway also gets `Gateway__DestinationHealthChecks__Enabled: "false"` and one Delivery address, `Services__Delivery__0: http://delivery:8080`.

**The smoke checks (Task 2).** Today's `curl` steps of `ci.yml` become scripts in `tests/smoke/` that take where to look, so both stacks run the same lines:

| Script | Checks |
|---|---|
| `front-door.sh <origin> <ca-file>` | `/healthz`, the app and an app route, `X-Trace-Id`, the 413 problem |
| `routing.sh <origin> <ca-file>` | the search, 401 on an anonymous upload, the warehouse, 401 on an anonymous hub upgrade |
| `seed.sh <api-base> <s3-url> [ca-file]` | the seeded video and edition, the sample at 720p, the playback URL, the private original. `<api-base>` is `http://localhost:8101` on Compose and `https://localhost:8443/api` on kind. |
| `telemetry.sh [grafana-url]` | a trace, a log line and a histogram of `orders`; three healthy data sources; lag for `NewStore.Orders` |
| `service-token.sh <keycloak-url> <client-id> <secret>` | Keycloak issues a service token |
| `flood.sh <origin> <ca-file>` | a 429 problem with `Retry-After`, sized for two gateway pods |

**CI.** `.github/actions/kind-up/action.yml` is a composite action with the input `values` (`load` or `e2e`): it installs the pinned kind and Helm, runs `deploy/kind/up.sh --values <values>` and prints `df -h`. Jobs: `charts` (Task 3), `kind-smoke` (Task 1, with `load`) and `kind-e2e` (Task 9, with `e2e`). `build-test`, `web` and `compose-smoke` do not change, except that `compose-smoke` calls the scripts above.

## Running tasks at once

| Wave | Tasks, at the same time | Owns the Mac's cluster | Sprint |
|---|---|---|---|
| A | 1 The cluster and its add-ons ‖ 2 Services ready to run twice ‖ 3 The library chart, with Catalog | Task 1; Task 3 after Task 1 has merged | 7 |
| B | 4 Secrets and data ‖ 5 The front door ‖ 6 Keycloak and FakePay | Task 4; Task 5 after Task 4 has merged; Task 6 uses CI | 7 |
| C | 7 Telemetry in the cluster ‖ 8 The checkout on the cluster ‖ 9 Video and tracking on the cluster | Task 7; Task 8 after Task 7 has merged; Task 9 uses CI | 7 |
| D | 10 Probes, shutdown and rollouts ‖ 11 Autoscaling and the last copy | Task 10; Task 11 after Task 10 has merged | 8 |
| E | 12 Phase 5 done | Task 12 | 8 |

- A wave starts when every task of the previous wave has merged. Each task starts from that `main`, in its own worktree, on branch `phase-5/<slug>`. The slugs are `kind-cluster`, `run-twice`, `library-chart`, `secrets-and-data`, `front-door`, `keycloak-fakepay`, `telemetry`, `checkout`, `video-tracking`, `rollouts`, `autoscaling` and `done-5`. Issues are created after this plan merges.
- **The Mac's cluster. Exactly one task uses it at a time,** the one named above. A task that does not own it checks its work with `helm lint`, `helm template`, kubeconform and the kind job in CI, where every pull request gets a cluster of its own. A task that takes the cluster over runs `deploy/kind/up.sh` from its own branch; it does not delete the cluster unless its steps say so.
- **Compose.** No task starts the Compose stack while the cluster is up. Tasks 2 and 6 verify their Compose changes with Testcontainers, `docker compose config --quiet` and CI's `compose-smoke`.
- **Merge order inside a wave:** A: Task 1 before Task 3, Task 2 at any time. B: 4, then 5, then 6. C: 7, then 8, then 9. D: 10, then 11. The later task merges `main` after each merge, and its kind job then runs against everything before it.
- **Shared files.** Tasks add lines to these and change nothing else in them: `deploy/kind/up.sh`, `deploy/kind/services.txt`, `deploy/kind/versions.env`, `deploy/helm/env/kind.yaml`, `deploy/helm/platform/values.yaml` and its profiles, `.github/workflows/ci.yml`, `AGENTS.md`, the README's layout. In `platform/` each part is its own template file.
- **After each merge,** the other tasks of the wave run `git merge origin/main`, resolve the additive conflicts, run the chart check and push. No rebase and no force-push. The main session diffs every shared file for removed lines after such a merge.
- **Docker memory.** The cluster's fence is 11.94 GiB and other projects use about 2.6 GiB of the VM's 15.7 GiB. So while the cluster is up, a parallel task runs at most one Testcontainers suite at a time.

## Review Focus

The failures the design implies, that the design's own tests would not catch.

1. **A pod that is not Envoy reaches the gateway and writes `X-Forwarded-For`.** The gateway trusts the whole pod network, so the address the rate limiter uses is whatever that pod says. Tests: `Sender_outside_every_trusted_network_is_ignored` and `A_network_that_trusts_everyone_fails_startup` (Task 2); "a pod in `newstore` that is not Envoy cannot connect to the gateway" (Task 5, step 5).
2. **The migration hook on a first install, and when it fails.** On an empty namespace the Job needs a ServiceAccount and a ConfigMap that an ordinary release creates only after the hook. A failed migration must fail the release, exit, and leave the old pods serving. Tests: "First install on an empty namespace" and "A migration with a wrong password" (Task 3, steps 5 and 6).
3. **A pod is killed, not stopped.** With a shared process namespace `dotnet` is not PID 1. If SIGTERM does not reach it, every pod waits 45 s and is killed. The rollout test would still pass, because the `preStop` sleep hides it, and consumers would leave their group only by timeout. Test: "A deleted pod exits by itself" (Task 3, step 7), repeated for a consumer in Task 10.
4. **A background loop runs in two pods.** The expiry sweep, the snapshot publisher, the upload expiry and the cleanup have only ever run once. Tests: the four `Two_hosts_…` tests of Task 2.
5. **Pods outgrow Postgres or the quota without anyone seeing.** Twelve pods at the old pool size need 264 connections. An autoscaler refused by a quota leaves only an event. Tests: `check-budget.sh` fails on a connection sum above `max_connections` and on a quota below its namespace's pods at the autoscalers' maximum (Task 3 writes it, Task 8 adds the connection rule); "the connections in use at the autoscalers' maximum" and "a refused scale-up is visible" (Task 11, steps 4 and 5).

## File Structure

```
newstore/
├── deploy/kind/                  cluster.yaml, versions.env, up.sh, down.sh, stop.sh, start.sh, images.sh, services.txt, check-images.sh (1);
│                                 k6.sh, k6-job.yaml (8); rollout-proof.sh (10)
├── deploy/helm/
│   ├── newstore-service/         the library chart (3); routes (5); the ScaledObject (11)
│   ├── services/                 catalog (3); gateway, web (5); fakepay (6); inventory, orders, payments (8); media, delivery (9)
│   │                             each: Chart.yaml, values.yaml, templates/all.yaml; values-load.yaml and values-e2e.yaml where a test needs one
│   ├── platform/                 Chart.yaml, values.yaml, profiles/, templates/ one file per part: namespaces, quotas, network-policies (1);
│   │                             floci, secret-seed, secret-store, postgres, kafka, redis (4); gateway (5); keycloak (6); load-test (8)
│   │                             files/newstore-realm.json (6, moved from deploy/compose/keycloak/)
│   ├── addons/                   one values file per upstream chart (1); the observability charts' values and the dashboards (7)
│   ├── env/kind.yaml             (1 creates, later tasks add keys)
│   └── tests/                    render.sh, check-charts.sh, check-budget.sh, check-secrets.sh, one assertion file per chart (3 on)
├── tests/smoke/                  the six scripts (2)
├── tests/load/rollout.js         (10)
├── .github/actions/kind-up/action.yml (1); .github/workflows/ci.yml: kind-smoke (1), charts (3), kind-e2e (9); nightly.yml: the Compose e2e (12)
├── src/Gateway/                  Auth/GatewayOptions.cs, Proxy/ForwardedHeadersExtensions.cs (2)
├── src/Shared/ServiceDefaults/   the shutdown timeout (2)
├── web/                          Dockerfile: the targets front-door and files; nginx/files.conf (5); nginx/nginx.conf: the name front-door (2)
├── compose.yaml                  nginx names its target, a web-files build under the profile kind (5); Keycloak's variables and mount (6)
└── docs/adr/                     0028 to 0035; dated notes in 0002, 0005, 0024, 0025, 0027
```

```mermaid
flowchart LR
    A["cluster: kind, the registry, platform-base"] --> B["addons: Gateway API, Envoy Gateway, cert-manager, External Secrets, CloudNativePG, Strimzi, KEDA, metrics-server"]
    B --> C["stubs: Floci, then the Job that fills the store"]
    C --> D["platform: the store's Secrets, Postgres, Kafka, Redis, Keycloak, the Gateway"]
    D --> E["observability"]
    E --> F["services: one release per line of services.txt (migration hook, then pods)"]
```

`up.sh` runs these six steps and waits after each. The order is forced: a custom resource needs its operator, a database needs its password, and a migration needs its database.

---

### Task 1: The cluster and its add-ons

Branch `phase-5/kind-cluster`. Owns the Mac's cluster in wave A. Read: topic 01 (cluster and workloads), topic 04 (resources and autoscaling) and topic 08 (troubleshooting).

**Files:**
- Create: `deploy/kind/cluster.yaml`, `versions.env`, `up.sh`, `down.sh`, `images.sh`, `services.txt`, `check-images.sh` (and `stop.sh`, `start.sh` if step 5 passes); `deploy/helm/platform/Chart.yaml`, `values.yaml`, `profiles/base.yaml`, `templates/namespaces.yaml`, `quotas.yaml`, `network-policies.yaml`; `deploy/helm/addons/` (one values file each for `envoy-gateway`, `cert-manager`, `external-secrets`, `cloudnative-pg`, `strimzi`, `keda`, `metrics-server`); `deploy/helm/env/kind.yaml`; `.github/actions/kind-up/action.yml`; `docs/adr/0028-the-cluster-on-kind.md`
- Modify: `.github/workflows/ci.yml` (the job `kind-smoke`), `AGENTS.md` (the "Cluster" section's commands), the README's layout

**Interfaces:**
- **Produces:** everything under "The cluster", "`deploy/kind/`" and "Namespaces" in Contracts, the release `platform-base`, and every add-on installed with the requests and limits of Global Constraints.
- **`cluster.yaml`** is a template: `up.sh` fills in the memory each node reserves. A kind node sees the whole VM's memory as its capacity, so the reservation is the VM's memory (`docker info --format '{{.MemTotal}}'`) minus the node's share (1,536 or 5,120 MiB) minus the eviction threshold. It is set as `systemReserved` in a `KubeletConfiguration` patch ([kubeadm config patches](https://kind.sigs.k8s.io/docs/user/configuration/#kubeadm-config-patches), [Reserve Compute Resources](https://kubernetes.io/docs/tasks/administer-cluster/reserve-compute-resources/)). *Built as the kubelet flag `system-reserved` in each node's `InitConfiguration` or `JoinConfiguration` instead: kind reads a `KubeletConfiguration` from the first node only, and the shares differ (ADR 0028).* The file also sets the node image by digest, the pod subnet, the six port mappings on `127.0.0.1` ([extra port mappings](https://kind.sigs.k8s.io/docs/user/configuration/#extra-port-mappings)), the label on `newstore-worker`, and the registry's `hosts.toml` directory ([local registry](https://kind.sigs.k8s.io/docs/user/local-registry/)).
- **`up.sh`'s guard:** it exits 1 with "The Compose stack is running. Stop it first: docker compose down" when `docker ps --filter label=com.docker.compose.project=newstore` lists a container. *Built with a second filter, `label=com.docker.compose.container-number`: a container run with `docker run` from a Compose-built image inherits the project label (ADR 0028).*
- **metrics-server** gets `--kubelet-insecure-tls` in its kind values only ([metrics-server README](https://github.com/kubernetes-sigs/metrics-server/blob/v0.9.0/README.md)). **cert-manager** gets Gateway API support turned on (`config.gatewayAPI.enabled=true`, [Gateway usage](https://cert-manager.io/docs/usage/gateway/)); the key is confirmed with `helm show values` first. **Strimzi** watches `data`. **External Secrets** gets `AWS_SECRETSMANAGER_ENDPOINT` and `AWS_STS_ENDPOINT` set to `http://floci.stubs:4566` ([AWS access](https://external-secrets.io/latest/provider/aws-access/)).
- **Every copied upstream value has a comment** that says why it is there. A value with no reason is not copied (the design's anti-goal).

**Checked first, each before anything is built on it:**

| Unverified | Step | Fallback |
|---|---|---|
| Every pinned image and chart exists for arm64 and amd64 | 1 | The nearest version that has both and is two weeks old |
| The fence caps the pods' memory inside a kind node | 3 | Quotas and limits only, with the budget counted on limits. That needs fewer copies, so **stop and ask the owner** (call 2). |
| kindnet enforces a NetworkPolicy; whether it applies to port-forwarded traffic | 4 | Calico, with its memory taken from the cut list |
| A stopped three-node cluster starts again | 5 | No `stop.sh`; the cluster is recreated each session |
| The runner's disk and time are enough | 9 | Decision 19's list: build straight into the registry, then remove unused tool caches |

- [x] **Step 1: The pins exist**

Write `versions.env` from the Tech Stack table and `check-images.sh`, which runs `docker buildx imagetools inspect` on every `…_IMAGE` and `helm show chart` on every chart version, and fails with the name of anything missing or lacking `linux/arm64` or `linux/amd64`. Run it with one pin broken on purpose. Expected: it fails and names that pin. Fix the pin, run again. Expected: exit 0. Commit: `chore(kind): pin every version in one file`.

- [x] **Step 2: The cluster and the registry**

Write `cluster.yaml`, `up.sh` (the step `cluster` only), `down.sh` and `images.sh`. Run `deploy/kind/up.sh --only cluster`. Expected:
- `kubectl get nodes` shows three nodes, `Ready`, `v1.34.11`;
- `kubectl get node newstore-worker -o jsonpath='{.status.allocatable.memory}'` is within 50 MiB of 5,120 MiB, and the control plane node's within 50 MiB of 1,536 MiB;
- `curl -s http://localhost:5001/v2/` answers `{}`, and a pod whose image was pushed to `localhost:5001` starts on a worker.

Commit: `feat(kind): a three-node cluster with a capped allocatable and a local registry`.

- [x] **Step 3: The fence holds (the design's first unverified item)**

1. Record `docker ps` and `docker stats --no-stream` for the containers of `sql-labs` and `azure-local`.
2. Start a pod on a worker from `redis:8.12.0` that runs `tail /dev/zero`, with a 64 MiB request and an 8 GiB limit.
3. Expected: the pod ends `OOMKilled` or is evicted, `docker stats` never shows `newstore-worker` above 5,120 MiB plus the kubelet's share, and the other projects' containers are still running with the same start time.

Both halves must hold (call 2). If the pod grows past the node's allocatable, stop and ask the owner. Put the numbers in ADR 0028.

- [x] **Step 4: Namespaces, quotas, default-deny**

Write the `platform` chart's three parts and `profiles/base.yaml`; `up.sh --only cluster` installs `platform-base`. Check each object by what it refuses:
- a pod without resources in `newstore` gets 64 / 128 MiB (`kubectl get pod -o jsonpath` on its resources);
- a pod that requests 6 GiB in `newstore` is refused with `exceeded quota`;
- a pod that runs as root in `newstore` is refused by pod security;
- with two pods in `newstore`, one cannot reach the other's port (the default-deny works, so kindnet enforces policies: [kindnet](https://kindnet.sigs.k8s.io/docs/user/network-policies/)); after an allow rule for it, it can;
- `kubectl port-forward` to the denied pod: record whether it connects (call 1). If it does not, a check that needs a service's own port runs from a throwaway pod that carries an allowed caller's labels, and ADR 0028 says so. No policy gets an exception for a test.

Commit: `feat(platform): namespaces, quotas, limit ranges and default-deny policies`.

- [x] **Step 5: Stop and start**

`docker stop` the three node containers, then `docker start` them. Expected within 3 minutes: three `Ready` nodes and the test pod of step 2 running. If so, write `stop.sh` and `start.sh` (`start.sh` has the same Compose guard as `up.sh`). If not, write down what failed in ADR 0028 and leave the scripts out.

- [x] **Step 6: The add-ons**

Write the seven values files and the step `addons`. The Gateway API CRDs go in first, from `gateway-crds-helm`. Expected after `up.sh --only addons`: every Deployment in the six operator namespaces and metrics-server is `Available`; `kubectl get crd` lists `gateways.gateway.networking.k8s.io`, `clusters.postgresql.cnpg.io`, `kafkas.kafka.strimzi.io`, `externalsecrets.external-secrets.io`, `scaledobjects.keda.sh` and `certificates.cert-manager.io`; `kubectl top nodes` prints numbers. Commit: `feat(kind): the operators and add-ons, each with its values file`.

- [x] **Step 7: Measure**

`kubectl top pods -A` and `docker stats --no-stream` for the three nodes, ten minutes after step 6. Write into ADR 0028: Kubernetes itself against the 1,650 estimate, each add-on against its request, and the static pods on the control plane node against 1,536 (call 3 says what to do if they are above it). An add-on above 80 % of its limit gets a higher limit, inside the ceiling.

- [x] **Step 8: The guard**

With the cluster stopped or deleted, `docker compose up -d redis`; run `deploy/kind/up.sh`. Expected: exit 1 with the guard's message, and no cluster created. Then `docker compose stop redis` and `docker compose rm -f redis`. Commit: `feat(kind): up.sh refuses to start beside the Compose stack`.

- [x] **Step 9: CI, ADR, pull request**

1. **The composite action and `kind-smoke`:** the job runs the action with `values: load`, then asserts the three nodes, the allocatable numbers of step 2 and the refusals of step 4, and prints `df -h` and the minutes each step of `up.sh` took. Expected: green in under 15 minutes at this stage.
2. **ADR 0028:** Context (Compose hides what a cluster asks). Decision: kind, three nodes, Kubernetes 1.34.11 and why, the memory rule in its three parts, the registry, sessions instead of a daily stack. Alternatives, each with its page: one node; `kind load docker-image` ([kind #3488](https://github.com/kubernetes-sigs/kind/issues/3488)); k3d and minikube; Calico or Cilium for policies. Consequences: the measured numbers, the fence's proof, what stop and start does.
3. **AGENTS.md:** the commands of the "Cluster" section (`up.sh`, `down.sh`, `stop.sh`, `images.sh`), each marked as existing from this task.
4. **Walkthrough diagram:** a flowchart of one node's memory: capacity, the reservation, allocatable, requests, limits, and what is killed when pods go over. Interview questions:
   - "What is the difference between a node's capacity and its allocatable, and what happens when pods exceed it?"
   - "A pod is rejected with `exceeded quota`. What do you check?"
   - "Why is `latest` a bad tag for a Deployment, and what does `imagePullPolicy` do with it?"

---

### Task 2: Services ready to run twice

Branch `phase-5/run-twice`. No cluster. Read: topic 02 (probes and graceful shutdown) and topic 06 (networking), and Stage 4's topic 01 for forwarded headers.

**Files:**
- Create: `tests/smoke/front-door.sh`, `routing.sh`, `seed.sh`, `telemetry.sh`, `service-token.sh`, `flood.sh`; `tests/Inventory.Tests/TwoHostsTests.cs`, `tests/Media.Tests/TwoHostsTests.cs`, `tests/Messaging.Tests/TwoHostsTests.cs`, `tests/Messaging.Tests/ShutdownTests.cs`
- Modify: `src/Gateway/Auth/GatewayOptions.cs`, `src/Gateway/Proxy/ForwardedHeadersExtensions.cs`; `tests/Gateway.Tests/ForwardedHeadersTests.cs`; `src/Shared/ServiceDefaults/ServiceDefaultsExtensions.cs` (the shutdown timeout); `web/nginx/nginx.conf` (`otel_service_name front-door`); `tests/e2e/trace.spec.ts`; `deploy/compose/grafana/dashboards/checkout.json`; `.github/workflows/ci.yml` (`compose-smoke` and `e2e` call the scripts); `docs/adr/0024-nginx-is-the-front-door.md` (a dated note); `AGENTS.md` (the trusted-proxy rule, reworded)

**Interfaces:**
- **Produces:** `GatewayOptions.TrustedNetworks` and the six scripts (Contracts); the name `front-door`; in the pull request, the table "every consumer group, its topics and their partition counts" that Task 11 reads (call 5).
- **Forwarded headers:** each `TrustedNetworks` entry is added to `KnownIPNetworks`; whether an IPv4 network also needs its IPv6-mapped form is decided by the test below, not assumed. `ForwardLimit` stays 1. Both lists empty still adds no middleware.
- **The audit.** For each loop that has only ever run once, the pull request says why two copies are safe, or the task fixes it:

  | Loop | What two copies could do wrong |
  |---|---|
  | Inventory `ReservationExpiryService` | release one expired reservation twice, so `copies left` rises by two |
  | Inventory `EditionSnapshotPublisher` | publish every snapshot twice (harmless if the consumer is idempotent and ordered; say which) |
  | Media `UploadExpiryService` | abort one upload twice and fail on the second |
  | `MessagingCleanupService`, in every service | delete the same rows and fail, or deadlock |
  | The outbox relay, the consumers, the courier and the media worker | already run twice or claim with a lease; name the existing test for each |

- **Shutdown:** `AddServiceDefaults` sets `HostOptions.ShutdownTimeout` to 30 s from one constant.

- [x] **Step 1: Failing tests for a trusted network (Review Focus 1)**

In `ForwardedHeadersTests`, with `Gateway:TrustedNetworks:0 = 10.244.0.0/16` and the existing `RemoteAddressFilter`:
- `Sender_inside_a_trusted_network_is_believed`: remote `10.244.1.7`, `X-Forwarded-Proto: https`, `X-Forwarded-For: 203.0.113.7`. The stub sees both.
- `Sender_outside_every_trusted_network_is_ignored`: remote `10.96.0.9`. The stub sees `http` and `10.96.0.9`.
- `Sender_in_ipv6_mapped_form_inside_a_trusted_network_is_believed`: remote `::ffff:10.244.1.7`.
- `A_trusted_proxy_and_a_trusted_network_both_work`: one of each configured; a sender from each is believed.
- `Trusted_network_that_is_not_a_network_fails_startup`: `10.244.0.0` and `pods` each throw `OptionsValidationException`.
- `A_network_that_trusts_everyone_fails_startup`: `0.0.0.0/0` and `::/0` each throw.
- `No_trusted_proxy_means_the_headers_are_ignored` (exists) still passes with both lists empty.

Run `dotnet test --project tests/Gateway.Tests --filter-class "*ForwardedHeadersTests"`. Expected: they fail to compile, then fail.

- [x] **Step 2: Implement, run**

Expected: `dotnet test --project tests/Gateway.Tests` passes. Commit: `feat(gateway): trust a network of proxies, next to single addresses`.

- [x] **Step 3: Two hosts on one database (Review Focus 4)**

Each test starts two hosts of the service on the same PostgreSQL database and Kafka (`NewStoreAppFactory`, twice), with the loop's interval at its test minimum, and asserts the outcome, not the mechanism:
- `Two_hosts_release_an_expired_reservation_once` (Inventory): 20 expired reservations; afterwards each is `Expired` once, and `copies left` rose by exactly 20.
- `Two_hosts_publish_snapshots_that_leave_one_final_state` (Inventory): after a change, the last snapshot on the topic for that edition carries the current numbers, whatever the number of copies of it.
- `Two_hosts_expire_an_upload_once` (Media): 5 stale uploads; each ends `Expired`, and no sweep logs an error.
- `Two_hosts_clean_up_without_an_error` (Messaging): old outbox and inbox rows are gone and no host logged an error.

Run them. A test that fails names a real fault: fix the loop (a conditional `UPDATE`, or `FOR UPDATE SKIP LOCKED` as the relay does) and say so in the audit. Expected: the four pass, 10 times in a row each (`for i in $(seq 10)`). Commit: `test: every background loop is safe in two pods`.

- [x] **Step 4: Shutdown**

`ShutdownTests` (Messaging, real Kafka):
- `Stopping_a_consumer_leaves_the_group_at_once`: after `StopAsync`, the group has no member within 5 s (the admin client's group description), well under the session timeout.
- `Stopping_the_relay_leaves_unsent_rows_for_another_relay`: a host stopped mid-batch leaves rows a second host publishes; nothing is published twice within the test's window beyond what at-least-once allows, and nothing is lost.

Set the shutdown timeout. Expected: both pass; `dotnet test --solution NewStore.slnx` passes. Commit: `feat(defaults): a written shutdown timeout, and tests for what stops on SIGTERM`.

- [x] **Step 5: The name `front-door`**

Change `nginx.conf`, the first entry of `SERVICES` in `trace.spec.ts`, and the dashboard's query. `cd tests/e2e && npm ci --ignore-scripts && npx tsc --noEmit` passes. Expected in CI: `e2e` and `compose-smoke` (with `check-dashboards.sh`) stay green. Commit: `refactor: the front door's telemetry name is its role, front-door`.

- [x] **Step 6: The smoke checks become scripts**

Move the `curl` steps of `compose-smoke` and `e2e` into the six scripts without changing an assertion; the workflow calls each with Compose's addresses. `flood.sh` sends 400 requests, 100 at a time, and still asks for at least 60 answers of 200 and at least one 429 problem with `Retry-After`; the pull request shows the arithmetic for two pods with a bucket of 60 each. Expected: `compose-smoke` and `e2e` green, and on the Mac, with no stack running, each script exits non-zero against a closed port (`https://localhost:1`) and says which check failed. Commit: `ci: the smoke checks are scripts that take the stack's address`.

- [x] **Step 7: Docs, pull request**

1. **ADR 0024:** a dated section, "2026-12, Phase 5": a trusted network is allowed only together with a network policy that limits who can connect; why a pod's address cannot be listed; mutual TLS as the stronger answer.
2. **AGENTS.md:** the rule becomes "The gateway believes `X-Forwarded-For` and `X-Forwarded-Proto` only from `Gateway:TrustedProxies` and `Gateway:TrustedNetworks`. A network is listed only where a NetworkPolicy limits who can open a connection to the gateway."
3. **The partition table** (call 5): each consumer group, the topics it reads and their partition counts, from the code. Expected rows include `NewStore.Delivery` on `orders.orders` (3) and `NewStore.Delivery.delivery.positions` on `delivery.positions` (6).
4. **Walkthrough diagram:** a sequence diagram of SIGTERM in one pod: Kestrel, a consumer, the relay and SignalR, each with what it finishes and what it leaves for another pod. Interview questions:
   - "Behind a proxy, where does the client's address come from, and who can lie about it?"
   - "You run a second copy of a service. Which of its background jobs break, and how do you find out before production does?"
   - "What does your service do between SIGTERM and exit?"

---

### Task 3: The library chart, with Catalog as the first service

Branch `phase-5/library-chart`. Uses the Mac's cluster after Task 1 has merged. Read: topic 07 (Jobs and Helm), topic 02 and topic 05 (configuration and secrets).

**Files:**
- Create: `deploy/helm/newstore-service/Chart.yaml` (`type: library`) and `templates/_*.tpl`; `deploy/helm/services/catalog/Chart.yaml`, `values.yaml`, `templates/all.yaml`; `deploy/helm/tests/render.sh`, `check-charts.sh`, `check-budget.sh`, `check-secrets.sh`, `catalog.assert.jq`, `throwaway-postgres.sh`; `docs/adr/0029-one-chart-per-service.md`
- Modify: `deploy/kind/up.sh` (the step `services`), `deploy/kind/services.txt`, `.github/workflows/ci.yml` (the job `charts`; a Catalog step in `kind-smoke`), `docs/adr/0005-*.md` (a dated note: the migration is a hook Job), `AGENTS.md`, the README's layout

**Interfaces:**
- **Produces:** the library chart and its values contract (Contracts); the check scripts; the release `catalog`.
- **`render.sh <chart-dir> [-f values …]`** prints the chart's rendered objects as one JSON array (`helm template`, then YAML to JSON). **`check-charts.sh`** runs, for every chart under `deploy/helm/` with the kind values: `helm lint --strict`, `helm template` piped to kubeconform in its container (`-strict`, with the CRD schemas kubeconform can fetch; a kind it cannot check is listed, not skipped silently), and the chart's `*.assert.jq` against `render.sh`'s output. **`check-budget.sh`** adds up memory requests and limits over every chart of ours and every add-on, at rest and at the autoscalers' maximum, and fails above a ceiling of Global Constraints or above a namespace's quota. **`check-secrets.sh`** fails when a values file or a rendered ConfigMap holds something that looks like a credential (a `password=` in any case, a `secret:` with a literal, a private key), or when a chart of ours renders a `Secret` with data.
- **The migration hook** (Decision 13, call 4): a Job with `helm.sh/hook: pre-install,pre-upgrade`, a `backoffLimit` of 2, `activeDeadlineSeconds` 300 and the delete policy `before-hook-creation`, so the last Job stays readable. Its ServiceAccount and ConfigMap are hooks too, with a lower `helm.sh/hook-weight` and the same delete policy ([chart hooks](https://helm.sh/docs/topics/charts_hooks/)). The Job reads the same Secret as the workload.
- **Catalog's values:** 2 copies, 192 / 192 MiB, `clients` postgres, kafka and redis, `callers.workloads: [gateway, inventory, media]`, `migration.args: [migrate, seed]`, the settings Compose gives `catalog` with the cluster's addresses, and the secrets `ConnectionStrings__Catalog` from `catalog-db` and `ConnectionStrings__Redis` from `redis-connection`.
- **Templates refuse a wrong value** with `fail` and a sentence: an `autoscaling.mode` other than `none` or `hpa`; `min` above `max`; a `secrets` entry without `key`; a workload with `service: false` and `routes` or a `nodePort`.

**Checked first:**

| Unverified | Step | Fallback |
|---|---|---|
| `shareProcessNamespace` cures the PID 1 hang on arm64 | 6 | `tini` as the images' entry point; the Dockerfiles change in this task |
| SIGTERM reaches `dotnet` in a shared process namespace | 7 | The same `tini` change, or `shareProcessNamespace` off with `tini`; stop and tell the main session which |
| The CI runner has Ruby for `render.sh` | 2 | A pinned `yq` container |

- [x] **Step 1: A failing chart check**

Write the four scripts and `catalog.assert.jq` before any template. The assertions, each one `jq -e` line with a message:
- a Deployment `catalog` with 2 replicas, the three probes on the paths and numbers of Global Constraints, a `preStop` sleep of 5, a grace period of 45, `maxUnavailable: 0`, `maxSurge: 1`;
- its container: `runAsNonRoot`, `allowPrivilegeEscalation: false`, all capabilities dropped, `readOnlyRootFilesystem`, the `RuntimeDefault` seccomp profile, a memory request equal to its limit, no CPU limit, `DOTNET_PROCESSOR_COUNT=2`;
- `shareProcessNamespace: true`, `automountServiceAccountToken: false`, an `emptyDir` at `/tmp`, the spread constraint;
- the pod template's checksum annotation changes when a `config` value changes (render twice);
- a Service, a ServiceAccount, a ConfigMap `catalog-config`, a PodDisruptionBudget with `maxUnavailable: 1`, a NetworkPolicy that admits exactly the three callers;
- the hook Job with its labels and weights, and its ServiceAccount and ConfigMap as hooks with a lower weight;
- no object without the four labels.

Run `deploy/helm/tests/check-charts.sh`. Expected: it fails, "chart deploy/helm/services/catalog not found".

- [x] **Step 2: The library chart and Catalog's chart**

Write them until `check-charts.sh` exits 0. Then the negative renders: each wrong value of "Templates refuse" fails `helm template` with its sentence; a `password=` planted in a copy of the values fails `check-secrets.sh`; a 4 GiB request planted in a copy fails `check-budget.sh`. Expected: every one is refused, and each refusal names its cause. Commit: `feat(helm): a library chart for our services, and Catalog's chart`.

- [x] **Step 3: The `charts` job**

A job that runs `check-charts.sh`, `check-budget.sh` and `check-secrets.sh` with the pinned Helm. Expected: green, under 3 minutes. Commit: `ci: lint, render and validate every chart`.

- [x] **Step 4: Catalog on the cluster, against a throwaway Postgres**

After Task 1 has merged: `git merge origin/main`, then `deploy/kind/up.sh`. `throwaway-postgres.sh` starts one `postgres` pod in a namespace `scratch`, creates the `catalog` role and database with a password it makes up (`openssl rand -hex 16`) and writes `newstore/catalog-db`. Install the release. Expected: the hook Job completes, two `catalog` pods are `Ready` on different workers, and through `kubectl port-forward svc/catalog 8101:8080` the search `curl -s 'http://localhost:8101/videos?q=sourdough'` has `"total":1`. Kafka, Redis and Keycloak do not exist yet: Catalog is ready without them (readiness has Postgres only), and the walkthrough shows its consumer's retries as the cluster's answer to `depends_on`. Commit: `feat(kind): Catalog runs on the cluster`.

- [x] **Step 5: First install on an empty namespace (Review Focus 2)**

`helm uninstall catalog`, delete the hook's leftovers, and install again with `helm upgrade --install --rollback-on-failure --wait` ([Helm 4](https://helm.sh/docs/overview/)). Expected: the hook's ServiceAccount and ConfigMap exist before its Job starts (`kubectl get events --sort-by=.lastTimestamp`), and the release ends `deployed`.

- [x] **Step 6: A migration with a wrong password (Review Focus 2, and the PID 1 item)**

Change the password in `catalog-db` and run `helm upgrade` with a new image tag. Expected:
- the Job's pods end `Error` within its deadline; none spins at 100 % CPU (`kubectl top pod`), and the container's exit code is 134 or another non-zero code, not a kill at the deadline;
- `helm status catalog` is `failed`, and the two old pods are still `Ready` and still answer the search;
- `kubectl logs job/catalog-migrate` shows the cause.

If the Job spins, apply the fallback and repeat. Restore the password. Put the output in the walkthrough.

- [x] **Step 7: A deleted pod exits by itself (Review Focus 3)**

`kubectl delete pod` one Catalog pod and time it. Expected: it is gone in under 15 s (5 s of `preStop` and a quick stop), its log has the host's "Application is shutting down" line, and `kubectl get events` shows no `Killing` with a grace-period expiry. A pod that takes 45 s was killed: apply the fallback.

- [x] **Step 8: CI, ADR, pull request**

1. **`kind-smoke`** gains: the throwaway Postgres, the release, "two Catalog pods are Ready and none restarted", the search through a port-forward. Task 4 removes the throwaway.
2. **ADR 0029:** Decision: a library chart and a thin chart and release per service; a script installs them in order. Alternatives, each with its page: an umbrella chart; one generic chart; Helmfile; Argo CD or Flux (and why the charts stay ready for them: declarative, no manual step). The migration: a hook Job against an init container against a plain Job, with EF Core's lock quoted ([applying migrations](https://learn.microsoft.com/ef/core/managing-schemas/migrations/applying#migration-locking)). Consequences: hooks are not part of the release's history; a migration must work with the code already running (expand, migrate, contract).
3. **ADR 0005:** a dated note with steps 5 to 7's results and the PID 1 answer on Kubernetes.
4. **AGENTS.md, "Cluster":** "A service's chart is `deploy/helm/services/<name>/`: values and one include. Probes, shutdown and security come from `newstore-service`; change them there, for every service at once."
5. **Walkthrough diagram:** a sequence diagram of `helm upgrade` for one service: the hook's ServiceAccount and ConfigMap, the Job, then the Deployment's new ReplicaSet, with the failed branch beside it. Interview questions:
   - "What is a Helm release and a revision, and what would one umbrella release cost you on a bad deploy of one service?"
   - "Version 2 renames a column. Walk me through the deploys."
   - "Why does a ConfigMap change not restart your pods, and what do you do about it?"

---

### Task 4: Secrets and data

Branch `phase-5/secrets-and-data`. Owns the Mac's cluster in wave B. Read: topic 05 (configuration and secrets) and topic 01, with the main session's additions on operators and External Secrets.

**Files:**
- Create: `deploy/helm/platform/templates/floci.yaml`, `secret-seed.yaml`, `secret-store.yaml`, `postgres.yaml`, `kafka.yaml`, `redis.yaml`; `profiles/stubs.yaml`, `profiles/main.yaml`; `deploy/helm/tests/platform.assert.jq`; `docs/adr/0030-operators-for-postgres-and-kafka.md`, `docs/adr/0031-secrets-from-a-store.md`
- Modify: `deploy/helm/platform/values.yaml`, `templates/network-policies.yaml` (the allow rules of `data` and `stubs`), `deploy/kind/up.sh` (the steps `stubs` and `platform`), `deploy/helm/tests/check-charts.sh` (it renders the three profiles), `.github/workflows/ci.yml` (`kind-smoke`; the throwaway Postgres goes), `deploy/helm/tests/throwaway-postgres.sh` (removed), `AGENTS.md`

**Interfaces:**
- **Produces:** every row of "Secrets" and the first three rows of "Addresses" in Contracts; the releases `platform-stubs` and `platform`.
- **The seed Job** (`stubs`, in `platform-stubs`): for each key of the Secrets table it asks the store whether the secret exists and creates it with a random value only if it does not. It never changes an existing value. It plays the part Terraform plays in Phase 6.
- **The store:** one `ClusterSecretStore` `newstore` of the AWS Secrets Manager kind. Each `ExternalSecret` sits in the namespace of the Secret it makes and builds it with a template, so a connection string is assembled by the operator and never written in a values file.
- **Postgres:** a `Cluster` `postgres` with `instances: 1`, the image `ghcr.io/cloudnative-pg/postgresql:18.7-system-trixie`, `max_connections: 250`, a volume on `newstore-worker`, and one managed role per row of `postgres.roles` with `passwordSecret` naming `postgres-role-<role>`. One `Database` resource per role, owned by it ([declarative database management](https://github.com/cloudnative-pg/cloudnative-pg/blob/v1.30.2/docs/src/declarative_database_management.md)). `postgres.roles` is a list of `{ name, workloads: [{ name, poolSize }] }` with the pool sizes of Global Constraints. `init.sql` is not used on the cluster.
- **Kafka:** a `Kafka` `kafka` (4.3.2) and a `KafkaNodePool` `dual-role` with the roles `controller` and `broker`, one replica, the settings of Global Constraints as values, and no Entity Operator ([deploying guide](https://strimzi.io/docs/operators/latest/deploying)).
- **Redis:** one Deployment and Service `redis`, `redis:8.12.0`, the password from `redis-auth`, no persistence.
- **Floci:** one Deployment with a volume and the Service `floci` (node port 30566), with Compose's settings.
- **Policies:** in `data`, Postgres admits pods of `newstore` labelled `newstore/postgres-client`, Keycloak and the CloudNativePG operator on 5432 and 8000 ([networking](https://github.com/cloudnative-pg/cloudnative-pg/blob/v1.30.2/docs/src/networking.md)); Kafka admits pods labelled `newstore/kafka-client`, the collector and KEDA; Redis admits pods labelled `newstore/redis-client`. In `stubs`, Floci admits External Secrets, the seed Job, Media's two workloads, and anyone on its node port.

**Checked first:**

| Unverified | Step | Fallback |
|---|---|---|
| Floci's Secrets Manager works with External Secrets' AWS provider | 1 | The operator's Kubernetes provider, reading a seeded namespace. The `ExternalSecret`s stay as they are. |
| Whether Floci's access key can be set, so `up.sh` can make a random one | 1 | Floci's fixed key, created as a Secret by `up.sh` and named in ADR 0031 as stub test data |
| CloudNativePG's Jobs and pods pass `data`'s quota and the `restricted` level | 3 | `baseline` for `data`, and defaults from the LimitRange |
| Strimzi 1.3.1 and its Kafka pod pass the same two | 4 | The same |

- [x] **Step 1: Floci, the seed and one secret, end to end**

Write `floci.yaml`, `secret-seed.yaml`, `secret-store.yaml` with one `ExternalSecret` (`redis-auth`), and the assertions for them. `up.sh --from stubs`. Expected: the Job completes; `kubectl get clustersecretstore newstore` is `Valid`; `kubectl get externalsecret -n data redis-auth` is `SecretSynced`; the Secret has a 32-character password. If the store never becomes valid, read the operator's log, try the documented endpoint variables once more, then switch to the fallback and record what failed. Commit: `feat(platform): a secret store on Floci, filled once, read by External Secrets`.

- [x] **Step 2: The seed runs twice**

Record `kubectl get secret -n data redis-auth -o jsonpath='{.data.password}' | shasum`. Run the Job again (`up.sh --only stubs`), wait for a refresh of the `ExternalSecret`. Expected: the same hash. Delete the Floci pod and wait for it. Expected: the same hash (the volume kept the store). A changed hash means a restart would lock every service out of Postgres: fix the seed before going on.

- [x] **Step 3: Postgres**

Write `postgres.yaml`, every database's `ExternalSecret`s and the `data` policies. Expected after `up.sh --from platform`:
- `kubectl wait --for=condition=Ready cluster/postgres -n data` succeeds within 5 minutes;
- `psql` in the instance pod lists seven databases, each owned by its role, and `SHOW max_connections` says 250;
- with the connection string of `orders-db`, a throwaway pod labelled as a Postgres client connects to `orders` and is refused by `catalog` (ADR 0002's rule, now proven on the cluster);
- the same pod without the label cannot open the port.

Commit: `feat(platform): Postgres from CloudNativePG, a database and a role per service`.

- [x] **Step 4: Kafka and Redis**

Expected: `kubectl wait --for=condition=Ready kafka/kafka -n data` within 5 minutes; a throwaway client pod with the Kafka label lists topics on `kafka-kafka-bootstrap.data:9092` and one without it cannot connect; `redis-cli -a` with the Secret's password answers `PONG` and without it `NOAUTH`. Commit: `feat(platform): Kafka from Strimzi and a password-protected Redis`.

- [x] **Step 5: Catalog on the real data**

Remove the throwaway Postgres. Install `catalog` again. Expected: the hook migrates and seeds the real database; the pods are ready; `inventory.editions` and `media.videos` exist with 3 partitions each (`kafka-topics.sh --describe` in the Kafka pod); the search through a port-forward still has `"total":1`. Then measure: `kubectl top pods -n data` against the requests, into ADR 0030.

- [x] **Step 6: CI, ADRs, pull request**

1. **`kind-smoke`** gains the waits of steps 3 and 4, "every `ExternalSecret` is synced", and the two label checks. `check-secrets.sh` runs over the three profiles.
2. **ADR 0030:** operators for Postgres and Kafka against plain StatefulSets and against Bitnami's charts; one instance of each and what high availability would add; PostgreSQL 18.7 on kind against Compose's 19.0, and Kafka 4.3.2 against 4.4.0, with the support tables linked; no Entity Operator, so the services still own their topics (ADR 0008); PgBouncer and RDS Proxy named for Phase 6.
3. **ADR 0031:** where a value lives, who can read it, how it reaches the process, how it is rotated (by hand: refresh, then a rollout; a reloader is named, not installed). Alternatives with their pages: the Secrets Store CSI driver; Sealed Secrets and SOPS; mounted files. The two test-data exceptions. What changes in Phase 6: the store's object only.
4. **AGENTS.md, "Cluster":** "A secret is a key in the store and an `ExternalSecret` in `platform/`. A chart names a Secret; it never holds a value. A new database is one row of `postgres.roles`."
5. **Walkthrough diagram:** the design's flowchart of one password, from the seed Job through the store and the operator to Postgres' role and the pod's connection string. Interview questions:
   - "Как вы управляете секретами?" Where the value lives, who can read it, how it reaches the process, how it is rotated.
   - "What does an operator do that a StatefulSet does not?"
   - "What do `acks=all`, `min.insync.replicas` and the replication factor promise together, and what do they promise with one broker?"

---

### Task 5: The front door

Branch `phase-5/front-door`. Uses CI first, then the Mac's cluster after Task 4 has merged. Read: topic 06 (networking), and Stage 4's topic 01 with ADR 0024.

**Files:**
- Create: `deploy/helm/platform/templates/gateway.yaml`; `deploy/helm/newstore-service/templates/_route.tpl`; `deploy/helm/services/web/` and `deploy/helm/services/gateway/` (each `Chart.yaml`, `values.yaml`, `templates/all.yaml`; the gateway also `templates/edge.yaml` and `values-load.yaml`); `deploy/helm/tests/web.assert.jq`, `gateway.assert.jq`; `web/nginx/files.conf`; `docs/adr/0032-envoy-gateway-in-the-cluster.md`
- Modify: `web/Dockerfile` (two named targets: `front-door`, today's image, and `files`), `compose.yaml` (`nginx` builds `target: front-door`; a build-only service `web-files` under the profile `kind`), `deploy/kind/images.sh`, `deploy/kind/services.txt`, `deploy/helm/platform/profiles/main.yaml`, `.github/workflows/ci.yml` (`kind-smoke`), `docs/adr/0024-nginx-is-the-front-door.md` (a dated note), `AGENTS.md`, the README's layout

**Interfaces:**
- **Produces:** "The Gateway" of Contracts; the releases `web` and `gateway`; the CA command `kubectl get secret newstore-ca -n cert-manager -o jsonpath='{.data.tls\.crt}' | base64 -d > ca.crt`.
- **`gateway.yaml`:** the `GatewayClass`; an `EnvoyProxy` (two proxy pods at 96 / 192 MiB, one per worker, with a budget; a `NodePort` Service on 30443 and 30180 with `externalTrafficPolicy: Cluster`; tracing at 100 % to the collector with `serviceName: front-door`; an access log without the query string); the `Gateway`; a self-signed issuer, the CA certificate `newstore-ca` and a CA issuer that the Gateway's annotation names ([Gateway usage](https://cert-manager.io/docs/usage/gateway/)); one `ClientTrafficPolicy` that removes `traceparent` and `tracestate` early and writes late the three headers of `web/nginx/snippets/security-headers.conf` and `X-Trace-Id: %TRACE_ID%`. Every field comes from the [API reference](https://gateway.envoyproxy.io/docs/api/extension_types/); no raw Envoy configuration.
- **`edge.yaml`** (in the gateway's chart): `BackendTrafficPolicy` `gateway-api` with a 1 MiB `requestBuffer` and a `responseOverride` for 413 (`urn:newstore:problem:too-large`, "The request is too large.") and 503 (`urn:newstore:problem:unavailable`, "The service is not available. Try again in a moment.", with `Retry-After`); `gateway-hubs` with the 503 override only. The bodies are the ones Nginx sends today, as `application/problem+json`.
- **`web`:** the `files` target on `nginx:1.31.0-alpine`: no certificate script, no proxy rules, no OpenTelemetry module; user 101, port 8080, its pid and temp files under `/tmp`; the cache headers, the fallback to `index.html` and `/healthz` as today. Values: `image: web-files`, 2 copies, 32 / 32 MiB, `component: web`, probes on `/healthz`, `callers.envoy: true`, the route `web`, no migration.
- **`gateway`:** 2 copies, 256 / 256 MiB, `clients.redis`, `callers.envoy: true`, the routes `gateway-api` and `gateway-hubs`, Compose's settings with the cluster's addresses, `Gateway__TrustedNetworks__0` from `env.podCidr`, the health checks of Delivery off, and the secrets `Oidc__ClientSecret` (`gateway-client`) and `ConnectionStrings__Redis`. `values-load.yaml`: `Auth__UserClients__1: k6`, the rate limiter off, `callers.k6: true`.
- **The fence comes with the first use of a trusted network:** the gateway's NetworkPolicy admits the Envoy proxy pods only. The selector uses the labels the task reads from the running proxy pods (`kubectl get pods -n envoy-gateway-system --show-labels`).

**Checked first:**

| Unverified | Step | Fallback |
|---|---|---|
| The Envoy Service's node ports can be fixed through `EnvoyProxy` | 2 | A second, hand-written NodePort Service that selects the proxy pods |
| `responseOverride` covers Envoy's own 503 with no ready gateway pod, and the late headers reach Envoy's own replies | 4 | The headers and the body come from a route-level filter; ADR 0032 lists any reply that still lacks them |
| A WebSocket upgrade passes the edge | 3 (with `curl`), Task 9 (a browser) | HTTP/1.1 only on the listener |

- [x] **Step 1: The files-only image, test first**

Write `web.assert.jq` (the Deployment's numbers, the route, a pod that passes `restricted`). `check-charts.sh` fails. Add the target, `files.conf` and the chart. Expected: `docker compose config --quiet` passes; `docker compose --profile kind build web-files` builds; `docker run --rm --read-only --tmpfs /tmp --user 101 -p 127.0.0.1:18080:8080` of it answers 200 on `/healthz`, the app on `/` and on `/orders/x`; `docker compose build nginx` still builds today's image; `check-charts.sh` passes. Commit: `feat(web): a files-only image for the cluster, and its chart`.

- [x] **Step 2: The Gateway and its certificate**

Write `gateway.yaml` and its assertions. On the cluster: `up.sh --from platform`, install `web`. Expected: `kubectl get gateway newstore -n edge` is `Programmed`; the Certificate is `Ready`; the proxy Service has node ports 30443 and 30180; `curl --cacert ca.crt https://localhost:8443/healthz` answers 200, and the response has the three security headers and an `X-Trace-Id` of 32 hex characters. Commit: `feat(platform): the Gateway, its certificate and the edge's policies`.

- [x] **Step 3: The gateway behind it**

Write `gateway.assert.jq` (it includes "the NetworkPolicy admits the proxy pods and nothing else" and "`TrustedNetworks` is the pod network"), then the chart. Install it. Expected: `tests/smoke/front-door.sh https://localhost:8443 ca.crt` passes, 413 problem included; `curl --cacert ca.crt 'https://localhost:8443/api/videos?q=sourdough'` has `"total":1`; the anonymous hub upgrade of `routing.sh` answers 401 over `--http1.1`. Commit: `feat(helm): the gateway's chart, its routes and its limits at the edge`.

- [x] **Step 4: The gateway is away**

`kubectl scale deploy/gateway --replicas=0`. Expected within 3 s: `/api/videos` answers 503 with the `unavailable` problem as JSON, `Retry-After`, the security headers and `X-Trace-Id`. Scale back to 2. Expected: the first request after both pods are ready succeeds. Put both in the walkthrough; if a header is missing, use the fallback.

- [x] **Step 5: Nobody else reaches the gateway (Review Focus 1)**

Start a throwaway pod in `newstore` without the proxy's labels and open `gateway:8080` from it. Expected: no connection within 5 s. The same pod with the label `app.kubernetes.io/name: catalog` gets the same refusal. Through the front door the search still works.

- [x] **Step 6: CI, ADR, pull request**

1. **`kind-smoke`** gains: the Gateway is `Programmed`, `front-door.sh`, the search, step 4 and step 5.
2. **ADR 0032:** the table of Decision 9 (each job of ADR 0024, and where it lives in the cluster). Alternatives, each with its page: TLS passthrough to today's Nginx; the Gateway in front of today's Nginx; NGINX Gateway Fabric; ingress-nginx. `NodePort` and `Cluster` on kind against `LoadBalancer` and `Local` on EKS, and what each does to the client's address ([Envoy's headers](https://www.envoyproxy.io/docs/envoy/latest/configuration/http/http_conn_man/headers)). What step 4 found.
3. **ADR 0024:** a dated note: on the cluster the edge is Envoy and Nginx only serves files; Compose keeps Nginx whole.
4. **AGENTS.md:** "In the cluster a browser reaches the app only through the Gateway `newstore`. A new public path is an `HTTPRoute` in its service's chart."
5. **Walkthrough diagram:** a sequence diagram of one request, browser to Envoy to the gateway, with what each adds or removes, and the 503 branch beside it. Interview questions:
   - "Who owns a GatewayClass, a Gateway and an HTTPRoute, and why is that better than Ingress annotations?"
   - "How does a certificate get renewed in your cluster, and what breaks if it doesn't?"
   - "Your proxy's address changes at every restart. How does the app behind it know whom to believe?"

---

### Task 6: Keycloak and FakePay

Branch `phase-5/keycloak-fakepay`. Uses CI; no turn on the Mac's cluster. Read: topic 05 and topic 01, and Stage 1's OAuth and OIDC topic.

**Files:**
- Create: `deploy/helm/platform/templates/keycloak.yaml`; `deploy/helm/platform/files/newstore-realm.json` (moved from `deploy/compose/keycloak/`); `deploy/helm/services/fakepay/` (`Chart.yaml`, `values.yaml`, `values-load.yaml`, `templates/all.yaml`); `deploy/helm/tests/fakepay.assert.jq`; `docs/adr/0033-keycloak-in-production-mode.md`
- Modify: `compose.yaml` (Keycloak mounts the moved file and gets the four variables), `tests/Gateway.Tests/` and `tests/Security.Tests/` (the linked file's path in each `.csproj`, `RealmFile.cs`, the Keycloak container's variables), `.github/workflows/ci.yml` (`compose-smoke` reads the secret from `docker compose config`; `kind-smoke`), `deploy/helm/platform/templates/network-policies.yaml` (`identity`), `profiles/main.yaml`, `deploy/kind/services.txt`, `AGENTS.md` (the local-credentials paragraph names the new path)

**Interfaces:**
- **The realm file, one for both stacks (call 6):** each client's `secret` becomes a placeholder, `${GATEWAY_CLIENT_SECRET}`, `${ORDERS_CLIENT_SECRET}`, `${INVENTORY_CLIENT_SECRET}`, `${MEDIA_CLIENT_SECRET}`, which Keycloak fills from its environment at import ([import and export](https://www.keycloak.org/server/importExport)). Compose sets each variable to today's value, the client id. The tests' Keycloak containers set the same, and `RealmFile.ClientSecret(clientId)` returns the value the container was given. Sample users keep their passwords.
- **Keycloak on the cluster:** one StatefulSet `keycloak` in `identity`, 640 / 1,024 MiB, with `start --import-realm` (not `start-dev`); the realm file from a ConfigMap; its database `keycloak` on `postgres-rw.data` with the role of `keycloak-db` and a pool of at most 15; the admin from `keycloak-admin`; the four variables from `keycloak-clients`; the public address `http://localhost:8180` and a dynamic back channel, as in Compose; health on the management port 9000. Each option is read on Keycloak's pages before use ([all configuration](https://www.keycloak.org/server/all-config), [reverse proxy](https://www.keycloak.org/server/reverseproxy), [hostname](https://www.keycloak.org/server/hostname)). The `HTTPRoute` `keycloak` attaches to the listener `keycloak`.
- **Policies in `identity`:** Keycloak admits the Envoy proxy pods and every pod of `newstore` on 8080; nothing else.
- **`fakepay`:** installed into `stubs`, 1 copy, 96 / 96 MiB, node port 30105, `callers: { workloads: [payments], anyone: true }` (a browser reaches it through the node port). Settings as Compose with `FakePay__WebhookUrl: http://payments.newstore:8080/webhooks/fakepay`; the key and the webhook secret from `fakepay-keys`. `values-load.yaml`: the test endpoints on. No second copy: its sessions are in memory.

**Checked first:**

| Unverified | Step | Fallback |
|---|---|---|
| Keycloak in production mode behind the 8180 listener with an `http` public address | 3 | The settings Keycloak's guide gives for a proxy that ends nothing; if production mode cannot serve plain HTTP at all, `start-dev` (the cut list's item 4), said in ADR 0033 |

- [x] **Step 1: The realm with placeholders, and nothing changes on Compose**

First the failing check: a step in `build-test` (or a test in `Security.Tests`) that fails when any client in the realm file has a `secret` that is not a `${…}` placeholder. Then move the file, replace the four secrets, set the variables in Compose and in the two test projects. Expected: the new check passes; `dotnet test --project tests/Gateway.Tests` and `--project tests/Security.Tests` pass; `docker compose config --quiet` passes; in CI `compose-smoke` and `e2e` stay green, which proves the Compose import is unchanged. Commit: `refactor(keycloak): one realm file for both stacks, with client secrets from the environment`.

- [x] **Step 2: Keycloak on the cluster**

Write `keycloak.yaml` and its assertions (no literal secret; the probes; the route). In the kind job, after Task 4 has merged: the StatefulSet is ready within 5 minutes; through `kubectl port-forward svc/keycloak -n identity 8180:8080`, `tests/smoke/service-token.sh http://localhost:8180 orders "$(kubectl get secret orders-client -n newstore -o jsonpath='{.data.client-secret}' | base64 -d)"` passes. Commit: `feat(platform): Keycloak in production mode, on the cluster's Postgres`.

- [x] **Step 3: Through the Gateway**

After Task 5 has merged, without the port-forward: `curl -s http://localhost:8180/realms/newstore/.well-known/openid-configuration | jq -r .issuer` prints `http://localhost:8180/realms/newstore`. From a pod in `newstore`, the same document fetched at `http://keycloak.identity:8080` has the same issuer and a token endpoint on the internal host (ADR 0012). The gateway's `/auth/login` answers a redirect to `http://localhost:8180/…`, not a 500.

- [x] **Step 4: Keycloak restarts**

Create a user through the admin API, delete the Keycloak pod, wait. Expected: the user still exists (the database kept it), and the log says the realm's import was skipped.

- [x] **Step 5: FakePay, CI, ADR, pull request**

1. `fakepay.assert.jq` first, then the chart. Expected in the kind job: one ready pod; `curl http://localhost:8105/health/ready` answers 200.
2. **`kind-smoke`** gains steps 2 to 4 and FakePay's readiness.
3. **ADR 0033:** production mode against `start-dev`; our own template against the Keycloak Operator (no Helm chart, 450 MiB: [kubernetes.yml](https://github.com/keycloak/keycloak-k8s-resources/blob/26.8.2/kubernetes/kubernetes.yml)) and against the `keycloakx` chart; what changes if the operator is added; the sample users are test data and must not reach a public cluster.
4. **Walkthrough diagram:** a flowchart of one client secret: the store, the two Secrets, Keycloak's placeholder at import and the service's setting. Interview questions:
   - "Which of your services can't run as two copies, and why?"
   - "The issuer in a token is a public URL, but pods fetch the keys inside the cluster. How do both hold?"
   - "What is different between Keycloak's development mode and production mode?"

---

### Task 7: Telemetry in the cluster

Branch `phase-5/telemetry`. Owns the Mac's cluster in wave C. Read: topic 08 (troubleshooting), and Stage 4's topic 05 with ADR 0027.

**Files:**
- Create: `deploy/helm/addons/kube-prometheus-stack.yaml`, `loki.yaml`, `tempo.yaml`, `collector.yaml`, `collector-agent.yaml`; `deploy/helm/addons/dashboards/cluster.json`; `deploy/helm/tests/observability.assert.jq`
- Modify: `deploy/kind/up.sh` (the step `observability`), `deploy/helm/platform/templates/network-policies.yaml` (Prometheus may scrape Postgres and Kafka in `data`), `deploy/compose/grafana/check-dashboards.sh` (an optional third argument: a second directory of dashboards), `deploy/compose/grafana/dashboards/checkout.json` (only if step 3 says so), `.github/workflows/ci.yml` (`kind-smoke`), `docs/adr/0027-the-telemetry-stores.md` (a dated note), `AGENTS.md`

**Interfaces:**
- **Consumes:** the address `collector.observability:4317`, which every chart already sends to, and Envoy's tracing from Task 5.
- **kube-prometheus-stack:** Alertmanager and node-exporter off; `prometheusSpec.enableOTLPReceiver: true` ([values.yaml](https://github.com/prometheus-community/helm-charts/blob/kube-prometheus-stack-94.1.0/charts/kube-prometheus-stack/values.yaml)), seven days of retention and the out-of-order window of Compose's `prometheus.yml`; monitors for the operators that publish metrics, written here because their CRDs arrive with this chart; Grafana 13.3.2 without a sign-in and without preinstalled plugins, on kind only; node ports 30300 and 30090.
- **Data sources** keep the ids `prometheus`, `loki` and `tempo` and the links between them of `deploy/compose/grafana/provisioning/datasources/datasources.yaml`.
- **Loki** in single-binary mode and **Tempo**, each with Compose's configuration and a volume on `newstore-worker`.
- **The collector, twice.** `collector` (a Deployment): Compose's pipelines with the cluster's addresses. An assertion compares `service.pipelines` of the rendered configuration with `deploy/compose/otel-collector/config.yaml`, so the two cannot drift unseen. `collector-agent` (a DaemonSet, the control plane node included): pod logs from the node, without the namespace `newstore`, whose services already send logs over OTLP.
- **Dashboards:** the two JSON files stay where they are; `up.sh` loads them, and `cluster.json` (uid `newstore-cluster`, title "newstore: the cluster"), as ConfigMaps. `cluster.json`'s panels: restarts by pod, OOM kills, CPU throttling, wanted and ready copies per workload, pending pods, memory against request and limit per pod.

**Checked first:**

| Unverified | Step | Fallback |
|---|---|---|
| Envoy's span attributes, and its path without the query string (moved here from Task 5: the collector exists only now) | 3 | The dashboard's query is written from a real span; the access log's format drops the query |
| The stores fit their requests with cluster metrics added | 5 | The cut list, in its order |

- [x] **Step 1: The stores and Grafana**

Write the three values files and the assertions (each pod's requests and limits, no Alertmanager, the three data source ids). `up.sh --from observability`. Expected: `curl -s http://localhost:3000/api/health` has `"database":"ok"`; `curl -s http://localhost:3000/api/datasources/uid/<id>/health` says `OK` for the three ids; `curl -s http://localhost:9090/-/ready` answers 200. Commit: `feat(kind): Prometheus, Loki, Tempo and Grafana in the cluster`.

- [x] **Step 2: The two collectors**

Expected within 90 s of `curl --cacert ca.crt 'https://localhost:8443/api/videos?q=sourdough'`: Tempo has a trace of `gateway` and Loki a line with `{service_name="catalog"}` (both through Grafana's proxy, as `telemetry.sh` asks); Prometheus has `http_server_request_duration_seconds_count{job="catalog"}` and `kube_pod_container_status_restarts_total`; Loki has a line from the Postgres pod, which the agent read. Commit: `feat(kind): a collector for OTLP and an agent for pod logs`.

- [x] **Step 3: The front door's span**

Request `https://localhost:8443/api/videos?q=marker-7c1e`. Read that trace from Tempo by its `X-Trace-Id`. Expected: a span of `front-door` is the root, and the gateway's span is its child. Write down the span's attributes. `marker-7c1e` must be in no attribute of the `front-door` span and in no line of Envoy's access log (Loki). Then make the checkout dashboard's "Recent purchases" query match the pay request on both stacks; if it changes, stop the cluster (`stop.sh`), check the query on Compose, stop Compose (never `down -v`) and start the cluster again. Commit: `feat(kind): the trace starts at Envoy, named front-door`.

- [x] **Step 4: The dashboards**

Load the three dashboards. Expected: `deploy/compose/grafana/check-dashboards.sh http://localhost:3000 http://localhost:9090 deploy/helm/addons/dashboards` finds the three uids, and every metric `cluster.json` names is in Prometheus. The checkout's metrics arrive with Task 8, so this step may list them as missing and must list nothing else. Break one name in a copy: the script names the panel. Commit: `feat(grafana): a dashboard for the cluster`.

- [x] **Step 5: Measure**

`kubectl top pods -n observability` after an hour with the system idle and after step 2's requests. Each pod must be under 80 % of its limit, and the namespace inside its quota; otherwise apply the cut list in order and say which cut. The numbers go into ADR 0027's note and the budget table.

- [x] **Step 6: CI, ADR, pull request**

1. **`kind-smoke`** gains: the three data sources are healthy, a trace of `gateway`, a line from the agent, the cluster dashboard's check.
2. **ADR 0027:** a dated note: on the cluster Prometheus also scrapes what cannot push (kube-state-metrics, the kubelets, the operators); two collectors and why; the OpenTelemetry Operator and the collector's own cluster receivers as the alternatives not taken.
3. **AGENTS.md:** "On the cluster a dashboard is the same JSON file. `up.sh --only observability` loads it."
4. **Walkthrough diagram:** a flowchart of the three ways telemetry arrives: OTLP from our services and Envoy, scraping, and the agent's log files. Interview questions:
   - "A pod was OOM-killed last night. Where do you look, and what will you not find?"
   - "Which telemetry do you push and which do you scrape, and why not one way for all?"
   - "How do you get the logs of a pod that no longer exists?"

---

### Task 8: The checkout on the cluster

Branch `phase-5/checkout`. Uses CI first, then the Mac's cluster after Task 7 has merged. Read: topic 03 (rollouts), topic 05 and topic 06.

**Files:**
- Create: `deploy/helm/services/inventory/`, `orders/`, `payments/` (each `Chart.yaml`, `values.yaml`, `templates/all.yaml`; `inventory` and `orders` also `values-load.yaml`); their `*.assert.jq`; `deploy/helm/platform/templates/load-test.yaml`; `deploy/kind/k6.sh`, `k6-job.yaml`, `check-policies.sh`, `paths.txt`
- Modify: `deploy/kind/services.txt`, `deploy/helm/tests/check-budget.sh` (the connection rule), `deploy/helm/platform/values.yaml` (pool sizes, if they change), `.github/workflows/ci.yml` (`kind-smoke`), `docs/adr/0002-*.md` (a dated note), `AGENTS.md`

**Interfaces:**
- **`inventory`:** 2 copies, 320 / 320 MiB, `clients` postgres and kafka, `callers.workloads: [gateway, orders]`, `migration.args: [migrate, seed]`, secrets from `inventory-db` and `inventory-client`. `values-load.yaml`: the three settings and the `k6` client of `compose.load.yaml`.
- **`orders`:** 2 copies, 320 / 320 MiB, `callers.workloads: [gateway]`, `migration.args: [migrate]`, `Orders__WebBaseUrl` from `env.publicOrigin`, secrets from `orders-db` and `orders-client`. `values-load.yaml`: the `k6` client.
- **`payments`:** 1 copy, 192 / 192 MiB, `callers.workloads: [orders, stubs/fakepay]`, secrets from `payments-db` and `payments-fakepay`, the provider's address from `env.fakepayUrl`.
- **`load-test.yaml`** (on only with `--values load`): `k6-keycloak-admin`, and the rules that let the Job `k6` reach Keycloak and FakePay. The services admit it through their own `callers.k6`.
- **`k6.sh`** makes a ConfigMap from `tests/load/*.js` and the Job `k6` (512 / 1,024 MiB, `K6_IMAGE`) with `BASE_URL=http://gateway:8080`, `FAKEPAY_URL`, `KEYCLOAK_URL` and the admin from the Secret.
- **`paths.txt`** is the audit of Decision 17: one line per path, `<caller's namespace/workload> <host:port> allow|deny`. `check-policies.sh` runs a throwaway pod with the caller's labels for each line and tries the port. Every allowed path of the system is there, and for each callee one caller that must be refused.
- **The connection rule** in `check-budget.sh`: for each role, the sum over its workloads of (pool size + 2) × (most pods, with one surge pod), plus 15 for Keycloak and 15 for the rest, must not pass `max_connections`.

**Checked first:**

| Unverified | Step | Fallback |
|---|---|---|
| The services' limits hold under the load test (no OOM kill) | 4 | Raise the limit from the headroom, and change the table in this pull request |

- [x] **Step 1: Failing checks**

Write the three assertion files, `paths.txt` and the connection rule. Expected: `check-charts.sh` fails on the missing charts; `check-budget.sh` with a pool of 20 planted for `orders` fails and names the role and the sum.

- [x] **Step 2: The three charts**

Write them. Expected: the three checks pass. In the kind job: the three hooks complete, five pods are ready, and `kubectl get pods -n newstore` shows no restart. Commit: `feat(helm): charts for Inventory, Orders and Payments`.

- [x] **Step 3: Every path, and no other (Decision 17)**

`deploy/kind/check-policies.sh`. Expected: every `allow` line connects, every `deny` line does not, and the script prints the table. Two cases must be in it: a pod with Orders' labels cannot open Catalog's database port without the Postgres label, and the migration Job's labels can (call 4). Commit: `test(kind): every allowed path connects and a refused caller does not`.

- [ ] **Step 4: One load test by hand** (ran 2026-12-14: copy numbers held, the burst timed out on saturated pools; ADR 0002's measured note, carried to Task 11)

On the Mac: `deploy/kind/up.sh --values load`, then `deploy/kind/k6.sh last-copy.js`. Expected: the correctness thresholds pass (10 sold of 1,000, numbers 1 to 10, the expiry scenario); no pod has `OOMKilled` in its last state; no restart. Record the latency lines and `kubectl top pods` at the burst; they are not a gate here, Task 11 sets the gate. Read `SELECT datname, count(*) FROM pg_stat_activity GROUP BY 1` during the steady load and put it next to the budget.

- [x] **Step 5: CI, ADR, pull request**

1. **`kind-smoke`** gains: `service-token.sh` with the secret from `orders-client`; `check-policies.sh`; "every Deployment is Available and no pod has restarted". `telemetry.sh` asks for a trace, a log line and lag of `orders`, which only a purchase makes, so it joins with Task 11's load test.
2. **ADR 0002:** a dated note: why 132 of 200 no longer holds, the table of Global Constraints with the measured counts of step 4, `max_connections` 250, and PgBouncer (CloudNativePG's `Pooler`) and RDS Proxy as the answers when pods outgrow it.
3. **AGENTS.md, "Cluster":** "A new workload with a database gets a row in `postgres.roles` with its pool size; `check-budget.sh` fails when the sum passes `max_connections`." and "A new call between services is a line in the callee's `callers` and a line in `deploy/kind/paths.txt`."
4. **Walkthrough diagram:** a flowchart of who may call whom in `newstore` and `data`, with one refused arrow. Interview questions:
   - "You scale a service from 2 pods to 20. What happens to Postgres, and what do you do about it?"
   - "A new pod can't reach Postgres, and the Service and DNS are fine. What do you check?"
   - "How do your settings differ between environments, and where does each difference live?"

---

### Task 9: Video and tracking on the cluster

Branch `phase-5/video-tracking`. Uses CI; no turn on the Mac's cluster. Merges last in wave C. Read: topic 01 and topic 02, and Stage 3's topic 02 (scaling SignalR).

**Files:**
- Create: `deploy/helm/services/media/` and `delivery/` (each `Chart.yaml`, `values.yaml`, `templates/all.yaml`; `delivery` also `values-e2e.yaml`); their `*.assert.jq`
- Modify: `deploy/helm/newstore-service/templates/` (a workload's extra `emptyDir`; the migration's own image and resources), `deploy/kind/services.txt`, `deploy/kind/paths.txt`, `.github/workflows/ci.yml` (`kind-smoke`; the new job `kind-e2e`), `AGENTS.md`

**Interfaces:**
- **`media`** has two workloads. `media`: 1 copy, 256 / 256 MiB, `Media__Role: Api`, `callers.workloads: [gateway]`, secrets from `media-db`, `media-client` and `media-s3`, the storage addresses from `env.s3Url` and `env.s3PublicUrl`. `media-worker`: `service: false`, 1 copy, 512 / 1,536 MiB (256 / 1,536 since 2027-01-02, ADR 0035) with a CPU limit, `Media__Role: Worker`, secrets from `media-worker-db` and `media-s3`, and a writable `emptyDir` with a size limit at `ProcessingOptions.WorkDirectory`. The migration runs the worker's image with `[migrate, seed]`, a 256 MiB request and a 1,024 MiB limit, for the seed's encode.
- **`delivery`** has two workloads. `delivery`: 2 copies, 256 / 256 MiB, `Delivery__Role: Api`, `clients` postgres, kafka and redis, `callers.workloads: [gateway]`, `autoscaling.mode: none` until Task 11. `delivery-courier`: `service: false`, 1 copy, 160 / 160 MiB, `Delivery__Role: Courier`, the secret `delivery-courier-db`. `values-e2e.yaml`: the trip's two times of `compose.e2e.yaml`.
- **`kind-e2e`:** the composite action with `values: e2e`; the fixtures made with the worker image's FFmpeg; `npx playwright test` against `https://localhost:8443`; on failure, the report and every pod's log as artifacts. Compose's `e2e` job stays as it is until Task 12.

**Checked first:**

| Unverified | Step | Fallback |
|---|---|---|
| The browser's WebSocket works through an HTTP/2 edge | 3 | HTTP/1.1 only on the `https` listener, set through the client policy ([API reference](https://gateway.envoyproxy.io/docs/api/extension_types/)), and said in ADR 0032 |
| The runner's disk and time hold a second kind job | 3 | Decision 19's list |

- [x] **Step 1: Failing checks, then the two charts**

Write the assertion files first (two Deployments per chart; the worker's volume and CPU limit; no Service for the worker and the courier; the migration's image; one address for Delivery in the gateway's values). Expected: `check-charts.sh` fails, then passes with the charts; `check-budget.sh` still passes with all ten services. Commit: `feat(helm): charts for Media and Delivery, two workloads each`.

- [x] **Step 2: The smoke checks**

`kind-smoke` gains `routing.sh https://localhost:8443 ca.crt` (all four checks now have their service), `seed.sh https://localhost:8443/api http://localhost:4566 ca.crt`, the worker's FFmpeg version through `kubectl exec`, and "every Deployment is Available and no pod has restarted" over all of `newstore` and `stubs`. Expected: green. Commit: `ci(kind): the routing and seed checks run against the cluster`.

- [x] **Step 3: The browser tests on the cluster** (not built in Task 9's pull request, #242; built by Task 12, #293: the four specs passed unchanged on the cluster in run 51379330021)

Add `kind-e2e`. After Tasks 7 and 8 have merged, merge `main`. Expected: `checkout.spec.ts`, `delivery.spec.ts`, `video.spec.ts` and `trace.spec.ts` pass with no change to a spec. `delivery.spec.ts` is the WebSocket's proof, and `trace.spec.ts` is the proof that one purchase is one trace from `front-door` to Delivery on the cluster. If the map never moves, read the upgrade's status in Envoy's access log, apply the fallback, and run again. If a spec fails for a reason outside this task, stop and report with the trace attached. Commit: `ci: the browser tests run against the cluster`.

- [x] **Step 4: The courier and the worker stop cleanly**

In `kind-smoke`: delete the `delivery-courier` pod and the `media-worker` pod. Expected: each is gone in under 15 s, with the host's shutdown line in its log and no `Killing` at the grace period's end, and its replacement becomes ready. A takeover in the middle of a trip or of an encode stays proven where it already is: name, in the pull request, the tests of `tests/Delivery.Tests` and `tests/Media.Tests` that kill a courier and a worker mid-work. The owner's by-hand check deletes a Delivery pod during a real trip ("Phase 5 is done when").

- [x] **Step 5: Docs, pull request**

1. **AGENTS.md, "Cluster":** "A service with two roles is one chart with two workloads and one migration."
2. **`paths.txt`** gains Media's and Delivery's lines; `check-policies.sh` stays green.
3. **Walkthrough diagram:** the design's sequence diagram of the live map: the WebSocket through Envoy and the gateway to one Delivery pod, a position consumed by the other, and the Redis backplane between them. Interview questions:
   - "Two pods serve one WebSocket app with no sticky sessions. What makes that work?"
   - "Who balances the two Delivery pods now that the gateway has one address, and per what?"
   - "Your worker needs to write temporary files and the root filesystem is read-only. What do you do, and what limits it?"

---

### Task 10: Probes, shutdown and rollouts

Branch `phase-5/rollouts`. Owns the Mac's cluster in wave D. A hard part: it gets the deeper walkthrough. Read: topic 02 and topic 03.

**Files:**
- Create: `tests/load/rollout.js`, `deploy/kind/rollout-proof.sh`, `docs/adr/0034-rollouts-without-a-dropped-request.md`
- Modify: `.github/workflows/ci.yml` (`kind-smoke`), `tests/load/README.md`, `deploy/helm/newstore-service/` (only if a number changes, with the measurement), `AGENTS.md`

**Interfaces:**
- **`rollout.js`:** a constant arrival rate of 50 requests a second for 120 s at `${ORIGIN}/api/videos` (default `https://localhost:8443`, with the CA file). Thresholds: `http_req_failed: rate==0`, a counter of 5xx answers `count==0`, `dropped_iterations: count==0`.
- **`rollout-proof.sh`:** (1) refuses to start unless every workload with a budget has a ready pod on `newstore-worker` and the rate limiter is off (the load values); (2) starts `rollout.js` with k6 in a container on the host's network; (3) `kubectl rollout restart` of `gateway` and `catalog`, and waits for both; (4) `kubectl drain newstore-worker2 --ignore-daemonsets --delete-emptydir-data`, lists the Pending pods, then `kubectl uncordon`; (5) waits for every Deployment to be Available; (6) exits with k6's result; (7) fails unless `max(kafka_consumer_group_lag)` is 0 within 2 minutes; (8) fails if any container restarted.

**Checked first:**

| Unverified | Step | Fallback |
|---|---|---|
| k6 on the host's network reaches port 8443 on the Mac's Docker and on the runner | 1 | A Job pinned to `newstore-worker` that calls the Envoy Service, with the certificate check off, and the walkthrough says the port mapping is then not on the path |
| The soft spread puts one copy on each worker | 3 | Stop and report; a required spread is the main session's call, because it changes what a drain can do |

- [x] **Step 1: The script, against a still cluster**

`deploy/kind/up.sh --values load`. Run `rollout.js` alone. Expected: 6,000 requests, none failed. Commit: `test(load): a steady load for the rollout proof`.

- [x] **Step 2: The proof fails first** (seen once: 14 of 5,823 requests failed with 5xx without the sleep, CI run 49693624331; the other two runs had no room for the drain or timed out, ADR 0034)

Install `gateway` and `catalog` with `--set workloads.<name>.shutdown.preStopSeconds=0`, and run `rollout-proof.sh`. Expected: failed requests, counted in k6's summary. Keep the number and the pod events for the walkthrough: it is the lesson. If nothing fails in three runs, write that down with what kube-proxy and Envoy did, and do not claim the sleep is needed for a reason that was not seen.

- [ ] **Step 3: The proof passes** (the drain moved to nightly by the owner, 2026-12-16: `nightly.yml`, job `kind-drain`; the rolling restart stays in `kind-smoke`. With the sleep, the drains lost no request but dropped arrivals during a ~5 s stall, #258; ADR 0034)

With the charts' own values. Expected: `rollout-proof.sh` exits 0 three times in a row; each run prints the Pending pods during the drain, which are single-copy pods and replacements only. Commit: `test(kind): a rolling restart and a node drain drop no request`.

- [x] **Step 4: A consumer stops cleanly (Review Focus 3)**

Delete one `orders` pod and one `delivery` pod while the load runs. Expected for each: gone in under 15 s, the host's shutdown line in its log, and its consumer group has one member less within 5 s (`kafka-consumer-groups.sh --describe` in the Kafka pod), not after the session timeout. Positions keep arriving on the other Delivery pod.

- [x] **Step 5: `helm rollback`**

`helm upgrade catalog --set workloads.catalog.probes.readiness.path=/health/nope --wait --rollback-on-failure`. Expected: the new pod never becomes ready, the old two keep serving, the release returns to the previous revision by itself, and `rollout.js` running beside it loses nothing.

- [x] **Step 6: CI, ADR, pull request**

1. **`kind-smoke`** runs `rollout-proof.sh` as its last check (call 7).
2. **ADR 0034:** the numbers of Global Constraints and why each (surge 1 and unavailable 0; the sleep and what it waits for; 30 s inside 45 s); a budget only for two or more copies; what a drain does on a cluster with one spare worker; Argo Rollouts and a canary by route weights as what was not built. Steps 2 and 3's numbers.
3. **Deeper walkthrough:** the shutdown sequence step by step with the test that proves each part, then one small change for the owner: set `maxUnavailable: 1` and `maxSurge: 0` for Catalog, run the proof, and explain the result.
4. **Walkthrough diagram:** a sequence diagram from `kubectl rollout restart` to the old pod's exit: the endpoint's removal, the `preStop` sleep, SIGTERM, the requests in flight, and the point where a request is lost without the sleep. Interview questions:
   - "What happens between `kubectl apply` and the last old pod's exit, and where can a request be lost?"
   - "What does Kubernetes do when each of the three probes fails, and why is the database not in liveness?"
   - "What is a PodDisruptionBudget for, and why not give one to a single-copy workload?"

---

### Task 11: Autoscaling and the last copy

Branch `phase-5/autoscaling`. Uses the Mac's cluster after Task 10 has merged. A hard part: it gets the deeper walkthrough. Read: topic 04, with the main session's addition on KEDA, and Stage 1's topic on the last copy.

**Files:**
- Create: `deploy/helm/newstore-service/templates/_scaledobject.tpl`, `deploy/kind/autoscaling-proof.sh`, `docs/adr/0035-autoscaling.md`
- Modify: the values of `gateway`, `catalog`, `inventory`, `orders` (`autoscaling.mode: hpa`) and `delivery` (`keda`), their `*.assert.jq`, `.github/workflows/ci.yml` (`kind-smoke`), `tests/load/README.md` (a kind section), `docs/adr/0025-rate-limits-live-in-the-gateway.md` (a dated note), `deploy/kind/paths.txt` (KEDA to Kafka)

**Interfaces:**
- **Consumes:** Task 2's partition table, Task 8's `k6.sh`, Task 10's `rollout.js`.
- **HPAs:** `min: 2`, `max: 3`, CPU at 70 % of the request, for the four HTTP services ([HorizontalPodAutoscaler](https://kubernetes.io/docs/tasks/run-application/horizontal-pod-autoscale/)).
- **Delivery's `ScaledObject`:** `min: 2`, `max: 3`, a `kafka` trigger with `bootstrapServers` from `env.kafkaBootstrapServers`, `consumerGroup: NewStore.Delivery.delivery.positions`, `topic: delivery.positions` and a `lagThreshold` the task sets from a measurement, and a `cpu` trigger ([Kafka scaler](https://keda.sh/docs/2.21/scalers/apache-kafka/), [CPU scaler](https://keda.sh/docs/2.21/scalers/cpu/)). The template refuses a `max` above `autoscaling.kafka.smallestTopicPartitions`, which Delivery's values set to 3 with the topic's name beside it.
- **`autoscaling-proof.sh`:** drives a load, waits for an HPA to want 3 pods and for the third to be ready, then makes a backlog on `delivery.positions` and waits for Delivery's third pod; fails after 5 minutes of either wait.

**Checked first:**

| Unverified | Step | Fallback |
|---|---|---|
| One `ScaledObject` can hold the `cpu` trigger next to the `kafka` trigger | 1 | The `kafka` trigger alone, said in ADR 0035 |
| The limits hold with two copies under the burst | 2 | Raise the limit from the headroom; the table changes here |
| kind in CI meets `P99_MS=3500` and `BURST_P99_MS=8000` | 3 | Answer 2: three runs, kind's own bounds, an ADR |

- [x] **Step 1: Failing assertions, then the autoscalers**

Assert: four HPAs with the numbers above and no fixed `replicas` in those Deployments; one `ScaledObject` for Delivery and no HPA of ours for it; `max: 4` for Delivery fails `helm template` with a sentence that names `orders.orders` and its 3 partitions. Expected: the checks fail, then pass. On the cluster: `kubectl get hpa -n newstore` lists five (KEDA makes Delivery's), each with a current CPU reading and not `<unknown>`. Commit: `feat(helm): HPAs on CPU and a ScaledObject on consumer lag`.

- [x] **Step 2: The last copy, with two copies of each**

`deploy/kind/up.sh --values load`, then `deploy/kind/k6.sh last-copy.js`. Expected: exactly 10 sold of 1,000 and the numbers 1 to 10 in both editions; the expiry scenario passes; no OOM kill. And the proof that two copies took part: Prometheus shows `POST /orders` served by two pods of `orders`, and reservations taken by two pods of `inventory`. Run it three times. Commit: `test(kind): the last copy sells exactly once with two copies of Orders and Inventory`.

- [x] **Step 3: The gate in CI**

`kind-smoke` runs the same Job with `P99_MS=3500` and `BURST_P99_MS=8000`, after the smoke checks and before the rollout proof, then `telemetry.sh`. Expected: green three times in a row (rerun the job). If a latency bound is missed, do not loosen it in place: collect three runs' numbers, propose kind's bounds from them in `tests/load/README.md` and in ADR 0036 ("kind's own load-test bounds"), and mark the pull request as needing the owner's word on the numbers. A correctness threshold is never changed.

As built (the owner, 2026-12-21; ADR 0036): kind keeps CI's bounds with a lighter load (100 buys a second, and 250 buyers since 2026-12-23; 500 before). The latency gate runs the same script from k6 on the runner through the front door (`deploy/kind/k6-front-door.sh`), and the Job gates correctness only (`LATENCY_BOUNDS=off`), because on GitHub's AWS-hosted runners the pod network between the gateway and the Job's pod stalls (#261). Step 2's runs were made in CI's `kind-smoke`, not on the Mac's cluster. On an AWS runner the Job's burst still stalls and fails its correctness thresholds (run 50890922096, attempt 2) while the front door's run passes, so there the Job does not block (the owner, 2026-12-21); everywhere else it does. The owner, 2026-12-23 (ADR 0036, "kind's burst is 250 buyers"): kind's burst went from 500 to 250 buyers, the bounds unchanged. With 500, the front door's burst p99 was 3.17 to 4.48 s on the AWS-hosted runners (8 runs) and 3.28 s once, then 5.17 to 8.02 s, on the Azure-hosted ones (9 runs); run 51142346253 failed at 8.02 s on a commit that changed only documents, with correctness met, and passed at 7.11 s on its rerun. Why: the 8 s bound stays a real bound instead of a coin toss on the slow runners. The alternatives were raising kind's `BURST_P99_MS` to 12 s, which would let a burst 2.7 times slower than the slowest AWS run pass, and merging as it was and rerunning each red run, which teaches everyone to rerun the gate instead of reading it. Interview: "Your latency gate fails now and then on the slower CI runners, on commits that change no code. Do you raise the bound, shrink the load or rerun until green, and what does each cost?"

- [x] **Step 4: Connections at the most pods (Review Focus 5)**

Scale the four HPA workloads and Delivery to 3 by hand, start a rollout of `orders` so a surge pod exists, and run the steady load. Expected: `SELECT count(*) FROM pg_stat_activity` stays under 250 and each database under its budget row; no service logs a pool timeout. The counts go into ADR 0035.

As done (Task 11, ADR 0035): that state cannot exist under `newstore`'s quota. At rest `newstore` asks 4,000 MiB of requests; the five third copies add 1,408 (gateway, catalog and delivery 256 each, inventory and orders 320 each) and the surge pod of `orders` 320: 5,728 against 5,120 (`check-budget.sh`: "at its autoscalers' maximum newstore asks 5408 MiB; the quota refuses 288 of it"). So the step was measured where the connections are, and the rest is arithmetic. Measured in CI (run 50039001678, catalog then at 192 MiB): orders at 3 plus a paused surge pod, inventory at 3, the last-copy load from the runner: `pg_stat_activity` 125 of 250 at the busiest sample (orders 44 of its 48, inventory 33 of 48; catalog 6 and delivery 7, both at 2 copies), no pool timeout. The rest at their maximum plus a surge pod is `check-budget.sh`'s sum of (pool + 2) × pods: catalog (5 + 2) × 4 = 28, delivery 28 plus the courier's 12, 246 of 250 in all; the gateway has no database.

- [x] **Step 5: The autoscalers act, and a refusal shows (Review Focus 5)**

`deploy/kind/autoscaling-proof.sh`. Expected: an HPA goes from 2 to 3 under `rollout.js` at a higher rate, and back; Delivery goes from 2 to 3 while lag on `delivery.positions` is above the threshold, and back. The backlog is made with Kafka's own producer tool in the Kafka pod; no setting of Delivery changes (call 7). If the handler drains it too fast to see, stop and ask the main session before changing any value. Then, on the Mac only, lower `newstore`'s quota by hand below the third pod's request and repeat the HTTP half. Expected: the HPA wants 3, the ReplicaSet's events say `exceeded quota`, the cluster dashboard shows wanted above ready; restore the quota.

As done (Task 11): the Mac's Docker stayed off, so the refusal was proven in CI instead, by a TEMP step reverted afterwards: run 50699295946 (head 1b13860), step "TEMP a quota refuses the third pod, from the minimum". At 01:03:14 it printed "newstore requests: used 4000Mi of 5Gi, every autoscaler at its minimum; lowered to 4064Mi, below any third pod". Under 200 searches a second, catalog's HPA then read "catalog catalog cpu=167% wants=3 spec=3 ready=2" (01:03:56) and "catalog catalog cpu=209% wants=3 spec=3 ready=2" (01:05:11). The quota read "requests.memory: 4000Mi/4064Mi" (01:05:11), and the dashboard's two queries for catalog returned 3 and 2. Then "quota restored to 5Gi". No ReplicaSet event from the lowered quota is in the log: the step printed only events from before 01:03:14. The text of an `exceeded quota` refusal was seen at the normal 5Gi quota, around the TEMP Job runs, for example "catalog-79c645df46 Error creating: pods "catalog-79c645df46-dqsql" is forbidden: exceeded quota: memory, requested: requests.memory=256Mi, used: requests.memory=5088Mi, limited: requests.memory=5Gi" (00:49:54, during the second Job run). It has not been repeated on the Mac.

- [x] **Step 6: CI, ADRs, pull request**

1. **`kind-smoke`** gains `autoscaling-proof.sh` between the load test and the rollout proof.
2. **ADR 0035:** who scales by what, and why CPU is the wrong signal for a consumer; the partition ceiling; a `ScaledObject` or an HPA, never both; metrics-server's flag on kind; what the quota does to a scale-up; the Prometheus adapter as the alternative. The measurements of steps 2, 4 and 5.
3. **ADR 0025:** a dated note: with two gateway pods each keeps its own counters, so a client can get up to twice the limit; the shared store that would fix it; why the flood check was resized.
4. **Deeper walkthrough:** why the last copy is safe with any number of pods (the one conditional `UPDATE` in Postgres, the unique copy number), with the test, then one small change for the owner: scale `orders` and `inventory` to 3 and run the test again.
5. **Walkthrough diagram:** a flowchart of two control loops: CPU to metrics-server to the HPA, and lag to KEDA to the HPA it makes, with the three ceilings (the maximum, the partitions, the quota). Interview questions:
   - "Why can't you scale a Kafka consumer on CPU, and what limits how far you can scale it at all?"
   - "1,000 buyers, 10 copies, two pods of everything. What stops the eleventh sale?"
   - "Your rate limit is 60 a second and you run three gateway pods. What is the real limit?"

---

### Task 12: Phase 5 done

Branch `phase-5/done-5`. Owns the Mac's cluster. Read: topics 01 to 08 again, for the mock interview.

**Files:**
- Modify: `.github/workflows/ci.yml` (`kind-e2e` and `kind-smoke` in their final order; the Compose `e2e` job leaves), `.github/workflows/nightly.yml` (the Compose `e2e` job arrives), `README.md` (the status line, the layout), `AGENTS.md` (Commands), `docs/getting-started.md`, `tests/load/README.md`
- Create: `docs/sprints/sprint-08.md` (if the main session has not)

**Interfaces:**
- **`kind-e2e`, final:** readiness, the four specs, `check-dashboards.sh` with the cluster dashboard, `flood.sh https://localhost:8443 ca.crt` against two gateway pods.
- **`kind-smoke`, final order:** the cluster's refusals, the `ExternalSecret`s, `front-door.sh`, `routing.sh`, `seed.sh`, `service-token.sh`, `check-policies.sh`, the last-copy Job, `telemetry.sh`, the dashboards, the autoscaling proof, the rollout proof, "every Deployment is Available". Since 2026-12-25 the autoscaling proof runs in its own job, `kind-autoscale`, on a cluster of its own, and `kind-smoke` waits for the autoscalers' minimum in its place (the owner's choice: `kind-smoke` took 46 to 55 of its 60 minutes).
- **`nightly.yml`:** the Compose `e2e` job as it is today, in its own concurrency group.

- [x] **Step 1: The final jobs** (#293, run 51379330021: every job green; the limits are 60 minutes, the owner's of 2026-12-22)

Add the flood and the dashboard check to `kind-e2e`. Expected: `charts`, `kind-smoke` and `kind-e2e` green on the branch, each under its 40-minute limit; write the three durations and `df -h`'s lowest free space into the pull request.

- [x] **Step 2: Compose's browser tests move to the night** (#293; the nightly pass is still to come: the owner starts it after the merge)

Only after step 1 is green: move the job. `build-test`, `web` and `compose-smoke` do not change. Expected: the pull request's checks no longer list `e2e`; after the merge, `gh workflow run nightly` runs it once and it passes (it must pass once before the phase counts as done). Commit: `ci: the browser tests gate on the cluster; Compose's run nightly`.

- [ ] **Step 3: From nothing, on the Mac, without a browser** (held: the Mac's Compose stack was in use; the steps are in #293)

`deploy/kind/down.sh`, record `docker stats` for `sql-labs` and `azure-local`, then time `deploy/kind/up.sh`. Expected: it ends with every Deployment Available; the three smoke scripts of the front door pass; `helm rollback orders` to the previous revision works and the search keeps answering; a deleted Delivery pod is replaced; the other projects' containers are untouched. Then `deploy/kind/down.sh` and `docker compose up -d --wait`: Compose works as before. Write the owner's steps (below) into the pull request.

- [x] **Step 4: Docs, follow-ups, pull request** (#293; the follow-ups are offered there)

1. **README:** the status line says Phase 5 is done, waiting for the owner's checks; the layout is final.
2. **AGENTS.md, Commands:** the kind commands as they ended up.
3. **`docs/getting-started.md`:** the Phase 5 row says done, with the date.
4. **Follow-up issues,** offered to the owner, not opened without a word: Kafka with TLS and users (Phase 6); kind on PostgreSQL 19 when CloudNativePG 1.30.3 is two weeks old; egress policies; a shared store for the rate limiter; version bumps for `versions.env`.
5. **Walkthrough:** what each check proves. Diagram: this plan's install-order flowchart with the job that proves each step. Interview questions:
   - "What does your pipeline prove before a deploy, and what can it not prove?"
   - "How do you run your system locally, and how far is that from production?"
   - "Push deploy from CI or pull deploy with GitOps: what does each give you?"

---

## Phase 5 is done when

**Sprint 7, after wave C: the whole system runs on kind.**

1. On `main`, `charts`, `kind-smoke` and `kind-e2e` are green next to `build-test`, `web`, `compose-smoke` and Compose's `e2e`.
   - `kind-smoke` creates the cluster, installs everything from the store's first secret to the last service, and passes the front door, routing, seed and service-token checks against it.
   - `kind-e2e` passes the four browser specs at `https://localhost:8443`, unchanged, with one purchase as one trace from `front-door` to Delivery.
   - `charts` finds no memory total above the budget and no secret value in a values file.
2. The owner takes the mock interview on topics 01, 05, 06 and 07 and fills in `docs/sprints/sprint-07.md`.

**Sprint 8, after wave E: it behaves like production.**

3. **In CI, on `main`:**
   - every test of the design's Decision 21 passes against the cluster;
   - the last-copy test on kind sells exactly 10 copies to 1,000 buyers with two copies of Orders and of Inventory;
   - the rollout proof passes: no failed request through a rolling restart of the gateway and Catalog and a drain of a worker;
   - an HPA and the KEDA `ScaledObject` are each seen to add a pod;
   - `build-test`, `web` and `compose-smoke` are still green, and the nightly run of Compose's browser tests has passed once.
4. **On the Mac, by the owner:**
   - `deploy/kind/up.sh` brings the whole system up from nothing; the fence holds, and `sql-labs` and `azure-local` are untouched (`docker stats` before and after);
   - the owner buys a DVD at `https://localhost:8443` in their own browser, watches the courier, and opens the purchase's trace in Grafana at `http://localhost:3000`: one trace from `front-door` to Delivery;
   - the owner deletes a Delivery pod during a trip and the map keeps moving; drains a worker (`kubectl drain newstore-worker2 --ignore-daemonsets --delete-emptydir-data`) and the site stays up; runs `helm rollback` on one service;
   - the owner makes the small change of Task 10's and Task 11's walkthroughs;
   - `deploy/kind/down.sh`, then `docker compose up -d --wait` works as before.
5. **And, as every phase:** the README, AGENTS.md and the decision records 0028 to 0035 are current; sprint 8 ends with the mock interview on Stage 5's remaining topics (02, 03, 04, 08) and the Review and Retro of `docs/sprints/sprint-08.md`.
