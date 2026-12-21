#!/usr/bin/env bash
# TEMPORARY (Task 11: Tempo's ingestion limits measured; reverted before review). Changes no value of the system.
#   tempo   Tempo's and the collector's own counters of refused spans, Tempo's working set every minute since the
#           cluster was made, and their restarts.
set -uo pipefail
# shellcheck source=lib.sh
. "$(dirname "$0")/lib.sh"
prom=http://localhost:3000/api/datasources/proxy/uid/prometheus/api/v1
k -n observability port-forward svc/tempo 13200:3200 > /dev/null 2>&1 &
pf1=$!
collector="$(k -n observability get pods -l app.kubernetes.io/instance=collector -o jsonpath='{.items[0].metadata.name}')"
k -n observability port-forward "pod/$collector" 18888:8888 > /dev/null 2>&1 &
pf2=$!
trap 'kill $pf1 $pf2 2> /dev/null' EXIT
sleep 3
echo "--- Tempo's /metrics: discarded spans, refused pushes, live traces"
curl -fsS http://localhost:13200/metrics | grep -E '^tempo_(discarded_spans_total|distributor_spans_received_total|live_store_live_traces|distributor_push_duration_seconds_count|ingester_live_traces)|^tempo_.*(discard|refus|limit)' | head -n 30
echo "--- the collector's /metrics: spans sent and failed per exporter, queue"
curl -fsS http://localhost:18888/metrics | grep -E '^otelcol_exporter_(sent|send_failed|enqueue_failed)_spans|^otelcol_exporter_queue_(size|capacity)|^otelcol_processor_refused|^otelcol_receiver_refused_spans' | head -n 30
start="$(date -u -d "$(k get node newstore-control-plane -o jsonpath='{.metadata.creationTimestamp}')" +%s)"
echo "--- Tempo's working set (MiB) every minute since the cluster was made (limit 384):"
curl -fsS --get "$prom/query_range" --data-urlencode 'query=max(container_memory_working_set_bytes{namespace="observability", container="tempo"}) / 1048576' \
    --data-urlencode "start=$start" --data-urlencode "end=$(date -u +%s)" --data-urlencode step=60 \
    | jq -r '.data.result[] | [.values[][1] | tonumber | floor] | map(tostring) | join(" ")'
echo "--- restarts in observability:"
k get pods -n observability -o json | jq -r '.items[] | .metadata.name as $p | .status.containerStatuses[]? | "\($p)/\(.name): \(.restartCount) restarts, last \(.lastState.terminated.reason // "-") \(.lastState.terminated.finishedAt // "")"'
