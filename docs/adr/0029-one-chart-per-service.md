# 0029. One chart and one release per service, on a shared library chart, installed by a script

## Status

Accepted

## Date

2026-12-10

## Context

Phase 5 runs every service on Kubernetes. Each service needs the same dozen objects (a Deployment with probes, a shutdown sequence and a security context, a Service, a ServiceAccount, a ConfigMap, a disruption budget, an autoscaler, a network policy) and a migration that runs before its new pods. Written per service, ten copies of the probe numbers drift apart. Written as one release for everything, a bad deploy of one service is a bad deploy of all of them.

## Decision

- **A library chart, `deploy/helm/newstore-service/`,** writes every object. A library chart "defines chart primitives or definitions which can be shared by Helm templates in other charts", and "cannot be deployed" by itself ([library charts](https://helm.sh/docs/topics/library_charts/)). The probes, the shutdown, the security context, the rollout, the spread and the network policy have no value to turn them off: a service can change a number or a path, not the shape.
- **A thin chart per service, `deploy/helm/services/<name>/`:** its values (the contract in the Phase 5 plan) and one template, `{{ include "newstore-service.all" . }}`. The environment's addresses come from `deploy/helm/env/kind.yaml`.
- **One release per service,** in the namespace `newstore`. `deploy/kind/up.sh` installs them in the order of `deploy/kind/services.txt`.
- **The migration is a Helm hook,** `pre-install,pre-upgrade`: a Job named `<workload>-migrate` that runs the workload's image with `migrate` (or `migrate seed`), the same Secret, settings and resources, `backoffLimit: 2` and `activeDeadlineSeconds: 300`. "If the resource is a Job or Pod kind, Helm will wait until it successfully runs to completion", and "if the hook fails, the release will fail" ([chart hooks](https://helm.sh/docs/topics/charts_hooks/#writing-a-hook)). So a migration that fails stops the upgrade before any pod is replaced. The Job's ServiceAccount (`<workload>-migrate`) and ConfigMap (`<workload>-migrate-config`) are hooks too, with weight `-5` against the Job's `0`: Helm sorts a phase's hooks "in ascending order" of weight, so on a first install they exist before the Job, although the release's own objects do not exist yet. All three use `before-hook-creation`, which deletes the previous hook only when the next one is made ([hook deletion policies](https://helm.sh/docs/topics/charts_hooks/#hook-deletion-policies)), so the last Job and its log stay readable.
- **A chart check in CI** (`deploy/helm/tests/check-charts.sh`, `check-budget.sh`, `check-secrets.sh`) renders every chart without a cluster.

## Alternatives considered

- **An umbrella chart** with every service as a subchart: one `helm upgrade` for the whole system. A subchart's templates render as part of the parent's release ([subcharts and globals](https://helm.sh/docs/chart_template_guide/subcharts_and_globals/): the parent's output lists `mychart/charts/mysubchart/templates/configmap.yaml`), and `helm rollback` "rolls back a release to a previous revision" (`helm rollback --help`). So one release means one revision history for all ten services: a bad Catalog deploy is rolled back by rolling back everyone, and a failed hook of one service fails the upgrade of all.
- **One generic chart,** installed ten times with different values, as [bjw-s's app-template](https://bjw-s-labs.github.io/helm-charts/docs/app-template/) does ("a companion Helm chart that works alongside the Common Library to deploy any application"). It gives the same releases with one chart less per service. We keep a thin chart per service because a service's chart is where its own later additions go (a second workload, a values file per test) and where `helm install` names the service. The library is the same idea one level down.
- **Helmfile,** "a declarative spec for deploying helm charts" ([Helmfile](https://helmfile.readthedocs.io/en/latest/)): it would replace `up.sh`'s loop with a file of releases. It is another executable that "delegates to `helm`", and AGENTS.md allows nothing on the Mac for the cluster beyond kind, Helm and kubectl. `up.sh` does the same with a list and a loop.
- **Argo CD or Flux** (GitOps): a controller in the cluster applies what is in git. Argo CD uses Helm "only ... to inflate charts with `helm template`", and maps `pre-install` and `pre-upgrade` to its own `PreSync` hook ([Argo CD, Helm](https://argo-cd.readthedocs.io/en/stable/user-guide/helm/#helm-hooks)); Flux's controller runs "Helm actions such as install, upgrade, test, uninstall, and rollback" ([Flux, HelmRelease](https://fluxcd.io/flux/components/helm/helmreleases/)). Either needs a controller's memory on a cluster we already fence at 12 GiB, and a session on kind starts from an empty cluster. The charts stay ready for either: everything is in values files and templates, and no step is done by hand after `helm upgrade`.

**Where the migration runs:**

- **A hook Job** (chosen): it runs once per release, before the new pods, and fails the release when it fails.
- **An init container in every pod:** the simplest ordering. EF Core 9 and later make it safe: `Migrate` and `MigrateAsync` "automatically acquire a database-wide lock before applying any migrations. This protects against database corruption that could result from multiple application instances running migrations concurrently" ([applying migrations, "Migration locking"](https://learn.microsoft.com/ef/core/managing-schemas/migrations/applying#migration-locking)). It still runs at every pod's start, with the service's own rights, and every new pod waits for it. The same page says: "don't make every application replica run migrations from its entrypoint" ("Containers and deployment jobs").
- **A plain Job, and an init container that waits for it:** no hook, so the Job is part of the release. It is more moving parts, and the waiting init container needs API access to watch the Job, which our pods do not have (`automountServiceAccountToken: false`).

## Consequences

- **Hooks are not part of the release.** "The resources that a hook creates are currently not tracked or managed as part of the release" ([chart hooks](https://helm.sh/docs/topics/charts_hooks/#hook-resources-are-not-managed-with-corresponding-releases)): `helm uninstall` leaves `catalog-migrate`, its ServiceAccount and its ConfigMap behind, and a rollback does not run a migration backwards.
- **A migration must work with the code already running.** The old pods keep serving while the Job runs and after it fails, so a schema change goes in three releases: expand (add the new column, the old code ignores it), migrate (the new code writes both, a backfill copies the rest), contract (drop the old column once no running version reads it).
- **The library is the one place to change a probe, the shutdown or the security context,** for every service at once. A service that needs a different number sets it in its values; a different shape changes the library and every chart's assertions.
- **A failed upgrade leaves the release `failed` and the old pods serving.** `helm upgrade --rollback-on-failure` (Helm 4's name for `--atomic`, [Helm 4 overview](https://helm.sh/docs/overview/)) rolls the release back instead.
- **A service whose Kafka does not answer is restarted until it does.** Measured on 2026-12-10 with Catalog's image and an unresolvable Kafka address: `/health/live` answered after 311 s, because the topic creator (`TopicCreator`, a hosted service) tries five times, each try waits about 60 s for Kafka's controller, and the host answers nothing until it has given up. The startup probe gives about 60 s ("If the startup probe fails, the kubelet kills the container", [container probes](https://kubernetes.io/docs/concepts/workloads/pods/pod-lifecycle/#container-probes)). Fixed in #240: the topic creator now works in the background and readiness reports the topics, so the pod starts and says not ready. The probe stays as Global Constraints set it; until Task 4 brings Strimzi, Catalog runs against a throwaway single-node Kafka (`deploy/helm/tests/throwaway-postgres.sh`).
