---
paths:
  - "/deploy/kind/**"
  - "/deploy/helm/**"
  - "/.github/**"
  - "/tests/smoke/**"
  - "/tests/load/**"
---

# The cluster: rules for kind, the charts and CI

Phase 5 runs the system on a kind cluster (`docs/plans/2026-12-10-phase-5-kubernetes.md`). These are the rules for its
scripts, its charts and the CI jobs that run them.

- `AGENTS.md`, "On the Mac", says who may run the cluster and that it never runs beside Compose. Its "Rules that hold
  everywhere" has "The same tests, unchanged": a threshold changes only with measurements and the owner's word.
- `deploy/kind/README.md` has every script and command.
- `tests/load/README.md` has the load tests, their bounds and the measurements behind them.

## The fence

- Each node's allocatable memory is cut down (1,536 MiB of pods on the control plane node, 5,120 MiB on each
  worker), so the cluster cannot take more than about 11.9 GiB whatever the limits say.
- Never raise a node's share, and never remove the reservation from `deploy/kind/cluster.yaml`.
- No newstore pod runs on the control plane node. Its taint stays.

## The memory rule

- The sum of memory requests plus Kubernetes itself stays under 12 GiB, and the sum of limits under 15,308 MiB
  (about 14.95 GiB).
- The limit was 14,541 until the Envoy Gateway controller got its second copy (ADR 0032), then 14,797 until catalog
  got 256 MiB and 14,925 until Tempo got 512 MiB (ADR 0035), and 15,053 until Community came to the cluster as one
  copy (the owner, 2027-01-02; ADR 0039).
- `deploy/helm/tests/check-budget.sh` adds them up and fails CI above either, so a new pod needs room made for it
  first.
- A pod needs its whole request free on one worker, and with F MiB free on the two workers only F / 2 is sure on one.
  So `check-budget.sh` also fails when the workers' free room at rest (5,120 MiB each, less every pod at rest there)
  is under twice the largest pod that starts at rest, under twice catalog's Job or surge pod beside the third copies
  the rollback proof's load brings, or under a quota's headroom (ADR 0034, the note of 2027-01-02).
- A .NET pod's memory request equals its limit, and it has a CPU request and no CPU limit.
- When a pod is OOM-killed, raise its limit and change the budget table in the same pull request; for Redis, lower
  its `maxmemory` first, because Redis's memory follows its bound and a higher limit counts against the budget (the
  owner, 2026-12-31; ADR 0043).
- A change that would remove the second copies of the request path stops and goes to the owner.

## Version pins

- Version pins live in `deploy/kind/versions.env` and nowhere else.
- A pin is the newest release that is at least two weeks old, unless a newer one fixes something we need; say which
  in the pull request.
- Every image has `linux/arm64` (the Mac) and `linux/amd64` (CI): `deploy/kind/check-images.sh` checks every pin, and
  every image an add-on chart names at its pin, with `docker buildx imagetools inspect`.

## Images

- Images are pushed to the local registry as `localhost:5001/newstore/<name>:<git short sha>`.
- A chart never uses `latest` or `local`.

## Secrets

- No secret value in git, a values file included (`AGENTS.md` has this rule for every area).
- A secret is a key in the secret store and an `ExternalSecret` in `deploy/helm/platform/`; the seed Job creates the
  key with a random value once and never changes it (ADR 0031).
- A chart names the Secret it reads and never holds a value.
- A new database is one row of `postgres.roles` in `deploy/helm/platform/values.yaml`: its role, its database, its
  password and its workloads' connection strings follow.
- `deploy/helm/tests/check-secrets.sh` fails CI on a value.
- The realm's sample users and Floci's fixed access key (`test`/`test`, which `up.sh` makes as
  `stubs/floci-credentials`) are test data and the only exceptions.

## A service's chart

- A service's chart is `deploy/helm/services/<name>/`: values and one include.
- Probes, the shutdown sequence, the security context and the network policy come from the library chart
  `deploy/helm/newstore-service/`; change them there, for every service at once.
- A service chart takes the library as a `file://` dependency, which `helm dependency update` copies into its ignored
  `charts/` directory. The scripts run it, so after editing the library run `deploy/helm/tests/check-charts.sh`
  (lint, kubeconform and the chart's `<name>.assert.jq`), not a bare `helm template`.
- A copied value of an upstream chart has a comment that says why it is there.
- A service with two roles is one chart with two workloads and one migration (`media` and `media-worker`, `delivery`
  and `delivery-courier`).
- A workload that must write files besides `/tmp` lists an `emptyDirs` entry with a `sizeLimit` (the root filesystem
  stays read-only).
- A migration that needs another image or more memory sets `migration.image` or `migration.resources`.

## Network policies

- Network policies deny by default.
- A new call between services is a line in the callee's `callers` and a line in `deploy/kind/paths.txt`.
- The gateway may trust a network of proxies only where a policy limits who can connect to it.
- No service has a port of its own on the cluster: use `kubectl port-forward`, as an operator would.
- A port-forward connects to a pod whatever its NetworkPolicy says (measured, ADR 0028), so a check that must go
  through a policy runs from a pod instead.

## Two copies and autoscalers

- Every service must be safe as two copies. The code's side of this rule (a new background loop comes with a
  two-hosts test) is in `dotnet.md`.
- A workload has an HPA or a KEDA `ScaledObject`, never both, and a consumer's maximum is the partition count of the
  smallest topic it reads.
- A new workload with a database gets a row in `postgres.roles` with its pool size; `check-budget.sh` fails when the
  sum passes `max_connections`.
