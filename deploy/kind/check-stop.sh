#!/usr/bin/env bash
# Proves a workload stops cleanly: one of its pods is deleted, and it must be gone within 15 s, with the host's shutdown
# line in its log. The grace period is 45 s, so a pod that is gone in 15 s was not killed when the period ended. Then
# the workload's replacement must become ready.
#
# Usage: deploy/kind/check-stop.sh <namespace> <deployment> [<pod>]   (CI's kind-smoke runs it for the courier and the
# worker; check-consumer-stop.sh names the pod, because it watches that pod's consumer group while it stops)
# A takeover in the middle of work (a trip, an encode) is proved by the two-hosts tests, not here (.claude/rules/dotnet.md, "Two copies").
set -euo pipefail

namespace="${1:?usage: check-stop.sh <namespace> <deployment> [<pod>]}"
deployment="${2:?usage: check-stop.sh <namespace> <deployment> [<pod>]}"
pod="${3:-}"
# shellcheck source=lib.sh
. "$(dirname "$0")/lib.sh"

work="$(mktemp -d)"
follower=""
poller=""
cleanup() {
    [[ -n "$follower" ]] && kill "$follower" 2> /dev/null || true
    [[ -n "$poller" ]] && kill "$poller" 2> /dev/null || true
    rm -rf "$work"
}
trap cleanup EXIT

selector="$(k -n "$namespace" get deploy "$deployment" -o json | jq -r '.spec.selector.matchLabels | to_entries | map("\(.key)=\(.value)") | join(",")')"
[[ -n "$pod" ]] || pod="$(k -n "$namespace" get pods -l "$selector" -o jsonpath='{.items[0].metadata.name}')"
old_uid="$(k -n "$namespace" get pod "$pod" -o jsonpath='{.metadata.uid}')"

# The log is read while the pod stops: once the pod is gone, so is its log.
k -n "$namespace" logs -f --timestamps "$pod" > "$work/log.txt" 2>&1 &
follower=$!
sleep 1

# What the pod's container is doing, once a second, so a slow stop shows where the time went.
{
    while true; do
        state="$(k -n "$namespace" get pod "$pod" -o json 2> /dev/null | jq -c '[.metadata.deletionTimestamp, (.status.containerStatuses[0].state | keys[0]), (.status.containerStatuses[0].state.terminated | .exitCode?)]' 2> /dev/null || echo gone)"
        echo "$(date -u +%T) $state" >> "$work/states.txt"
        sleep 1
    done
} &
poller=$!

start=$SECONDS
k -n "$namespace" delete pod "$pod" --wait=true > /dev/null
seconds=$((SECONDS - start))
echo "$deployment: $pod was gone after $seconds s"
wait "$follower" 2> /dev/null || true
follower=""
kill "$poller" 2> /dev/null || true
echo "--- the pod's state each second: [deletionTimestamp, container state, exit code]"
cat "$work/states.txt"
echo "--- the last lines of $pod's log, with the time of each:"
tail -n 12 "$work/log.txt"
echo "---"
if [[ "$seconds" -ge 15 ]]; then
    echo "FAIL $deployment: $pod took $seconds s to go; 15 s is the limit (the grace period is 45 s)" >&2
    exit 1
fi
if ! grep -q "Application is shutting down" "$work/log.txt"; then
    echo "FAIL $deployment: the log of $pod has no \"Application is shutting down\" line:" >&2
    tail -n 20 "$work/log.txt" >&2
    exit 1
fi
echo "$deployment: the host logged \"Application is shutting down\""

for _ in $(seq 90); do
    new="$(k -n "$namespace" get pods -l "$selector" -o json | jq -r --arg old "$old_uid" '
        [.items[] | select(.metadata.uid != $old and .metadata.deletionTimestamp == null
            and any(.status.conditions[]?; .type == "Ready" and .status == "True"))] | length')"
    [[ "$new" -ge 1 ]] && { echo "$deployment: the replacement is ready"; exit 0; }
    sleep 2
done
echo "FAIL $deployment: no replacement became ready in 180 s" >&2
exit 1
