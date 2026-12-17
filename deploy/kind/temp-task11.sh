#!/usr/bin/env bash
# TEMPORARY (Task 11's diagnosis run; reverted before review). Changes no value of the system.
#   diagnose <label> job|host-two   one run of last-copy.js, as the Job k6 (job) or from k6 on the host through the
#                                   front door with orders and inventory held at 2 (host-two), with: pg_stat_activity
#                                   every second (state and wait event per database), Orders' and Inventory's
#                                   resilience events and pool errors from their logs, the request and client-call
#                                   counts and Npgsql's pool metrics from Prometheus, the CPU and memory of every pod
#                                   every 10 s, OOM kills, and after the run every orders/inventory pod that is not ready
#                                   with its events.
#   quota-refusal                   newstore's requests quota lowered below a third pod, the HTTP half again, and the
#                                   cluster dashboard's "wanted and ready" query for the HPA that was refused.
set -uo pipefail
# shellcheck source=lib.sh
. "$(dirname "$0")/lib.sh"
work="$(mktemp -d)"
prom=http://localhost:3000/api/datasources/proxy/uid/prometheus/api/v1
promql() { curl -fsS --get "$prom/query" --data-urlencode "query=$1"; }
promrange() { curl -fsS --get "$prom/query_range" --data-urlencode "query=$1" --data-urlencode "start=$2" --data-urlencode "end=$3" --data-urlencode step=10; }
primary="$(k -n data get cluster postgres -o jsonpath='{.status.currentPrimary}')"
sample_pg() { # every second into $1: per database, state and wait event counts; and the oldest active query's age
    while [ ! -f "$work/stop" ]; do
        k -n data exec "$primary" -c postgres -- psql -At -F' ' -c "
            SELECT to_char(now(), 'HH24:MI:SS'), datname, coalesce(state, '-'),
                   coalesce(wait_event_type, '-') || ':' || coalesce(wait_event, '-'), count(*),
                   round(extract(epoch FROM max(now() - query_start) FILTER (WHERE state = 'active'))::numeric, 1)
            FROM pg_stat_activity WHERE backend_type = 'client backend' AND datname IN ('orders', 'inventory', 'keycloak')
            GROUP BY 2, 3, 4 ORDER BY 2, 3, 4" >> "$1" 2> /dev/null
        sleep 1
    done
}
metric_snapshot() { # JSON map of counters we compare before and after
    {
        promql 'sum by (job, http_route, http_response_status_code) (http_server_request_duration_seconds_count{job=~"orders|inventory", http_request_method="POST"})' \
            | jq '[.data.result[] | {("server \(.metric.job) \(.metric.http_route) \(.metric.http_response_status_code)"): (.value[1] | tonumber)}]'
        promql 'sum by (job, server_address, http_response_status_code, error_type) (http_client_request_duration_seconds_count{job=~"orders|gateway"})' \
            | jq '[.data.result[] | {("client \(.metric.job) -> \(.metric.server_address) \(.metric.http_response_status_code // "-") \(.metric.error_type // "-")"): (.value[1] | tonumber)}]'
    } | jq -s 'add | add // {}'
}
log_counts() { # <since>: per pod of orders, inventory and gateway, resilience events and errors in the log
    for p in $(k -n newstore get pods -l 'app.kubernetes.io/name in (orders,inventory,gateway),app.kubernetes.io/component=api' -o name); do
        k -n newstore logs "$p" --since-time="$1" > "$work/pod.log" 2> /dev/null
        echo "$p: $(grep -o "EventName: '[A-Za-z]*'" "$work/pod.log" | sort | uniq -c | tr -s ' ' | tr '\n' ';') pool-exhausted=$(grep -ci 'pool has been exhausted' "$work/pod.log") timeout-lines=$(grep -ci 'timeout' "$work/pod.log") fail/error-lines=$(grep -c '^fail:\|"LogLevel":"Error"\|^crit:' "$work/pod.log")"
        grep -m 2 "Resilience event occurred" "$work/pod.log" | cut -c1-400
        grep -m 2 -i -A2 "^fail:" "$work/pod.log" | cut -c1-300
    done
}

diagnose() {
    local label="$1" mode="$2" start end code
    echo "===== diagnose $label ($mode)"
    k -n newstore get hpa
    k -n newstore get resourcequota memory
    if [ "$mode" = host-two ]; then
        for d in orders inventory; do k -n newstore patch hpa "$d" --type merge -p '{"spec":{"maxReplicas":2}}' > /dev/null; done
        trap 'for d in orders inventory; do k -n newstore patch hpa "$d" --type merge -p "{\"spec\":{\"maxReplicas\":3}}" > /dev/null; done' EXIT
        for _ in $(seq 1 60); do
            [ "$(k -n newstore get deploy orders -o jsonpath='{.status.replicas}')" = 2 ] \
                && [ "$(k -n newstore get deploy inventory -o jsonpath='{.status.replicas}')" = 2 ] && break
            sleep 5
        done
        k -n newstore get pods -l 'app.kubernetes.io/name in (orders,inventory),app.kubernetes.io/component=api'
    fi
    metric_snapshot > "$work/before.json"
    rm -f "$work/stop" "$work/pg.txt"
    sample_pg "$work/pg.txt" & local pg_pid=$!
    start="$(date -u +%s)"
    local since; since="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
    if [ "$mode" = job ]; then
        "$kind_dir/k6.sh" last-copy.js; code=$?
    else
        k get secret newstore-ca -n cert-manager -o jsonpath='{.data.tls\.crt}' | base64 -d > "$work/ca.crt"
        chmod 755 "$work"; chmod 644 "$work/ca.crt"
        KEYCLOAK_ADMIN_USER="$(k -n newstore get secret k6-keycloak-admin -o jsonpath='{.data.username}' | base64 -d)" \
        KEYCLOAK_ADMIN_PASSWORD="$(k -n newstore get secret k6-keycloak-admin -o jsonpath='{.data.password}' | base64 -d)" \
        docker run --rm --network host -v "$repo_root/tests/load:/scripts:ro" -v "$work:/ca:ro" -e SSL_CERT_FILE=/ca/ca.crt \
            -e BASE_URL=https://localhost:8443 -e FAKEPAY_URL=http://localhost:8105 -e KEYCLOAK_URL=http://localhost:8180 \
            -e CREATOR_PASSWORD=orbital-kitchen -e KEYCLOAK_ADMIN_USER -e KEYCLOAK_ADMIN_PASSWORD -e P99_MS=3500 -e BURST_P99_MS=8000 \
            "$K6_IMAGE" run --quiet --no-color '--summary-trend-stats=med,p(95),p(99),max' /scripts/last-copy.js > "$work/k6.txt" 2>&1
        code=$?
        grep -v "running (\|default \[\|VUs  \|^ *$" "$work/k6.txt" | tail -n 75
    fi
    echo "$label: k6 exit $code, $(( $(date -u +%s) - start )) s"
    sleep 75   # one more metrics export of every process
    touch "$work/stop"; wait "$pg_pid" 2> /dev/null
    end="$(date -u +%s)"
    echo "--- pg_stat_activity (client backends): highest count per database, state and wait event, and the oldest active query (s)"
    awk '{ key = $2 " " $3 " " $4; if ($5 > m[key]) m[key] = $5; if ($6 != "" && $6 + 0 > a[$2]) a[$2] = $6 + 0 }
         END { for (k in m) print k, m[k]; for (d in a) print d, "oldest-active-s", a[d] }' "$work/pg.txt" | sort
    echo "--- pg_stat_activity, inventory and orders, every 3rd second (time db state wait count oldest-active-s)"
    awk '$2 != "keycloak" { t[$1] = t[$1] " | " $2 " " $3 " " $4 " " $5 (($6 != "") ? " " $6 "s" : "") } END { for (x in t) print x t[x] }' "$work/pg.txt" | sort | awk 'NR % 3 == 1'
    echo "--- requests and client calls this run (after minus before)"
    metric_snapshot > "$work/after.json"
    jq -rn --slurpfile b "$work/before.json" --slurpfile a "$work/after.json" \
        '$a[0] | to_entries[] | (.value - ($b[0][.key] // 0)) as $d | select($d > 0) | "\(.key) \($d)"' | sort
    echo "--- Npgsql's pool metrics (highest over the run)"
    for name in $(promql 'count by (__name__) ({__name__=~"db_client_conn.*", job=~"orders|inventory"})' | jq -r '.data.result[].metric.__name__'); do
        promql "max by (job, instance, state) (max_over_time(${name}{job=~\"orders|inventory\"}[$(( end - start + 60 ))s]))" \
            | jq -r --arg n "$name" '.data.result[] | "\($n) \(.metric.job) \(.metric.instance[0:8]) \(.metric.state // "-") \(.value[1])"'
    done
    echo "--- resilience events and errors in the logs since $since"
    log_counts "$since"
    echo "--- CPU (millicores) every 10 s, orders/inventory/gateway/catalog/postgres/keycloak pods"
    promrange 'sum by (pod) (rate(container_cpu_usage_seconds_total{namespace=~"newstore|data|identity", container!="", pod=~"(orders|inventory|gateway|catalog|postgres|keycloak).*"}[30s])) * 1000' "$start" "$end" \
        | jq -r '.data.result[] | "\(.metric.pod) \([.values[][1] | tonumber | floor] | map(tostring) | join(" "))"' | sort
    echo "--- catalog memory (MiB, working set) every 10 s, limit 192"
    promrange 'sum by (pod) (container_memory_working_set_bytes{namespace="newstore", container="catalog"}) / 1048576' "$start" "$end" \
        | jq -r '.data.result[] | "\(.metric.pod) \([.values[][1] | tonumber | floor] | map(tostring) | join(" "))"' | sort
    echo "--- OOM kills, and the restarts of newstore"
    k get pods -A -o json | jq -r '.items[] | .metadata.namespace as $ns | .metadata.name as $p | .status.containerStatuses[]?
        | select(.restartCount > 0) | "\($ns)/\($p) \(.name): \(.restartCount) restarts, last \(.lastState.terminated.reason // "-") at \(.lastState.terminated.finishedAt // "-")"'
    echo "--- orders and inventory pods after the run, and the events of any not ready"
    k -n newstore get hpa orders inventory
    k -n newstore get pods -l 'app.kubernetes.io/name in (orders,inventory),app.kubernetes.io/component=api' -o wide
    for p in $(k -n newstore get pods -l 'app.kubernetes.io/name in (orders,inventory),app.kubernetes.io/component=api' -o json \
        | jq -r '.items[] | select(any(.status.conditions[]?; .type == "Ready" and .status == "True") | not) | .metadata.name'); do
        echo "-- $p (phase $(k -n newstore get pod "$p" -o jsonpath='{.status.phase}'))"
        k -n newstore get pod "$p" -o json | jq -c '.status.conditions'
        k -n newstore get events --field-selector "involvedObject.name=$p" --sort-by=.lastTimestamp \
            -o custom-columns='TIME:.lastTimestamp,REASON:.reason,MESSAGE:.message' | tail -n 8
    done
    k -n newstore get events --field-selector reason=FailedCreate --sort-by=.lastTimestamp \
        -o custom-columns='TIME:.lastTimestamp,OBJECT:.involvedObject.name,MESSAGE:.message' | tail -n 6
    k -n newstore get resourcequota memory
    for node in newstore-worker newstore-worker2; do
        echo "$node: $(k describe node "$node" | grep -A3 'Allocated resources' | grep memory)"
    done
    if [ "$mode" = host-two ]; then
        for d in orders inventory; do k -n newstore patch hpa "$d" --type merge -p '{"spec":{"maxReplicas":3}}' > /dev/null; done
        trap - EXIT
    fi
}

hpa_lines() {
    { k -n newstore get hpa -o json; k -n newstore get deploy -o json; } | jq -rs '
        (.[1].items | map({(.metadata.name): {ready: (.status.readyReplicas // 0), spec: .spec.replicas}}) | add // {}) as $d
        | .[0].items[] | .spec.scaleTargetRef.name as $t
        | "\(.metadata.name) \($t) cpu=\([.status.currentMetrics[]? | select(.type == "Resource") | .resource.current.averageUtilization] | first // "unknown")% wants=\(.status.desiredReplicas) spec=\($d[$t].spec) ready=\($d[$t].ready)"'
}

case "${1:-}" in
diagnose) diagnose "$2" "$3" ;;
quota-refusal)
    # Terminating pods still count until they are gone; wait so "used" is what stays.
    for _ in $(seq 1 30); do
        [ -z "$(k -n newstore get pods -o json | jq -r '.items[] | select(.metadata.deletionTimestamp != null) | .metadata.name')" ] && break
        sleep 2
    done
    used="$(k -n newstore get resourcequota memory -o json | jq -r '.status.used["requests.memory"]')"
    hard="$(k -n newstore get resourcequota memory -o json | jq -r '.spec.hard["requests.memory"]')"
    used_mib="$(jq -rn --arg q "$used" '$q | capture("^(?<n>[0-9.]+)(?<u>[A-Za-z]*)$")
        | (.n | tonumber) * ({"": (1 / 1048576), Ki: (1 / 1024), Mi: 1, Gi: 1024, k: (1000 / 1048576), M: (1000000 / 1048576), G: (1000000000 / 1048576)}[.u]) | ceil')"
    lowered="$((used_mib + 64))Mi"
    echo "newstore requests: used $used of $hard; lowered to $lowered, below any third pod (the smallest, catalog's, is 192)"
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
    [ -n "$target" ] || { echo "MEASURE: no HPA wanted 3 with fewer ready within 300 s"; exit 0; }
    echo "$target wants 3 and has fewer ready, $(since_load); waiting 75 s for the ReplicaSet's tries and kube-state-metrics"
    sleep 75
    hpa_lines
    k -n newstore get resourcequota memory
    echo "--- the ReplicaSet's events:"
    k -n newstore get events --field-selector reason=FailedCreate --sort-by=.lastTimestamp \
        -o custom-columns='TIME:.lastTimestamp,OBJECT:.involvedObject.name,MESSAGE:.message' | tail -n 4
    echo "--- the cluster dashboard's panel \"Wanted and ready copies per workload\", for $target (its two queries):"
    promql "sum by (namespace, deployment) (kube_deployment_spec_replicas{namespace=\"newstore\", deployment=\"$target\"})" | jq -c '.data.result'
    promql "sum by (namespace, deployment) (kube_deployment_status_replicas_ready{namespace=\"newstore\", deployment=\"$target\"})" | jq -c '.data.result'
    stop_load
    k -n newstore patch resourcequota memory --type merge -p "{\"spec\":{\"hard\":{\"requests.memory\":\"$hard\"}}}"
    trap - EXIT
    echo "quota restored to $hard"
    for _ in $(seq 1 60); do
        hpa_lines > "$work/h.txt"
        awk '{ for (i = 1; i <= NF; i++) if ($i ~ /^(wants|spec|ready)=/) { split($i, a, "="); if (a[2] != 2) bad = 1 } } END { exit bad }' "$work/h.txt" && { echo "every autoscaler back at 2"; exit 0; }
        sleep 10
    done
    cat "$work/h.txt"
    ;;
*) echo "usage: $0 diagnose <label> job|host-two | quota-refusal" >&2; exit 2 ;;
esac
