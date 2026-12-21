#!/usr/bin/env bash
# TEMPORARY (Task 11's second measuring run of kind's lighter load, with the round-4 diagnosis; reverted before review).
# Changes no value of the system. run <label> job <buyers>: the burst's size for this run (k6.sh -e BUYERS=…).
#   run <label> job|host   one run of last-copy.js, as the Job k6 or from k6 in a container on the runner through the
#                          front door, after every autoscaler is at its minimum, with: Postgres's active sessions by
#                          wait every second and its oldest Lock waiter, pg_stat_wal and the WAL rows of pg_stat_io
#                          before and after, vmstat on the runner every 5 s, the k6 pod's resources, CPU use and CFS
#                          throttling, each server's request durations by status (orders, gateway, inventory), Orders'
#                          calls to Inventory, Kestrel, thread pool and Npgsql metrics, the gateway's and Orders' errors
#                          in their logs, the server's own count of what each edition sold, and the restarts of Tempo
#                          and the collector with their times.
set -uo pipefail
# shellcheck source=lib.sh
. "$(dirname "$0")/lib.sh"
work="$(mktemp -d)"
prom=http://localhost:3000/api/datasources/proxy/uid/prometheus/api/v1
promql() { curl -fsS --get "$prom/query" --data-urlencode "query=$1"; }
promrange() { curl -fsS --get "$prom/query_range" --data-urlencode "query=$1" --data-urlencode "start=$2" --data-urlencode "end=$3" --data-urlencode step=10; }
primary="$(k -n data get cluster postgres -o jsonpath='{.status.currentPrimary}')"
psql_in() { k -n data exec "$primary" -c postgres -- psql -At -F' ' -d "$1" -c "$2"; }
sample_sql="SELECT to_char(now(), 'HH24:MI:SS') || ' active[' ||
  coalesce((SELECT string_agg(k || '=' || c, ' ' ORDER BY c DESC) FROM (
    SELECT datname || ':' || coalesce(wait_event_type || '.' || wait_event, 'cpu') AS k, count(*) AS c
    FROM pg_stat_activity WHERE backend_type = 'client backend' AND state = 'active' AND datname IN ('orders', 'inventory')
    GROUP BY 1) x), '') || '] oldest-active=' ||
  coalesce((SELECT round(extract(epoch FROM max(now() - query_start)))::text FROM pg_stat_activity
    WHERE backend_type = 'client backend' AND state = 'active' AND datname IN ('orders', 'inventory')), '-') || 's oldest-lock=' ||
  coalesce((SELECT datname || ' ' || round(extract(epoch FROM now() - query_start)::numeric, 1) || 's ' ||
    left(regexp_replace(query, '\s+', ' ', 'g'), 60) FROM pg_stat_activity WHERE wait_event_type = 'Lock'
    ORDER BY query_start LIMIT 1), '-')"
wal_sql="SELECT 'wal ' || wal_records || ' records ' || wal_bytes || ' bytes ' || wal_buffers_full || ' buffers_full' FROM pg_stat_wal
  UNION ALL SELECT 'io ' || backend_type || ' ' || context || ' writes=' || coalesce(writes, 0) || ' fsyncs=' || coalesce(fsyncs, 0)
  || ' write_time=' || coalesce(write_time, 0) || ' fsync_time=' || coalesce(fsync_time, 0)
  FROM pg_stat_io WHERE object = 'wal' AND coalesce(writes, 0) + coalesce(fsyncs, 0) > 0"
restarts() {
    k get pods -n observability -o json | jq -r '.items[] | .metadata.name as $p | .status.containerStatuses[]?
        | select(.restartCount > 0) | "\($p)/\(.name): \(.restartCount) restarts, last \(.lastState.terminated.reason // "-") \(.lastState.terminated.startedAt // "-") to \(.lastState.terminated.finishedAt // "-")"'
}
histogram() { # <job> <label matcher> <window s>: requests by status and by bucket (cumulative, le in seconds)
    promql "sum by (http_response_status_code, le) (increase(http_server_request_duration_seconds_bucket{job=\"$1\", $2}[${3}s]))" \
        | jq -r '[.data.result[] | {s: (.metric.http_response_status_code // "-"), le: .metric.le, v: (.value[1] | tonumber | round)}]
            | group_by(.s)[] | "  status \(.[0].s): " + ([.[] | select(.le == "+Inf" or ((.le | tonumber) >= 0.5))] | sort_by(.le | if . == "+Inf" then 1e9 else tonumber end) | map("<=\(.le)s \(.v)") | join("  "))'
}

run() {
    local label="$1" mode="$2" start end code since
    echo "===== $label ($mode)"
    wait_for_autoscalers_at_minimum 480 || echo "MEASURE: not at the minimum"
    k -n newstore get hpa
    echo "--- Tempo's and the collector's restarts before:"; restarts
    echo "--- pg_stat_wal and pg_stat_io (wal) before:"; psql_in postgres "$wal_sql"
    k -n data exec "$primary" -c postgres -- env Q="$sample_sql" sh -c 'for i in $(seq 1 420); do psql -At -c "$Q"; sleep 1; done' > "$work/pg.txt" 2>&1 &
    local pg_pid=$!
    vmstat -t 5 > "$work/vmstat.txt" &
    local vm_pid=$!
    start="$(date -u +%s)"; since="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
    if [ "$mode" = job ]; then
        "$kind_dir/k6.sh" last-copy.js -e "BUYERS=$BURST" > "$work/k6.txt" 2>&1; code=$?
        k -n newstore get pods -l batch.kubernetes.io/job-name=k6 -o json \
            | jq -c '.items[0] | {node: .spec.nodeName, resources: .spec.containers[0].resources, qos: .status.qosClass}' > "$work/k6pod.txt"
    else
        k get secret newstore-ca -n cert-manager -o jsonpath='{.data.tls\.crt}' | base64 -d > "$work/ca.crt"
        chmod 755 "$work"; chmod 644 "$work/ca.crt"
        KEYCLOAK_ADMIN_USER="$(k -n newstore get secret k6-keycloak-admin -o jsonpath='{.data.username}' | base64 -d)" \
        KEYCLOAK_ADMIN_PASSWORD="$(k -n newstore get secret k6-keycloak-admin -o jsonpath='{.data.password}' | base64 -d)" \
        docker run --rm --network host -v "$repo_root/tests/load:/scripts:ro" -v "$work:/ca:ro" -e SSL_CERT_FILE=/ca/ca.crt \
            -e BASE_URL=https://localhost:8443 -e FAKEPAY_URL=http://localhost:8105 -e KEYCLOAK_URL=http://localhost:8180 \
            -e CREATOR_PASSWORD=orbital-kitchen -e KEYCLOAK_ADMIN_USER -e KEYCLOAK_ADMIN_PASSWORD -e P99_MS=3500 -e BURST_P99_MS=8000 \
            "$K6_IMAGE" run --no-color '--summary-trend-stats=med,p(95),p(99),max' /scripts/last-copy.js > "$work/k6.txt" 2>&1
        code=$?
        echo '{"where": "a container on the runner, network host, no CPU or memory limit (docker run defaults)"}' > "$work/k6pod.txt"
    fi
    end="$(date -u +%s)"
    kill "$vm_pid" "$pg_pid" 2> /dev/null; wait "$vm_pid" "$pg_pid" 2> /dev/null
    echo "$label: k6 exit $code, $((end - start)) s; k6 ran in: $(cat "$work/k6pod.txt")"
    grep -v "running (\|default \[\|VUs  \|VUs   \|iters,\|^ *$\|█ TOTAL\|↳  100%" "$work/k6.txt" | grep -A200 "THRESHOLDS" | head -n 110
    grep -E "level=(warning|error)" "$work/k6.txt" | head -n 5
    echo "--- the server's own count, from Postgres: this run's two 10-copy editions"
    psql_in inventory "SELECT e.id, e.copies_left, e.copies_assigned,
        (SELECT string_agg(number::text, ',' ORDER BY assigned_at) FROM copies c WHERE c.edition_id = e.id) AS numbers_in_order,
        (SELECT string_agg(status || '=' || n, ' ') FROM (SELECT status, count(*) n FROM reservations r WHERE r.edition_id = e.id GROUP BY 1) s) AS reservations
        FROM editions e WHERE e.copies_total = 10 AND e.created_at >= to_timestamp($start) ORDER BY e.created_at" > "$work/editions.txt"
    cat "$work/editions.txt"
    ids="$(awk '{ printf "%s'\''%s'\''", (NR > 1 ? "," : ""), $1 }' "$work/editions.txt")"
    [ -n "$ids" ] && psql_in orders "SELECT edition_id, status, count(*), string_agg(coalesce(copy_number::text, '-'), ',' ORDER BY copy_number)
        FROM orders WHERE edition_id IN ($ids) GROUP BY 1, 2 ORDER BY 1, 2"
    echo "--- Postgres every second, inventory and orders (active by wait; oldest active; oldest Lock waiter): every 2nd line"
    awk 'NR % 2 == 1' "$work/pg.txt" | head -n 160
    echo "--- the most active sessions in one sample, and the longest Lock wait:"
    awk '{ n = 0; for (i = 2; i <= NF; i++) if ($i ~ /=/ && $i !~ /^oldest/) { split($i, a, "="); n += a[2] } if (n > m) { m = n; l = $0 } } END { print m ": " l }' "$work/pg.txt"
    grep -o 'oldest-lock=[a-z]* [0-9.]*s' "$work/pg.txt" | sort -t' ' -k2 -n | tail -n 1
    echo "--- pg_stat_wal and pg_stat_io (wal) after:"; psql_in postgres "$wal_sql"
    echo "--- vmstat on the runner every 5 s (r b swpd free buff cache si so bi bo in cs us sy id wa st):"
    cat "$work/vmstat.txt"
    sleep 75   # one more export of every process
    local w=$(( $(date -u +%s) - start ))
    echo "--- requests by status and duration bucket (cumulative counts, le in s), this run's window (${w} s)"
    echo " orders POST /orders:";                   histogram orders 'http_route="/orders", http_request_method="POST"' "$w"
    echo " inventory POST reservations:";           histogram inventory 'http_route=~".*/reservations", http_request_method="POST"' "$w"
    echo " gateway, every route with orders in it:"; histogram gateway 'http_route=~".*orders.*", http_request_method="POST"' "$w"
    echo " Orders' calls to Inventory (client side, every attempt):"
    promql "sum by (http_response_status_code, error_type, le) (increase(http_client_request_duration_seconds_bucket{job=\"orders\", server_address=\"inventory\"}[${w}s]))" \
        | jq -r '[.data.result[] | {s: "\(.metric.http_response_status_code // "-") \(.metric.error_type // "-")", le: .metric.le, v: (.value[1] | tonumber | round)}]
            | group_by(.s)[] | "  \(.[0].s): " + ([.[] | select(.le == "+Inf" or ((.le | tonumber) >= 1))] | sort_by(.le | if . == "+Inf" then 1e9 else tonumber end) | map("<=\(.le)s \(.v)") | join("  "))'
    echo "--- Kestrel, thread pool, rate limiting and Npgsql (highest over the window, per process)"
    for name in $(promql 'count by (__name__) ({__name__=~"kestrel_.*|dotnet_thread_pool.*|.*thread_pool_(queue|threads).*|aspnetcore_rate_limiting.*|db_client_connection_(count|npgsql_pending_requests)", job=~"orders|gateway|inventory"})' | jq -r '.data.result[].metric.__name__' | sort); do
        promql "max by (job, instance, state) (max_over_time(${name}{job=~\"orders|gateway|inventory\"}[${w}s]))" \
            | jq -r --arg n "$name" '.data.result[] | "  \($n) \(.metric.job) \(.metric.instance[0:8]) \(.metric.state // "") \(.value[1])"'
    done
    echo "--- CPU (millicores) every 10 s: k6, orders, inventory, gateway, postgres, keycloak"
    promrange 'sum by (pod) (rate(container_cpu_usage_seconds_total{container!="", pod=~"(k6|orders|inventory|gateway|postgres|keycloak).*"}[30s])) * 1000' "$start" "$end" \
        | jq -r '.data.result[] | "\(.metric.pod) \([.values[][1] | tonumber | floor] | map(tostring) | join(" "))"' | sort
    echo "--- the k6 pod's CFS throttling over the window (no CPU limit means none):"
    promql "sum by (pod) (increase(container_cpu_cfs_throttled_periods_total{pod=~\"k6-.*\", container=\"k6\"}[${w}s]))" | jq -c '.data.result'
    promql "sum by (pod) (increase(container_cpu_cfs_periods_total{pod=~\"k6-.*\", container=\"k6\"}[${w}s]))" | jq -c '.data.result'
    promql "sum by (pod) (increase(container_cpu_cfs_throttled_seconds_total{pod=~\"k6-.*\", container=\"k6\"}[${w}s]))" | jq -c '.data.result'
    echo "--- the gateway's and Orders' logs since $since: error-like lines by kind, and samples"
    for p in $(k -n newstore get pods -l 'app.kubernetes.io/name in (gateway,orders),app.kubernetes.io/component=api' -o name); do
        k -n newstore logs "$p" --since-time="$since" > "$work/pod.log" 2> /dev/null
        echo "$p: fail=$(grep -c '^fail:' "$work/pod.log") warn=$(grep -c '^warn:' "$work/pod.log") resilience=$(grep -c 'Resilience event' "$work/pod.log") forwarder=$(grep -ci 'Yarp\|forwarder\|ForwarderError' "$work/pod.log") canceled=$(grep -ci 'cancel' "$work/pod.log") ratelimiter=$(grep -ci 'RateLimiter' "$work/pod.log")"
        grep -A1 '^fail:\|^warn:' "$work/pod.log" | cut -c1-260 | sort | uniq -c | sort -rn | head -n 6
    done
    echo "--- Tempo's and the collector's restarts after:"; restarts
}
case "${1:-}" in
run) BURST="${4:-500}" run "$2" "$3" ;;
tempo)
    start="$(date -u -d "$(k get node newstore-control-plane -o jsonpath='{.metadata.creationTimestamp}')" +%s)"
    curl -fsS --get "$prom/query_range" --data-urlencode 'query=max(container_memory_working_set_bytes{namespace="observability", container="tempo"}) / 1048576' \
        --data-urlencode "start=$start" --data-urlencode "end=$(date -u +%s)" --data-urlencode step=15 \
        | jq -r '.data.result[] | [.values[][1] | tonumber | floor] | "Tempo working set (MiB, every 15 s, limit 512): \(map(tostring) | join(" "))\nTempo peak: \(max) MiB"'
    restarts
    k -n observability logs tempo-0 --previous --tail=30 2> /dev/null | cut -c1-300 || true
    ;;
*) echo "usage: $0 run <label> job|host" >&2; exit 2 ;;
esac
