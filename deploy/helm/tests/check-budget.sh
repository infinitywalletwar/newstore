#!/usr/bin/env bash
# Adds up the memory the cluster's pods ask for and fails when it breaks the memory rule (.claude/rules/cluster.md, "The memory rule").
#
# Usage: deploy/helm/tests/check-budget.sh [values file …] [--objects manifest.yaml …]   (needs helm, jq and ruby)
#        A values file is added to every render of a chart of ours, e.g. a copy with a planted request or a planted
#        postgres.roles; --objects adds the objects of a manifest as they are, e.g. a planted custom resource. Neither
#        needs a cluster.
#
# It reads rendered objects only: every install of a chart of ours (lib.sh, our_installs), and every add-on of
# deploy/kind/lib.sh at its pin with its values file. A pod's memory is the sum of its containers' (or its largest
# init container's, if that is more), with a LimitRange's defaults for a container that names none, times its copies;
# a DaemonSet's pod counts once per node. An operator's pods are read from its custom resource: CloudNativePG's
# Cluster, Strimzi's KafkaNodePool and Envoy Gateway's EnvoyProxy (Envoy plus the sidecars its Deployment patch bounds).
# It fails when:
#   1. requests at rest plus Kubernetes itself are above 12,288 MiB;
#   2. limits at rest plus Kubernetes itself are above 15,308 MiB (limits may overcommit, up to the ceiling; the limits
#      with every autoscaler at its maximum are printed, not checked);
#   3. a namespace with a quota holds more than the quota at rest plus its headroom: one surge pod (the largest pod
#      that can surge there: a Job, or a Deployment that rolls; a Recreate Deployment and an operator's pods are
#      replaced, not surged; the largest for requests and the largest for limits, which need not be one pod) and, in
#      newstore, the k6 Job;
#   4. requests with every autoscaler at its maximum, plus Kubernetes, are above 12,288 MiB. A quota that would refuse
#      that maximum is printed, not failed: refusing an over-eager autoscaler is what a quota is for;
#   5. a container has no memory request or limit and no LimitRange gives one, or a custom resource names none;
#   6. a Deployment names no replicas and no autoscaler (an HPA, or a KEDA ScaledObject) owns its copies: its copies
#      would be a guess;
#   7. the workers' free room at rest is too small. A pod starts only where one node has its request free, and with
#      F MiB free on the two workers together the better one is only sure to have F / 2: a pod of S MiB is sure to
#      start only when F is at least 2 × S. F is the workers' share (deploy/kind/lib.sh) less what the pods at rest ask
#      there: every pod but a DaemonSet's copy on the control plane node (no other pod of these charts tolerates its
#      taint), and kindnet's request on each worker. It fails when
#      a. F is less than twice the largest pod that starts at rest: the k6 Job, the largest surge pod or the largest
#         hook Job;
#      b. F, less one copy above the minimum of each workload the rollback proof's load scales (the gateway and
#         catalog), is less than twice catalog's hook Job or surge pod, whichever is larger;
#      c. a namespace's quota has more headroom (its requests quota less its pods at rest) than F: it would admit pods
#         that no worker can hold.
#      An approximation: the share is what the fence allows, not the allocatable a node reports (5,243,788 Ki, 0.9 MiB
#      more, in CI's logs), and a pod is assumed to run on a worker unless it is a DaemonSet's.
# An autoscaler is an HPA or a KEDA ScaledObject (KEDA makes the HPA from it, at run time, so the charts render only the
# ScaledObject). Its minimum is the workload's copies at rest, its maximum the most.
# A hook Job (a chart's helm.sh/hook) runs during an install or upgrade and is gone at rest; each is listed with its
# numbers, and counts as the surge pod of its namespace's quota.
#
# Then the connection rule (ruling P29 of the Phase 5 plan's pre-flight): Postgres's max_connections must hold every
# connection the pods can open at their most. A workload opens up to its pool size (Maximum Pool Size in its <name>-db
# connection string) plus 2 for readiness (ADR 0001) per pod, and its most pods are its autoscaler's maximum, or its
# replicas, plus one surge pod. A workload whose chart does not exist yet counts the pods of its Global Constraints row.
# Keycloak opens its own pool (KC_DB_POOL_MAX_SIZE) per pod, and 15 are kept for the migration Jobs, the operator and
# the superuser. It fails when the sum is above max_connections, and names the largest role and its arithmetic.
set -euo pipefail
shopt -s nullglob

# shellcheck source-path=SCRIPTDIR source=lib.sh
. "$(dirname "$0")/lib.sh"
# Read the installs first: a failure inside a process substitution would end the loop quietly, with the rest unchecked.
installs="$(our_installs)" || exit 1
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

# MiB. Kubernetes itself (the control plane node's static pods, and each node's kubelet, containerd, kindnet and
# kube-proxy) as docker stats measured it (ADR 0028). The ceilings and the k6 Job are Global Constraints of the
# Phase 5 plan.
kubernetes=1668
requests_ceiling=12288
# 14,541 until 2026-12-16, when the owner raised it by 256 for the Envoy Gateway controller's second copy (ADR 0032);
# 14,797 until 2026-12-17, when the owner raised it by 128 for catalog's 256 MiB after its OOM kills (ADR 0035);
# 14,925 until 2026-12-21, when the owner raised it by 128 for Tempo's 512 MiB after its OOM kills (ADR 0035);
# 15,053 until 2027-01-02, when the owner raised it by 255 for Community's one copy of 256 MiB (ADR 0039).
limits_ceiling=15308
k6_job_requests=512
k6_job_limits=1024
# A DaemonSet runs a pod on each of the three nodes.
nodes=3
# Rule 7. The workers are cluster.yaml's, each with deploy/kind/lib.sh's worker_share (the fence, ADR 0028). kindnet is
# kind's network DaemonSet, no chart of ours: it asks 50 MiB on each node (kind v0.33.0's manifest,
# pkg/build/nodeimage/const_cni.go). So the workers' requests at rest are the charts' plus 100: on 3c58adf that was
# 9,288 MiB, the sum kubectl describe node read on the two workers in CI with every autoscaler at its minimum
# (4,642 + 4,646, run 53350379484).
workers="$(grep -c '^  - role: worker$' "$kind_dir/cluster.yaml")"
kindnet_requests=50
# The rollback proof (deploy/kind/check-rollback.sh) upgrades catalog under a load that brings a third copy of the
# gateway and of catalog (ADR 0034, the note of 2027-01-02).
rollback_release=catalog
rollback_load_scales='["gateway", "catalog"]'

extra_values=()
extra_objects=()
while [[ $# -gt 0 ]]; do
  case "$1" in
    --objects) extra_objects+=("$2"); shift 2 ;;
    *) extra_values+=(-f "$1"); shift ;;
  esac
done

{
  while read -r chart release namespace values; do
    render_ours "$chart" "$release" "$namespace" "$values" ${extra_values[@]+"${extra_values[@]}"}
  done <<< "$installs"
  while read -r release namespace var; do
    render_addon "$release" "$namespace" "$var"
  done < <(addons; observability_addons)
  for file in ${extra_objects[@]+"${extra_objects[@]}"}; do
    yaml_to_json < "$file"
  done
} | jq -s 'add // []' > "$work/objects.json"

jq -r \
  --argjson kubernetes "$kubernetes" --argjson requests_ceiling "$requests_ceiling" \
  --argjson limits_ceiling "$limits_ceiling" --argjson k6_requests "$k6_job_requests" --argjson k6_limits "$k6_job_limits" --argjson nodes "$nodes" \
  --argjson workers "$workers" --argjson worker_share "$worker_share" --argjson kindnet "$kindnet_requests" \
  --arg rollback "$rollback_release" --argjson rollback_load "$rollback_load_scales" '
  # A memory quantity in MiB: 192Mi, 1Gi, 512M, or bytes.
  def mib: if . == null then null
    else tostring | capture("^(?<n>[0-9.]+)(?<u>[A-Za-z]*)$") | (.n | tonumber) * ({
      "": (1 / 1048576), k: (1000 / 1048576), M: (1000000 / 1048576), G: (1000000000 / 1048576),
      Ki: (1 / 1024), Mi: 1, Gi: 1024, Ti: 1048576 }[.u])
    end;
  def hook: (.metadata.annotations // {})["helm.sh/hook"] != null;

  . as $all
  # The LimitRange defaults of each namespace, for a container that names no memory.
  | ([$all[] | select(.kind == "LimitRange") | {(.metadata.namespace): (.spec.limits[] | select(.type == "Container"))}]
     | add // {}) as $defaults
  | ([$all[] | select(.kind == "ResourceQuota")
      | {(.metadata.namespace): {requests: (.spec.hard["requests.memory"] | mib), limits: (.spec.hard["limits.memory"] | mib)}}]
     | add // {}) as $quotas
  # The autoscalers: copies at rest are the minimum, and the most are the maximum. A ScaledObject targets a Deployment
  # unless it names another kind; without a count it takes the defaults of KEDA: minReplicaCount 0, maxReplicaCount 100.
  | ([$all[] | select(.kind == "HorizontalPodAutoscaler")
      | {("\(.metadata.namespace)/\(.spec.scaleTargetRef.kind)/\(.spec.scaleTargetRef.name)"):
          {min: (.spec.minReplicas // 1), max: .spec.maxReplicas}}]
     + [$all[] | select((.apiVersion | startswith("keda.sh/")) and .kind == "ScaledObject")
      | {("\(.metadata.namespace)/\(.spec.scaleTargetRef.kind // "Deployment")/\(.spec.scaleTargetRef.name)"):
          {min: (.spec.minReplicaCount // 0), max: (.spec.maxReplicaCount // 100)}}] | add // {}) as $scalers
  | ([$all[] | select(.kind == "Deployment" or .kind == "StatefulSet" or .kind == "DaemonSet" or .kind == "Job")
      | .metadata.namespace as $ns
      | $scalers["\($ns)/\(.kind)/\(.metadata.name)"] as $scaler
      | .spec.template.spec as $pod
      # null when a container has no value and no LimitRange default: the sum would be a guess.
      | def memory($which): ([$pod.containers[]
            | (.resources[$which].memory | mib) // ($defaults[$ns] | if $which == "requests" then .defaultRequest else .default end | .memory | mib)]
            | if any(. == null) then null else add end) as $sum
          | ([$pod.initContainers[]? | (.resources[$which].memory | mib) // 0] | max // 0) as $init
          | if $sum == null then null else [$sum, $init] | max end;
      {
        namespace: $ns, name: "\(.kind)/\(.metadata.name)", hook: hook, daemon: (.kind == "DaemonSet"),
        unowned: (.kind == "Deployment" and .spec.replicas == null and $scaler == null),
        # A rollout adds a pod before it removes one, except with Recreate; a Job is one more pod while it runs.
        surges: (.kind == "Job" or (.kind == "Deployment" and .spec.strategy.type != "Recreate")),
        rest: (if .kind == "Job" then 1 elif .kind == "DaemonSet" then $nodes else ($scaler.min // .spec.replicas // 1) end),
        most: (if .kind == "Job" then 1 elif .kind == "DaemonSet" then $nodes else ($scaler.max // .spec.replicas // 1) end),
        requests: memory("requests"), limits: memory("limits")
      }]
  # The pods an operator runs, read from its custom resource (ruling P4): copies × the resources it asks for.
  # The copies default to 1 where the schema says so (CloudNativePG: instances; Envoy Gateway: "Defaults to 1");
  # a Strimzi node pool must name its replicas. An EnvoyProxy is counted in its own namespace; neither that
  # namespace nor the one its pods run in has a quota.
  + [$all[]
      | (if (.apiVersion | startswith("postgresql.cnpg.io/")) and .kind == "Cluster" then
           {copies: (.spec.instances // 1), resources: .spec.resources}
         elif (.apiVersion | startswith("kafka.strimzi.io/")) and .kind == "KafkaNodePool" then
           {copies: .spec.replicas, resources: .spec.resources}
         elif (.apiVersion | startswith("monitoring.coreos.com/")) and .kind == "Prometheus" then
           # Prometheus, plus the config-reloader sidecar the Prometheus operator adds to its pod, with the numbers
           # the Deployment of the operator passes it (--config-reloader-memory-request and -limit; "0" is none).
           ([$all[] | select(.kind == "Deployment") | .spec.template.spec.containers[].args[]?
             | capture("^--config-reloader-memory-(?<which>request|limit)=(?<value>.*)$")
             | {(.which): (if .value == "0" then null else .value end)}] | add // {}) as $reloader
           | def part_sum($which; $reloader_value): [(.spec.resources[$which].memory | mib), ($reloader_value | mib)]
               | if any(. == null) then null else "\(add)Mi" end;
           {copies: (.spec.replicas // 1), resources: {
             requests: {memory: part_sum("requests"; $reloader.request)},
             limits: {memory: part_sum("limits"; $reloader.limit)}}}
         elif (.apiVersion | startswith("gateway.envoyproxy.io/")) and .kind == "EnvoyProxy" then
           # Envoy, plus each sidecar the Deployment patch gives resources (the shutdown-manager, ADR 0032).
           .spec.provider.kubernetes.envoyDeployment
           | [.container.resources, (.patch.value.spec.template.spec.containers[]?.resources)] as $parts
           | def part_sum($which): [$parts[] | .[$which].memory | mib]
               | if any(. == null) then null else "\(add)Mi" end;
           {copies: (.replicas // 1), resources: {requests: {memory: part_sum("requests")}, limits: {memory: part_sum("limits")}}}
         else empty end) as $custom
      | {
          namespace: .metadata.namespace, name: "\(.kind)/\(.metadata.name)", hook: false, daemon: false, surges: false, unowned: false,
          rest: $custom.copies, most: $custom.copies,
          requests: ($custom.resources.requests.memory | mib), limits: ($custom.resources.limits.memory | mib)
        }]) as $all_pods
  | ($all_pods | map(select(.requests == null or .limits == null))) as $unbounded
  | ($all_pods | map(.requests //= 0 | .limits //= 0)) as $pods
  | ($pods | map(select(.hook | not))) as $resident
  | def total(f): ([$resident[] | f] | add // 0);
  (total(.rest * .requests) + $kubernetes) as $requests
  | (total(.rest * .limits) + $kubernetes) as $limits
  | (total(.most * .requests) + $kubernetes) as $requests_most
  | (total(.most * .limits) + $kubernetes) as $limits_most
  | ($resident | map(.namespace) | unique) as $namespaces
  # Rule 7: the free room on the workers at rest. A DaemonSet has a copy on each worker; every other pod runs on one.
  | ([$resident[] | (if .daemon then $workers else .rest end) * .requests] | add // 0) as $charts_on_workers
  | ($workers * $worker_share - $charts_on_workers - $workers * $kindnet) as $free
  # a. The pods that start at rest, beside every pod at rest: the k6 Job, the largest surge pod, the largest hook Job.
  | ([{name: "the k6 Job", requests: $k6_requests}]
     + [$pods | map(select(.surges and (.hook | not))) | max_by(.requests) // empty
        | {name: "the surge pod of \(.namespace) \(.name)", requests}]
     + [$pods | map(select(.hook)) | max_by(.requests) // empty | {name: "the hook Job \(.namespace) \(.name)", requests}])
    as $starts
  | ($starts | max_by(.requests)) as $largest_start
  # b. During the rollback proof: one copy above the minimum of each workload its load scales, where the autoscaler
  # allows one, and then the largest pod the upgrade of catalog starts (its hook Job or its surge pod).
  | [$rollback_load[] as $w
      | first($resident[] | select(.namespace == "newstore" and .name == "Deployment/\($w)"))
        // {name: "Deployment/\($w)", missing: true}] as $load_workloads
  | ([$load_workloads[] | select(.missing | not) | ([[.most - .rest, 1] | min, 0] | max) * .requests] | add // 0)
    as $load_copies
  | ([$pods[] | select(.namespace == "newstore" and (.name == "Deployment/\($rollback)" or .name == "Job/\($rollback)-migrate"))]
     | max_by(.requests)) as $rollback_pod
  | ([$load_workloads[] | select(.missing) | .name] + (if $rollback_pod == null then ["Deployment/\($rollback)"] else [] end))
    as $rollback_missing
  | [
      ($unbounded[] | "FAIL \(.namespace) \(.name): a container or custom resource has no memory request or limit, and no LimitRange gives one"),
      ($pods[] | select(.unowned) | "FAIL \(.namespace) \(.name): names no replicas and no autoscaler owns its copies"),
      "requests at rest: \($requests) MiB of \($requests_ceiling) (Kubernetes itself \($kubernetes))",
      (if $requests > $requests_ceiling then "FAIL requests at rest are above \($requests_ceiling) MiB" else empty end),
      "limits at rest: \($limits) MiB of \($limits_ceiling)",
      (if $limits > $limits_ceiling then "FAIL limits at rest are above \($limits_ceiling) MiB" else empty end),
      "requests with every autoscaler at its maximum: \($requests_most) MiB of \($requests_ceiling)",
      (if $requests_most > $requests_ceiling then "FAIL requests at the autoscalers'"'"' maximum are above \($requests_ceiling) MiB" else empty end),
      # Information only: limits may overcommit, and the ceiling binds at rest (ruling P5 of the Phase 5 plan).
      "limits with every autoscaler at its maximum: \($limits_most) MiB (the ceiling \($limits_ceiling) binds at rest only)",
      ($pods[] | select(.hook) | "transient, a hook Job: \(.namespace) \(.name), \(.requests) / \(.limits) MiB"),
      "free on the \($workers) workers at rest: \($free) MiB (\($workers) × \($worker_share), less \($charts_on_workers) for the pods of the charts there and \($workers * $kindnet) for kindnet); a pod of S MiB is sure to start with 2 × S free",
      "  a. the largest pod that starts at rest asks \($largest_start.requests) MiB (\($starts | map("\(.name) \(.requests)") | join(", ")))",
      (if $free < 2 * $largest_start.requests then
         "FAIL the workers have \($free) MiB free at rest, less than twice the \($largest_start.requests) MiB of \($largest_start.name) (\(2 * $largest_start.requests)): no worker is sure to have room for it"
       else empty end),
      (if $rollback_missing != [] then
         "FAIL the rollback proof scales and upgrades pods of newstore that the rendered charts lack: \($rollback_missing | join(", "))"
       else
         "  b. beside one copy more of \($rollback_load | join(" and ")) (\($load_copies) MiB, the load of the rollback proof) \($free - $load_copies) MiB are free; the largest pod the upgrade of \($rollback) starts, \($rollback_pod.name), asks \($rollback_pod.requests)",
         (if $free - $load_copies < 2 * $rollback_pod.requests then
            "FAIL the workers have \($free - $load_copies) MiB free beside the third copies of the rollback proof, less than twice the \($rollback_pod.requests) MiB of \($rollback_pod.name) (\(2 * $rollback_pod.requests)): no worker is sure to have room for it"
          else empty end)
       end),
      ($namespaces[] as $ns
        | ($pods | map(select(.namespace == $ns))) as $here
        | ([$here[] | select(.hook | not) | .rest * .requests] | add // 0) as $r
        | ([$here[] | select(.hook | not) | .rest * .limits] | add // 0) as $l
        | ([$here[] | select(.hook | not) | .most * .requests] | add // 0) as $rm
        # The largest surge pod for requests and for limits: not the same pod when one has a low request and a high limit.
        | ($here | map(select(.surges))) as $surges
        | ($surges | max_by(.requests) // {name: "none", requests: 0, limits: 0}) as $surge_r
        | ($surges | max_by(.limits) // $surge_r | if .limits > $surge_r.limits then . else $surge_r end) as $surge_l
        | (if $ns == "newstore" then [$k6_requests, $k6_limits] else [0, 0] end) as $k6
        | ($r + $surge_r.requests + $k6[0]) as $r_need
        | ($l + $surge_l.limits + $k6[1]) as $l_need
        | "\($ns): at rest \($r) / \($l) MiB; with one surge pod (\(if $surge_r.name == $surge_l.name then $surge_r.name else "\($surge_r.name) for requests, \($surge_l.name) for limits" end))\(if $ns == "newstore" then " and the k6 Job" else "" end) \($r_need) / \($l_need)",
          (if $quotas[$ns] == null then "  \($ns) has no quota in the rendered charts"
           else
             ($quotas[$ns].requests - $r) as $headroom
             | "  quota \($quotas[$ns].requests) / \($quotas[$ns].limits) MiB; c. its headroom of requests \($headroom) MiB, the workers \($free) free at rest",
             (if $headroom > $free then
                "FAIL \($ns): the quota admits \($headroom) MiB of requests above its pods at rest (\($quotas[$ns].requests) less \($r)), more than the \($free) MiB free on the workers at rest"
              else empty end),
             (if $r_need > $quotas[$ns].requests then "FAIL \($ns): \($r_need) MiB of requests needed, quota \($quotas[$ns].requests)" else empty end),
             (if $l_need > $quotas[$ns].limits then "FAIL \($ns): \($l_need) MiB of limits needed, quota \($quotas[$ns].limits)" else empty end),
             (if $rm > $quotas[$ns].requests then "  note: at its autoscalers'"'"' maximum \($ns) asks \($rm) MiB; the quota refuses \($rm - $quotas[$ns].requests) of it" else empty end)
           end)
      )
    ] | .[]
' "$work/objects.json" | tee "$work/report.txt"

# The connection rule. The most pods of each workload as the Phase 5 plan's Global Constraints table plans them (its
# autoscaler's maximum plus a surge pod). A row counts only while the workload has no chart: a rendered Deployment or
# autoscaler wins.
planned_pods='{"catalog": 4, "inventory": 4, "orders": 4, "delivery": 4, "payments": 2, "media": 2, "media-worker": 2, "delivery-courier": 2}'
reserved_connections=15
jq -r --argjson planned "$planned_pods" --argjson reserved "$reserved_connections" '
  . as $all
  | (first($all[] | select((.apiVersion | startswith("postgresql.cnpg.io/")) and .kind == "Cluster"))
     | .spec.postgresql.parameters.max_connections | tonumber) as $max
  | ([$all[] | select(.kind == "HorizontalPodAutoscaler" and .metadata.namespace == "newstore")
      | {(.spec.scaleTargetRef.name): .spec.maxReplicas}]
     + [$all[] | select((.apiVersion | startswith("keda.sh/")) and .kind == "ScaledObject" and .metadata.namespace == "newstore")
      | {(.spec.scaleTargetRef.name): (.spec.maxReplicaCount // 100)}] | add // {}) as $scalers
  | ([$all[] | select(.kind == "Deployment" and .metadata.namespace == "newstore")
      | {(.metadata.name): .spec.replicas}] | add // {}) as $replicas
  # Every workload with a connection string: the platform chart writes one ExternalSecret <workload>-db per workload of
  # postgres.roles, and the string names the role and the pool size.
  | [$all[] | select(.kind == "ExternalSecret" and .metadata.namespace == "newstore")
      | (.spec.target.template.data["connection-string"] // empty) as $string
      | {workload: (.metadata.name | rtrimstr("-db")), role: ($string | capture("Username=(?<r>[^;]+)").r),
         pool: ($string | capture("Maximum Pool Size=(?<n>[0-9]+)").n | tonumber)}
      | .workload as $w
      | (if $scalers[$w] != null then {pods: ($scalers[$w] + 1), from: "autoscaler max \($scalers[$w]) + 1 surge"}
         elif $replicas[$w] != null then {pods: ($replicas[$w] + 1), from: "\($replicas[$w]) replicas + 1 surge"}
         elif $planned[$w] != null then {pods: $planned[$w], from: "no chart yet: the Global Constraints row"}
         else {pods: null, from: "no Deployment and no Global Constraints row"} end) as $count
      | . + $count | .connections = (if .pods == null then null else (.pool + 2) * .pods end)] as $workloads
  | [$all[] | select(.kind == "StatefulSet" and .metadata.name == "keycloak")
      | {pool: (.spec.template.spec.containers[0].env[] | select(.name == "KC_DB_POOL_MAX_SIZE") | .value | tonumber), pods: (.spec.replicas // 1)}
      | .connections = .pool * .pods] as $keycloak
  | ($workloads | group_by(.role) | map({role: .[0].role, workloads: ., connections: (map(.connections // 0) | add)})) as $roles
  | (($roles | map(.connections) | add // 0) + ($keycloak | map(.connections) | add // 0) + $reserved) as $total
  | ($roles | max_by(.connections)) as $largest
  | def arithmetic: "\(.workload) (\(.pool) + 2) × \(.pods) = \(.connections)";
  [
    "Postgres connections at the most pods, (pool + 2 for readiness) × pods:",
    ($roles[] | "  role \(.role): \(.connections) (\(.workloads | map(arithmetic + ", " + .from) | join("; ")))"),
    ($keycloak[] | "  Keycloak: its pool \(.pool) × \(.pods) pod = \(.connections)"),
    "  the migration Jobs, the operator and the superuser: \($reserved)",
    "  total \($total) of max_connections \($max)",
    ($workloads[] | select(.pods == null) | "FAIL connections: \(.workload) has a connection string but \(.from)"),
    (if $total > $max then
       "FAIL connections: \($total) at the most pods, above max_connections \($max); the largest is role \($largest.role) with \($largest.connections) (\($largest.workloads | map(arithmetic) | join("; ")))"
     else empty end)
  ] | .[]
' "$work/objects.json" | tee -a "$work/report.txt"

# The front door's controller (ADR 0032, note of 2026-12-16): two copies, a budget that lets a drain take one at a time,
# and a required spread, so a drain never takes the only copy that tells Envoy where the pods are. Its memory is in the
# sums above; these are the shapes that keep it serving.
jq -r '
  (first(.[] | select(.kind == "Deployment" and .metadata.name == "envoy-gateway")) // null) as $controller
  | (first(.[] | select(.kind == "PodDisruptionBudget" and .metadata.name == "envoy-gateway")) // {}) as $budget
  | ($controller.spec.template.spec.topologySpreadConstraints // []) as $spread
  | [
      (if $controller.spec.replicas == 2 then "the Envoy Gateway controller runs 2 copies"
       else "FAIL the Envoy Gateway controller runs \($controller.spec.replicas) copies, not 2" end),
      (if $budget.spec.maxUnavailable == 1 and ($budget.spec | has("minAvailable") | not)
       then "the Envoy Gateway controller has a budget of maxUnavailable 1"
       else "FAIL the Envoy Gateway controller has no budget of maxUnavailable 1" end),
      (if any($spread[]; .topologyKey == "kubernetes.io/hostname" and .maxSkew == 1 and .whenUnsatisfiable == "DoNotSchedule"
             and .nodeTaintsPolicy == "Honor" and .labelSelector.matchLabels["control-plane"] == "envoy-gateway")
       then "the Envoy Gateway controller has a required spread over the schedulable nodes"
       else "FAIL the Envoy Gateway controller has no required spread over the schedulable nodes" end)
    ] | .[]
' "$work/objects.json" | tee -a "$work/report.txt"

if grep -q '^FAIL' "$work/report.txt"; then
  exit 1
fi
echo "the memory and connection budgets hold"
