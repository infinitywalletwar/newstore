#!/usr/bin/env bash
# Starts the node containers that stop.sh stopped and waits until every node is Ready and every pod is running again
# (measured: under a minute, ADR 0028). Refuses to start beside the Compose stack, as up.sh does.
#
# Usage: deploy/kind/start.sh
set -euo pipefail

# shellcheck source=lib.sh
. "$(dirname "$0")/lib.sh"

refuse_beside_compose
nodes="$(kind get nodes --name "$cluster_name")"
if [ -z "$nodes" ]; then
    echo "no cluster $cluster_name; create it with deploy/kind/up.sh" >&2
    exit 1
fi
docker start "$registry_name" > /dev/null
# shellcheck disable=SC2086 # one argument per node
docker start $nodes > /dev/null
# Right after the start, the API server still reports every pod as it was before the stop: Running and ready. So a pod
# counts as back only when each of its containers has started again since the nodes did, and is ready. The time is
# the nodes' own (Docker's StartedAt), the clock the kubelet writes; until the API server answers, everything waits.
# shellcheck disable=SC2086 # one argument per node
since="$(docker inspect -f '{{.State.StartedAt}}' $nodes | sort | head -n 1 | cut -c1-19)Z"
for _ in $(seq 1 60); do
    if pods="$(k get pods -A -o json 2> /dev/null)"; then
        waiting="$(jq -r --arg since "$since" '.items[] | select(.status.phase != "Succeeded")
            | select(any(.status.containerStatuses[]?; (.ready | not) or ((.state.running.startedAt // "") < $since)))
            | "\(.metadata.namespace)/\(.metadata.name)"' <<<"$pods")"
    else
        waiting="the API server"
    fi
    if [ -z "$waiting" ]; then
        k wait --for=condition=Ready node --all --timeout=1m > /dev/null
        echo "the cluster $cluster_name is back: every node Ready, every pod running again"
        exit 0
    fi
    sleep 3
done
echo "after 3 minutes these pods are still not ready:" >&2
echo "$waiting" >&2
exit 1
