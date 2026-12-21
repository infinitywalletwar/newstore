#!/usr/bin/env bash
# TEMPORARY (Task 11's last measuring run; reverted before review). Changes no value of the system.
#   job-run <n>      deploy/kind/k6.sh last-copy.js (which waits for the autoscalers' minimum), with Delivery's lag a
#                    copy (KEDA's HPA) every 10 s, then the quota's refusals and the OOM kills
#   quota-refusal    with every autoscaler at its minimum: newstore's requests quota lowered below a third pod, 200
#                    searches a second, the HPA that wants 3 with fewer ready, its ReplicaSet's events and the cluster
#                    dashboard's two queries; the quota restored
#   catalog-memory   catalog's working set (MiB) every minute since the cluster was made, its restarts and OOM kills
set -uo pipefail
# shellcheck source=lib.sh
. "$(dirname "$0")/lib.sh"
work="$(mktemp -d)"
prom=http://localhost:3000/api/datasources/proxy/uid/prometheus/api/v1
promql() { curl -fsS --get "$prom/query" --data-urlencode "query=$1"; }
lag_copy() {
    k -n newstore get hpa keda-hpa-delivery -o json | jq -r '[.status.currentMetrics[]? | select(.type == "External") | .external.current.averageValue] | first // "-"'
}
hpa_lines() {
    { k -n newstore get hpa -o json; k -n newstore get deploy -o json; } | jq -rs '
        (.[1].items | map({(.metadata.name): {ready: (.status.readyReplicas // 0), spec: .spec.replicas}}) | add // {}) as $d
        | .[0].items[] | .spec.scaleTargetRef.name as $t
        | "\(.metadata.name) \($t) cpu=\([.status.currentMetrics[]? | select(.type == "Resource") | .resource.current.averageUtilization] | first // "unknown")% wants=\(.status.desiredReplicas) spec=\($d[$t].spec) ready=\($d[$t].ready)"'
}
case "${1:-}" in
job-run)
    echo "===== last-copy.js as the Job, run $2 of 3"
    rm -f "$work/stop"
    ( while [ ! -f "$work/stop" ]; do echo "$(date -u +%H:%M:%S) $(lag_copy)"; sleep 10; done ) > "$work/lag.txt" &
    sampler=$!
    since="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
    "$kind_dir/k6.sh" last-copy.js; code=$?
    touch "$work/stop"; wait "$sampler"
    echo "run $2: k6.sh exit $code"
    echo "--- Delivery's lag a copy (KEDA's HPA) every 10 s during the run; the target is 25:"
    tr '\n' ' ' < "$work/lag.txt"; echo
    echo "--- the quota's refusals since $since:"
    k -n newstore get events --field-selector reason=FailedCreate -o json \
        | jq -r --arg since "$since" '.items[] | select(.lastTimestamp >= $since) | "\(.lastTimestamp) \(.involvedObject.name): \(.message)"' | tail -n 5
    hpa_lines
    k get pods -A -o json | jq -r '.items[] | .metadata.namespace as $ns | .metadata.name as $p | .status.containerStatuses[]?
        | select(.lastState.terminated.reason == "OOMKilled") | "OOMKilled: \($ns)/\($p) \(.name) at \(.lastState.terminated.finishedAt)"'
    exit "$code"
    ;;
quota-refusal)
    wait_for_autoscalers_at_minimum 480 || exit 1
    for _ in $(seq 1 30); do
        [ -z "$(k -n newstore get pods -o json | jq -r '.items[] | select(.metadata.deletionTimestamp != null) | .metadata.name')" ] && break
        sleep 2
    done
    used="$(k -n newstore get resourcequota memory -o json | jq -r '.status.used["requests.memory"]')"
    hard="$(k -n newstore get resourcequota memory -o json | jq -r '.spec.hard["requests.memory"]')"
    used_mib="$(jq -rn --arg q "$used" '$q | capture("^(?<n>[0-9.]+)(?<u>[A-Za-z]*)$")
        | (.n | tonumber) * ({"": (1 / 1048576), Ki: (1 / 1024), Mi: 1, Gi: 1024}[.u]) | ceil')"
    lowered="$((used_mib + 64))Mi"
    echo "newstore requests: used $used of $hard, every autoscaler at its minimum; lowered to $lowered, below any third pod"
    trap 'k -n newstore patch resourcequota memory --type merge -p "{\"spec\":{\"hard\":{\"requests.memory\":\"$hard\"}}}" > /dev/null; stop_load' EXIT
    k -n newstore patch resourcequota memory --type merge -p "{\"spec\":{\"hard\":{\"requests.memory\":\"$lowered\"}}}"
    start_load "$work" 200 330s
    target=""
    for _ in $(seq 1 60); do
        sleep 5
        hpa_lines > "$work/h.txt"
        target="$(awk '/wants=3/ && !/ready=3/ { print $2; exit }' "$work/h.txt")"
        [ -n "$target" ] && break
    done
    cat "$work/h.txt"
    [ -n "$target" ] || { echo "MEASURE: no HPA wanted 3 with fewer ready within 300 s"; exit 1; }
    echo "$target wants 3 with fewer ready, $(since_load); 75 s for the ReplicaSet's tries and kube-state-metrics' scrapes"
    sleep 75
    hpa_lines
    k -n newstore get resourcequota memory
    echo "--- the ReplicaSet's events:"
    k -n newstore get events --field-selector reason=FailedCreate --sort-by=.lastTimestamp \
        -o custom-columns='TIME:.lastTimestamp,OBJECT:.involvedObject.name,MESSAGE:.message' | tail -n 3
    echo "--- the cluster dashboard's panel \"Wanted and ready copies per workload\", its two queries for $target:"
    promql "sum by (namespace, deployment) (kube_deployment_spec_replicas{namespace=\"newstore\", deployment=\"$target\"})" | jq -c '.data.result'
    promql "sum by (namespace, deployment) (kube_deployment_status_replicas_ready{namespace=\"newstore\", deployment=\"$target\"})" | jq -c '.data.result'
    stop_load
    k -n newstore patch resourcequota memory --type merge -p "{\"spec\":{\"hard\":{\"requests.memory\":\"$hard\"}}}"
    trap - EXIT
    echo "quota restored to $hard"
    wait_for_autoscalers_at_minimum 480
    ;;
catalog-memory)
    end="$(date -u +%s)"
    start="$(date -u -d "$(k get node newstore-control-plane -o jsonpath='{.metadata.creationTimestamp}')" +%s)"
    set -- "$1" "$start"
    echo "--- catalog's working set (MiB) every minute since the cluster was made, $(date -u -d "@$2" +%H:%M:%S), limit 256:"
    curl -fsS --get "$prom/query_range" --data-urlencode 'query=sum by (pod) (container_memory_working_set_bytes{namespace="newstore", container="catalog"}) / 1048576' \
        --data-urlencode "start=$2" --data-urlencode "end=$end" --data-urlencode step=60 \
        | jq -r '.data.result[] | "\(.metric.pod) \([.values[][1] | tonumber | floor] | map(tostring) | join(" "))"' | sort
    k -n newstore get pods -l app.kubernetes.io/name=catalog -o json | jq -r '.items[] | "\(.metadata.name) started \(.status.startTime) restarts \(.status.containerStatuses[0].restartCount) last \(.status.containerStatuses[0].lastState.terminated.reason // "-")"'
    ;;
*) echo "usage: $0 job-run <n> | quota-refusal | catalog-memory" >&2; exit 2 ;;
esac
