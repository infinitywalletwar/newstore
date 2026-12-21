#!/usr/bin/env bash
# TEMPORARY (Task 11: kind's lighter load measured; reverted before review). Changes no value of the system.
#   tempo   Tempo's working set (MiB) every minute since the cluster was made, its peak, and the restarts in observability.
set -uo pipefail
# shellcheck source=lib.sh
. "$(dirname "$0")/lib.sh"
prom=http://localhost:3000/api/datasources/proxy/uid/prometheus/api/v1
start="$(date -u -d "$(k get node newstore-control-plane -o jsonpath='{.metadata.creationTimestamp}')" +%s)"
curl -fsS --get "$prom/query_range" --data-urlencode 'query=max(container_memory_working_set_bytes{namespace="observability", container="tempo"}) / 1048576' \
    --data-urlencode "start=$start" --data-urlencode "end=$(date -u +%s)" --data-urlencode step=60 \
    | jq -r '.data.result[] | [.values[][1] | tonumber | floor] | "Tempo working set (MiB, every minute, limit 512): \(map(tostring) | join(" "))\nTempo peak: \(max) MiB"'
k get pods -n observability -o json | jq -r '.items[] | .metadata.name as $p | .status.containerStatuses[]? | select(.restartCount > 0) | "\($p)/\(.name): \(.restartCount) restarts, last \(.lastState.terminated.reason // "-") \(.lastState.terminated.finishedAt // "")"'
