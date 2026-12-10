#!/usr/bin/env bash
# That telemetry of the system reached its stores, asked through Grafana (ADR 0003, ADR 0027): a trace, a log line and the request
# histogram of orders, three healthy data sources, and consumer lag for NewStore.Orders. Run it after the load test made Orders work.
#
# Usage: tests/smoke/telemetry.sh [grafana-url]
#        (default http://localhost:3000; needs curl and jq)
# SMOKE_RETRIES (default 45) is how often a store is asked, 2 s apart; the lag check asks two thirds as often, and a data source's
# health at most 10 times, 3 s apart.
set -Eeuo pipefail

grafana="${1:-http://localhost:3000}"
attempts="${SMOKE_RETRIES:-45}"
step="start"
trap 'echo "telemetry.sh: FAILED at: $step" >&2' ERR

# Asks until the query's answer satisfies the jq filter, or the attempts run out.
poll() {
  local filter="$1" count="$2"
  shift 2
  for attempt in $(seq 1 "$count"); do
    if curl --fail --silent --get "$@" | jq -e "$filter" > /dev/null; then
      return 0
    fi
    sleep 2
  done
  echo "no answer after $count attempts: $step" >&2
  return 1
}

step="Tempo has a trace of orders, through Grafana"
# The load test made Orders work, and a batch of spans reaches Tempo within seconds.
poll '.traces | length > 0' "$attempts" "$grafana/api/datasources/proxy/uid/tempo/api/search" \
  --data-urlencode 'q={ resource.service.name = "orders" }'

step="Loki has a line of orders, through Grafana"
poll '.data.result | length > 0' "$attempts" "$grafana/api/datasources/proxy/uid/loki/loki/api/v1/query_range" \
  --data-urlencode 'query={service_name="orders"}' --data-urlencode limit=1

step="Prometheus has the request histogram of orders, through Grafana"
# A .NET service exports metrics every 60 s by default, so the first sample can take that long.
poll '.data.result | length > 0' "$attempts" "$grafana/api/datasources/proxy/uid/prometheus/api/v1/query" \
  --data-urlencode 'query=http_server_request_duration_seconds_count{job="orders"}'

step="Grafana's three data sources are healthy"
retries="$(( attempts < 10 ? attempts : 10 ))"
for id in prometheus loki tempo; do
  curl --fail --silent --show-error --retry "$retries" --retry-delay 3 --retry-all-errors \
    "$grafana/api/datasources/uid/$id/health" | jq -e '.status == "OK"'
done

step="Prometheus has consumer lag for NewStore.Orders, through Grafana"
# The collector reads lag from Kafka every 15 s, for a group that has committed an offset: Orders has, after the winners paid.
poll '.data.result | length > 0' "$(( attempts * 2 / 3 ))" "$grafana/api/datasources/proxy/uid/prometheus/api/v1/query" \
  --data-urlencode 'query=kafka_consumer_group_lag{group="NewStore.Orders"}'

echo "telemetry.sh: all checks passed"
