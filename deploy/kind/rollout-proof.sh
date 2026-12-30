#!/usr/bin/env bash
# Proves that a rolling restart, and with --drain a node drain, drop no request (ADR 0034). While tests/load/rollout.js
# sends 50 searches a second through the front door for 120 s, it:
#   1. refuses to start unless every workload whose budget allows one copy down (maxUnavailable) has two ready copies
#      and the gateway's rate limiter is off (the load values); with --drain, also unless no budget that allows no
#      disruption has a pod on newstore-worker2 (a drain could never finish), and it checks the budgets again before it;
#   2. starts the load: k6 in a container on the host's network (lib.sh, start_load);
#   3. restarts gateway and catalog with kubectl rollout restart, and waits for both;
#   4. only with --drain: checks that newstore-worker has room for the largest budgeted pod on newstore-worker2 (its
#      allocatable minus its pods' requests), drains newstore-worker2, prints each eviction the budgets refused (the
#      drain waited for a replacement rather than take both copies), lists the pods left Pending, then uncordons it;
#   5. waits for every Deployment to be Available;
#   6. takes k6's result and prints its counts (lib.sh, judge_load): no failed request, no 5xx, no dropped arrival.
#      With --drain a dropped arrival is a warning that names #258, the count and the runner, not a failure (the
#      owner, 2026-12-30: on GitHub's runners the drain starves the runner's CPU, and k6 drops arrivals while no
#      request fails);
#   7. fails unless max(kafka_consumer_group_lag) in Prometheus is 0 within 2 minutes, and names the groups that lag;
#   8. fails if a container in any namespace restarted while the proof ran (a restart from before it is not counted),
#      after printing why: its last termination, its previous log and its events (lib.sh, explain_restarts).
#
# Usage: deploy/kind/rollout-proof.sh [--drain]   (the cluster up with --values load)
#   CI's kind-smoke runs it without --drain on every pull request, as its last check that replaces pods (only the check
#   that every Deployment is Available and nothing restarted comes after it); nightly.yml's kind-drain runs it
#   with --drain, when the workflow is started by hand (#333). The drain is not a gate: on two 5 GiB workers, whether
#   the kept worker has room for what the drain moves depends on where the scheduler put the pods (ADR 0034, "The
#   drain is not a gate").
# Exit codes: 0 every check passed; 1 a check failed (a lost request among them); 3 no room: placement, the drain was
# not tried; 4 the drain did not finish (its timeout with pods Pending, or an error of kubectl drain), so the proof says
# nothing about requests. Any other failure exits 1 (the ERR trap), so 3 and 4 mean only these.
set -eEuo pipefail
# A command that fails outside a check still says so: no failure ends the script without a FAIL: line.
trap 'echo "FAIL: line $LINENO: \"$BASH_COMMAND\" exited with $?" >&2; exit 1' ERR

# shellcheck source=lib.sh
. "$(dirname "$0")/lib.sh"

with_drain=false
case "${1:-}" in
    --drain) with_drain=true ;;
    "") ;;
    *) echo "usage: $0 [--drain]" >&2; exit 2 ;;
esac
# rollout.js's DROPPED_ARRIVALS (lib.sh): report with --drain, gate without. k6 counts the drops, and step 6 judges them.
load_dropped_arrivals="$(dropped_arrivals_for "$with_drain")"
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
# Not a lost request: the cluster could not hold the drain. Its own exit code, so a summary can tell the two apart.
fail_placement() { echo "FAIL: no room: placement: $*" >&2; exit 3; }

# A memory quantity as MiB (Ki, Mi, Gi, k, M, G or bytes), and a pod's memory request as the scheduler counts it: the
# sum of its containers' requests, or its largest init container's if that is more.
jq_memory='
    def mib: if . == null then 0
        elif test("Ki$") then (.[:-2] | tonumber) / 1024 elif test("Mi$") then .[:-2] | tonumber
        elif test("Gi$") then (.[:-2] | tonumber) * 1024 elif test("k$") then (.[:-1] | tonumber) * 1000 / 1048576
        elif test("M$") then (.[:-1] | tonumber) * 1000000 / 1048576 elif test("G$") then (.[:-1] | tonumber) * 1000000000 / 1048576
        else tonumber / 1048576 end;
    def request: [([.spec.containers[] | .resources.requests.memory | mib] | add // 0),
                  ([.spec.initContainers[]? | .resources.requests.memory | mib] | max // 0)] | max;
'
# The PodDisruptionBudgets, one line each: namespace/name, its kind (maxUnavailable or minAvailable), the pods it
# selects, how many are ready, how many run on $drained, and the disruptions it allows now.
budget_table() {
    k get pods -A -o json > "$work/pods.json"
    k get pdb -A -o json | jq -r --arg node "$drained" --slurpfile pods "$work/pods.json" '
        .items[] | . as $pdb | (.spec.selector.matchLabels // {}) as $selector
        | [$pods[0].items[] | select(.metadata.namespace == $pdb.metadata.namespace and .metadata.deletionTimestamp == null)
            | select(.metadata.labels as $labels | $selector | to_entries | all(.value == $labels[.key]))] as $selected
        | [$selected[] | select(any(.status.conditions[]?; .type == "Ready" and .status == "True"))] as $ready
        | "\($pdb.metadata.namespace)/\($pdb.metadata.name) \(if $pdb.spec | has("maxUnavailable") then "maxUnavailable" else "minAvailable" end) \($selected | length) \($ready | length) \([$selected[] | select(.spec.nodeName == $node)] | length) \($pdb.status.disruptionsAllowed // 0)"'
}
# Every workload whose budget lets one copy go (maxUnavailable) has two ready copies, so a drain takes one at a time
# while the other serves; and no budget that allows no disruption has a pod on $drained, where the drain would wait
# for ever. The soft spread (ScheduleAnyway) may put both copies on $drained: the budget still lets only one go, and
# the drain waits until its replacement is ready elsewhere (ADR 0034).
check_budgets() {
    local budget kind pods ready there allowed bad=0
    budget_table > "$work/budgets.txt"
    printf '%-50s %-15s %5s %5s %8s %8s\n' "budget" "kind" "pods" "ready" "on $drained" "allowed"
    while read -r budget kind pods ready there allowed; do
        printf '%-50s %-15s %5s %5s %8s %8s\n' "$budget" "$kind" "$pods" "$ready" "$there" "$allowed"
        if [[ "$kind" == maxUnavailable && "$ready" -lt 2 ]]; then
            echo "  $budget: $ready ready copies, so a drain could take the last one" >&2; bad=1
        fi
        if [[ "$with_drain" == true && "$allowed" == 0 && "$there" -gt 0 && "$kind" == minAvailable ]]; then
            echo "  $budget: allows no disruption and has a pod on $drained, so the drain would never finish" >&2; bad=1
        fi
    done < "$work/budgets.txt"
    [[ "$bad" == 0 ]] || fail "a budget is not ready for the drain (above)"
    echo "every budgeted workload has two ready copies$([[ "$with_drain" == true ]] && echo ", and no blocking budget has a pod on $drained")"
}
# $kept must have room for the largest budgeted pod that the drain moves from $drained: its allocatable memory minus
# the requests of the pods on it, against that pod's request. Otherwise the replacement waits Pending and the drain
# waits with it until its timeout.
check_room() {
    local free largest
    k get pods -A -o json > "$work/pods.json"
    free="$(k get node "$kept" -o json | jq -r --slurpfile pods "$work/pods.json" --arg node "$kept" "$jq_memory"'
        (.status.allocatable.memory | mib) - ([$pods[0].items[] | select(.spec.nodeName == $node
            and .status.phase != "Succeeded" and .status.phase != "Failed") | request] | add // 0) | floor')"
    largest="$(k get pdb -A -o json | jq -r --slurpfile pods "$work/pods.json" --arg node "$drained" "$jq_memory"'
        [.items[] | . as $pdb | (.spec.selector.matchLabels // {}) as $selector
         | $pods[0].items[] | select(.metadata.namespace == $pdb.metadata.namespace and .spec.nodeName == $node)
         | select(.metadata.labels as $labels | $selector | to_entries | all(.value == $labels[.key]))
         | {name: "\(.metadata.namespace)/\(.metadata.name)", mib: (request | ceil)}] | max_by(.mib) // {name: "none", mib: 0}
        | "\(.mib) \(.name)"')"
    echo "$kept has ${free} MiB of requests free; the largest budgeted pod on $drained is ${largest#* } at ${largest%% *} MiB"
    [[ "$free" -ge "${largest%% *}" ]] \
        || fail_placement "$kept has ${free} MiB free, less than ${largest%% *} MiB for ${largest#* }: its replacement could not start"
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

echo "== 1. Before the load: two ready copies of each budgeted workload, and the rate limiter off"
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

drain_ended=0
if [[ "$with_drain" == true ]]; then
    echo "== 4. A drain of $drained ($(since_load))"
    check_budgets
    check_room
    cordoned=true
    # kubectl drain evicts through the eviction API, so each budget holds: "Any drains that would cause the number of
    # healthy replicas to fall below the specified budget are blocked" (ADR 0034, which links the page). A refused
    # eviction is retried; each retry is the evidence that the drain waited rather than take a second copy.
    drain_status=0
    k drain "$drained" --ignore-daemonsets --delete-emptydir-data --timeout=300s > "$work/drain.txt" 2>&1 || drain_status=$?
    grep -v -e '^evicting pod' -e 'evicted$' "$work/drain.txt" || true
    refused="$({ grep -i "disruption budget" "$work/drain.txt" || true; } | sed -E 's/^.*(pods\/"?[^ ]+).*$/\1/' | sort | uniq -c)"
    echo "the evictions a budget refused (count, pod), each retried until the budget allowed it: ${refused:-none}"
    if [[ "$drain_status" != 0 ]]; then
        echo "the drain did not finish ($drain_status); the pods Pending now:"
        k get pods -A --field-selector=status.phase=Pending -o wide || true
        node_memory
        echo "FAIL: the drain of $drained did not finish (kubectl drain exited with $drain_status: its timeout, or an error above)" >&2
        exit 4
    fi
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
else
    echo "== 4. No drain (run with --drain for it)"
fi

echo "== 5. Every Deployment Available again ($(since_load))"
k wait --for=condition=Available deployment --all -A --timeout=300s > /dev/null
echo "every Deployment is Available ($(since_load))"

echo "== 6. k6's result"
k6_code=0
finish_load || k6_code=$?
# shellcheck disable=SC2119 # without a file, runner_cpu_model reads this host's lscpu
runner="$(runner_named "$(runner_cloud)" "$(runner_cpu_model)")"
judge_load "$k6_code" "$work/out/summary.json" "$load_dropped_arrivals" "$runner" \
    || fail "k6's result fails the proof (why above)"
# The load lasts 120 s; a drain that ended after it proved nothing about requests.
[[ "$with_drain" == false || "$drain_ended" -lt 120 ]] \
    || fail "the drain ended $drain_ended s after the load started, after the load's 120 s"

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
if [[ "$with_drain" == true ]]; then
    echo "PASS: a rolling restart and a drain of $drained under 50 requests a second; no request failed"
else
    echo "PASS: a rolling restart of gateway and catalog under 50 requests a second; no request failed"
fi
