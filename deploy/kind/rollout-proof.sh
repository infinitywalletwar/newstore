#!/usr/bin/env bash
# Proves that a rolling restart and a node drain drop no request (ADR 0034). While tests/load/rollout.js sends 50 searches
# a second through the front door for 120 s, it:
#   1. refuses to start unless every workload with a disruption budget has a ready pod on newstore-worker (so draining
#      newstore-worker2 leaves a copy serving) and the gateway's rate limiter is off (the load values); it checks the
#      budgets again right before the drain, because the restart in 3 places gateway's and catalog's pods anew;
#   2. starts the load: k6 in a container on the host's network (lib.sh, start_load);
#   3. restarts gateway and catalog with kubectl rollout restart, and waits for both;
#   4. drains newstore-worker2 (after the second check of 1), lists the pods left Pending, then uncordons it;
#   5. waits for every Deployment to be Available;
#   6. takes k6's result: no failed request, no 5xx, no dropped iteration;
#   7. fails unless max(kafka_consumer_group_lag) in Prometheus is 0 within 2 minutes, and names the groups that lag;
#   8. fails if a container in any namespace restarted while the proof ran (a restart from before it is not counted),
#      after printing why: its last termination, its previous log and its events (lib.sh, explain_restarts).
#
# Usage: deploy/kind/rollout-proof.sh   (the cluster up with --values load; CI's kind-smoke runs it as its last check)
set -eEuo pipefail
# A command that fails outside a check still says so: no failure ends the script without a FAIL: line.
trap 'echo "FAIL: line $LINENO: \"$BASH_COMMAND\" exited with $?" >&2' ERR

# shellcheck source=lib.sh
. "$(dirname "$0")/lib.sh"

drained=newstore-worker2
kept=newstore-worker
work="$(mktemp -d)"
cordoned=false
cleanup() {
    # Whatever fails, the node takes pods again and k6 does not outlive the script.
    [[ "$cordoned" == true ]] && k uncordon "$drained" > /dev/null 2>&1 || true
    stop_load
    rm -rf "$work"
}
trap cleanup EXIT
fail() { echo "FAIL: $*" >&2; exit 1; }

# Every PodDisruptionBudget must have a ready pod on $kept; prints one line per budget: namespace/name, how many pods
# it selects, and how many of them are ready on $kept. The soft spread (ScheduleAnyway) may put both copies of a
# workload on one node, and a drain of that node would then take both, one after the other.
check_budgets() {
    local budget pods ready missing=0
    k get pods -A -o json > "$work/pods.json"
    k get pdb -A -o json | jq -r --arg node "$kept" --slurpfile pods "$work/pods.json" '
        .items[] | . as $pdb | (.spec.selector.matchLabels // {}) as $selector
        | [$pods[0].items[] | select(.metadata.namespace == $pdb.metadata.namespace and .metadata.deletionTimestamp == null)
            | select(.metadata.labels as $labels | $selector | to_entries | all(.value == $labels[.key]))] as $selected
        | [$selected[] | select(.spec.nodeName == $node and any(.status.conditions[]?; .type == "Ready" and .status == "True"))] as $ready
        | "\($pdb.metadata.namespace)/\($pdb.metadata.name) \($selected | length) \($ready | length)"' > "$work/budgets.txt"
    printf '%-50s %5s %s\n' "budget" "pods" "ready on $kept"
    while read -r budget pods ready; do
        printf '%-50s %5s %s\n' "$budget" "$pods" "$ready"
        [[ "$ready" -ge 1 ]] || missing=1
    done < "$work/budgets.txt"
    [[ "$missing" == 0 ]] || fail "a workload with a budget has no ready pod on $kept; see the table (kubectl get pods -A -o wide)"
    echo "every budget has a ready pod on $kept"
}

# Every container's restart count, one line each: namespace/pod/container count last-reason.
restart_counts() {
    k get pods -A -o json | jq -r '.items[] | .metadata.namespace as $ns | .metadata.name as $pod
        | .status.containerStatuses[]? | "\($ns)/\($pod)/\(.name) \(.restartCount) \(.lastState.terminated.reason // "unknown")"' \
        | sort
}

# Each worker's memory as the scheduler counts it: allocatable, and the requests of the pods on it (kubectl describe).
node_memory() {
    local node
    for node in "$kept" "$drained"; do
        echo "$node: $(k describe node "$node" | awk '/^Allocatable:/ { a = 1 } a && $1 == "memory:" { print "allocatable " $2; a = 0 }') $(k describe node "$node" | awk '/^Allocated resources:/ { r = 1 } r && $1 == "memory" { print "requested " $2 " " $3 ", limits " $4 " " $5; exit }')"
    done
}
# Waits for a rollout; when it does not finish, prints why its new pods are not running (a Pending pod's last
# scheduling event) and the workers' memory, then fails.
wait_rollout() { # <deployment>
    if ! k -n newstore rollout status "deploy/$1" --timeout=300s; then
        echo "--- $1's pods that are not ready, and their last scheduling event:"
        k -n newstore get pods -l "app.kubernetes.io/name=$1" -o wide
        k -n newstore get events --field-selector reason=FailedScheduling --sort-by=.lastTimestamp \
            -o custom-columns='TIME:.lastTimestamp,POD:.involvedObject.name,MESSAGE:.message' | grep -E "TIME|$1-" | tail -n 5
        node_memory
        fail "the rollout of $1 did not finish in 300 s"
    fi
}

echo "== 1. Before the load: a copy of each budgeted workload on $kept, and the rate limiter off"
check_budgets
limiter="$(k -n newstore get configmap gateway-config -o jsonpath='{.data.Gateway__RateLimiting__Enabled}')"
[[ "$limiter" == false ]] || fail "the gateway's rate limiter is on ('$limiter'): install with deploy/kind/up.sh --values load"
echo "the gateway's rate limiter is off"
restart_counts > "$work/restarts-before.txt"

echo "== 2. The load starts"
start_load "$work"
# A few seconds of a still cluster first, so a failure at the very start is the load's own, not the rollout's.
sleep 10

echo "== 3. A rolling restart of gateway and catalog ($(since_load))"
node_memory
k -n newstore rollout restart deploy/gateway deploy/catalog
wait_rollout gateway
wait_rollout catalog
echo "both rollouts finished ($(since_load))"

echo "== 4. A drain of $drained ($(since_load))"
check_budgets
cordoned=true
# kubectl drain evicts through the eviction API, so each budget holds: "Any drains that would cause the number of
# healthy replicas to fall below the specified budget are blocked" (ADR 0034, which links the page).
k drain "$drained" --ignore-daemonsets --delete-emptydir-data --timeout=300s
left="$(k get pods -A --field-selector "spec.nodeName=$drained" -o json \
    | jq -r '[.items[] | select(.metadata.ownerReferences[0].kind != "DaemonSet")] | length')"
[[ "$left" == 0 ]] || fail "$left pod(s) other than DaemonSets' are still on $drained after the drain"
drain_ended=$((SECONDS - load_started))
echo "the drain finished (+$drain_ended s); the pods Pending now, which wait for room on $kept or for the uncordon:"
k get pods -A --field-selector=status.phase=Pending \
    -o custom-columns='NAMESPACE:.metadata.namespace,POD:.metadata.name,OWNER:.metadata.ownerReferences[0].name' || true
echo "the budgets now:"
k get pdb -A
k uncordon "$drained"
cordoned=false
echo "the workers' memory after the uncordon:"
node_memory

echo "== 5. Every Deployment Available again ($(since_load))"
k wait --for=condition=Available deployment --all -A --timeout=300s > /dev/null
echo "every Deployment is Available ($(since_load))"

echo "== 6. k6's result"
k6_code=0
finish_load || k6_code=$?
[[ "$k6_code" == 0 ]] || fail "k6 exited with $k6_code: a threshold failed (see its summary above)"
# The load lasts 120 s; a drain that ended after it proved nothing about requests.
[[ "$drain_ended" -lt 120 ]] || fail "the drain ended $drain_ended s after the load started, after the load's 120 s"

echo "== 7. Every consumer group caught up: max(kafka_consumer_group_lag) is 0 within 2 minutes"
prometheus() { # <PromQL>: the query's JSON answer
    curl -fsS --get http://localhost:9090/api/v1/query --data-urlencode "query=$1"
}
lag=""
for _ in $(seq 24); do
    lag="$(prometheus 'max(kafka_consumer_group_lag)' | jq -r '.data.result[0].value[1] // "none"')" || lag="unreachable"
    [[ "$lag" == 0 ]] && break
    sleep 5
done
echo "max(kafka_consumer_group_lag): $lag"
if [[ "$lag" != 0 ]]; then
    echo "the groups, topics and partitions that lag:"
    prometheus 'kafka_consumer_group_lag > 0' \
        | jq -r '.data.result[] | "  \(.metric.group) \(.metric.topic) partition \(.metric.partition): \(.value[1])"' || true
    fail "the consumer lag is $lag after 2 minutes, not 0"
fi

echo "== 8. No container restarted while the proof ran, in any namespace"
# A count above the one at step 1, or a new pod that has restarted. A restart from before the proof (an add-on that
# restarted once while it installed) is another check's business, not this one's.
restart_counts > "$work/restarts-after.txt"
awk 'NR == FNR { before[$1] = $2; next } $2 > (($1 in before) ? before[$1] : 0)' \
    "$work/restarts-before.txt" "$work/restarts-after.txt" | tee "$work/restarts.txt"
if [[ -s "$work/restarts.txt" ]]; then
    explain_restarts "$work/restarts.txt"
    fail "a container restarted during the proof (above: container, restarts, last reason, then why)"
fi
echo "no container restarted"
echo "PASS: a rolling restart and a drain of $drained under 50 requests a second; no request failed"
