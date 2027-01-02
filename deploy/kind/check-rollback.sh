#!/usr/bin/env bash
# Proves that a release whose new pod never becomes ready rolls itself back while the old pods keep serving (ADR 0034).
# While tests/load/rollout.js runs, catalog is upgraded with a readiness path that does not exist (/health/nope), with
# --wait and --rollback-on-failure:
#   - the new pod never becomes ready, and the two old pods stay ready the whole time (maxUnavailable 0);
#   - the upgrade fails when its wait runs out, and Helm puts the previous revision back by itself;
#   - k6 loses nothing.
# It starts only when every autoscaler of newstore is at its minimum, and waits up to 7 minutes for that (below).
# Then it prints the nodes' memory, so the log shows the room catalog's migration Job and its new pod start from.
# When the rollback does not finish, it prints the samples, catalog's pods and newstore's last events before its FAIL.
#
# Usage: deploy/kind/check-rollback.sh   (the cluster up with --values load; CI's kind-smoke runs it right after
#        check-policies.sh, which waits for the same minimum before its probes, so there this wait is over at once)
set -eEuo pipefail
# A command that fails outside a check still says so: no failure ends the script without a FAIL: line.
trap 'echo "FAIL: line $LINENO: \"$BASH_COMMAND\" exited with $?" >&2' ERR

# shellcheck source=lib.sh
. "$(dirname "$0")/lib.sh"

work="$(mktemp -d)"
poller=""
cleanup() {
    [[ -n "$poller" ]] && kill "$poller" 2> /dev/null || true
    stop_load
    rm -rf "$work"
}
trap cleanup EXIT
fail() { echo "FAIL: $*" >&2; exit 1; }

selector=app.kubernetes.io/name=catalog,app.kubernetes.io/component=api

# What a log needs when the rollback does not finish: the samples so far, catalog's pods with their nodes, and
# newstore's last events, where a Pending pod's FailedScheduling is. Diagnostics only: it asserts nothing.
show_the_stuck_rollback() {
    kill "$poller" 2> /dev/null || true
    poller=""
    echo "== catalog's pods during the upgrade (each pod: its readiness path = ready or not)"
    cat "$work/samples.txt" || true
    echo "== catalog's pods now"
    k -n newstore get pods -l "$selector" -o wide || true
    echo "== newstore's last 40 events"
    k -n newstore get events --sort-by=.lastTimestamp | tail -n 40 || true
}

# Catalog's migration Job (a pre-upgrade hook) and then its new pod each ask 256 MiB of requests on one worker and in
# newstore's quota, the room the autoscalers' extra copies take and keep for their 300 s window. After another proof's
# load the third copies of catalog and the gateway left the Job no room on a worker in three runs, and none in the
# quota in one, with orders at 3 too (ADR 0034, the note of 2027-01-02). So the proof starts from every autoscaler's
# minimum, as k6.sh and check-policies.sh do (ADR 0035).
wait_for_autoscalers_at_minimum 420 \
    || fail "catalog's migration Job and its new pod need the room that the autoscalers' extra copies still hold"
echo "== the nodes' memory before the load and the upgrade"
show_nodes_memory

before="$(h -n newstore history catalog -o json | jq 'last.revision')"
echo "catalog is at revision $before"

start_load "$work"
sleep 10

# Every 2 s: each catalog pod's readiness path and whether it is ready, e.g. "+31 s /health/ready=ready /health/nope=not-ready".
{
    while true; do
        k -n newstore get pods -l "$selector" -o json | jq -r --arg at "+$((SECONDS - load_started)) s" '
            [.items[] | select(.metadata.deletionTimestamp == null)
                | "\(.spec.containers[0].readinessProbe.httpGet.path)=\(if any(.status.conditions[]?; .type == "Ready" and .status == "True") then "ready" else "not-ready" end)"]
            | "\($at) \(join(" "))"' >> "$work/samples.txt" 2> /dev/null || true
        sleep 2
    done
} &
poller=$!

echo "== helm upgrade catalog with readiness on /health/nope ($(since_load))"
# --reuse-values keeps everything up.sh installed (the image tag, the load values) and changes one path. The wait gives
# the new pod 60 s; its readiness probe fails every 5 s (two failures make it not ready), so it never becomes ready.
# "--rollback-on-failure: if set, Helm will rollback the upgrade to previous success release upon failure. The --wait
# flag will be defaulted to "watcher" if --rollback-on-failure is set" (helm upgrade --help, Helm v4.3.2;
# https://helm.sh/docs/helm/helm_upgrade/). --timeout is "time to wait for any individual Kubernetes operation (like
# Jobs for hooks)", so catalog's migration hook has its own 60 s before the pods' wait starts.
upgrade=0
h upgrade catalog "$repo_root/deploy/helm/services/catalog" --namespace newstore --reuse-values \
    --set workloads.catalog.probes.readiness.path=/health/nope --wait --rollback-on-failure --timeout 60s \
    > "$work/upgrade.txt" 2>&1 || upgrade=$?
echo "helm upgrade exited with $upgrade ($(since_load)):"
cat "$work/upgrade.txt"
[[ "$upgrade" != 0 ]] || fail "the upgrade with a broken readiness path succeeded"
# In run 53350379484 the rollback never finished: the not-ready new pod stayed while the old ReplicaSet's third copy
# was Pending, and the script ended here with no sample printed (ADR 0034, the note of 2027-01-02).
if ! k -n newstore rollout status deploy/catalog --timeout=180s; then
    show_the_stuck_rollback
    fail "catalog's rollback did not finish within 180 s (the samples, the pods and the events are above)"
fi
kill "$poller" 2> /dev/null || true
poller=""

echo "== the release's history"
h -n newstore history catalog --max 4
h -n newstore history catalog -o json > "$work/history.json"
jq -e --argjson before "$before" '
    (.[-1].status == "deployed") and (.[-2].status == "failed") and (.[-2].revision > $before)' "$work/history.json" > /dev/null \
    || fail "the release did not go from a failed revision back to a deployed one"
path="$(k -n newstore get deploy catalog -o jsonpath='{.spec.template.spec.containers[0].readinessProbe.httpGet.path}')"
[[ "$path" == /health/ready ]] || fail "catalog's readiness path is $path after the rollback"
echo "the failed revision $(jq '.[-2].revision' "$work/history.json") was rolled back; revision $(jq '.[-1].revision' "$work/history.json") is deployed, readiness on $path"

echo "== catalog's pods during the upgrade (each pod: its readiness path = ready or not)"
cat "$work/samples.txt"
grep -q '/health/nope=' "$work/samples.txt" || fail "no sample saw the new pod"
! grep -q '/health/nope=ready' "$work/samples.txt" || fail "the new pod became ready"
awk '{ n = 0; for (i = 3; i <= NF; i++) if ($i == "/health/ready=ready") n++; if (n < 2) { print; bad = 1 } } END { exit bad }' \
    "$work/samples.txt" || fail "a sample above had fewer than two ready old pods"
echo "the new pod never became ready, and two old pods were ready in every sample"

echo "== the load"
finish_load || fail "k6 failed while the release failed and rolled back (see its summary above)"
echo "PASS: a release whose pod never became ready rolled itself back, and no request failed"
