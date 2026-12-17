#!/usr/bin/env bash
# TEMPORARY (Task 11's measuring run; reverted before review). Three measurements kind-smoke does not keep:
#   last-copy-runs   runs 2 and 3 of last-copy.js as the Job (step 2: three runs), each with the POSTs per process,
#                    the pods' memory every 10 s, pg_stat_activity every 3 s and the OOM kills
#   quota-refusal    newstore's requests quota lowered below a third pod; the HTTP half again: the HPA wants 3, the
#                    ReplicaSet says exceeded quota, Prometheus shows wanted above ready; the quota restored (step 5)
#   connections      orders and inventory held at 3, a rollout of orders paused with its surge pod, and last-copy.js
#                    from k6 on the host; pg_stat_activity every 3 s and the pool timeouts in the logs (step 4)
set -uo pipefail
# shellcheck source=lib.sh
. "$(dirname "$0")/lib.sh"
work="$(mktemp -d)"
grafana=http://localhost:3000/api/datasources/proxy/uid/prometheus/api/v1/query
promql() { curl -fsS --get "$grafana" --data-urlencode "query=$1"; }
primary="$(k -n data get cluster postgres -o jsonpath='{.status.currentPrimary}')"
sample_pg() { # every 3 s into $1 until $work/stop-sampling exists
    while [ ! -f "$work/stop-sampling" ]; do
        echo "$(date -u +%H:%M:%S) $(k -n data exec "$primary" -c postgres -- psql -At -F= -c \
            "SELECT coalesce(datname, '-'), count(*) FROM pg_stat_activity GROUP BY 1 ORDER BY 1" 2> /dev/null | tr '\n' ' ')" >> "$1"
        sleep 3
    done
}
sample_top() { # every 10 s into $1 until $work/stop-sampling exists
    while [ ! -f "$work/stop-sampling" ]; do
        { date -u +%H:%M:%S; k -n newstore top pods --no-headers 2> /dev/null; } >> "$1"
        sleep 10
    done
}
start_sampling() { rm -f "$work/stop-sampling"; sample_pg "$work/pg.txt" & pg_pid=$!; sample_top "$work/top.txt" & top_pid=$!; }
stop_sampling() {
    touch "$work/stop-sampling"; wait "$pg_pid" "$top_pid" 2> /dev/null
    echo "--- pg_stat_activity, the busiest sample by total:"
    awk '{ total = 0; for (i = 2; i <= NF; i++) { split($i, a, "="); total += a[2] } if (total > best) { best = total; line = $0 } } END { print "total " best ": " line }' "$work/pg.txt"
    echo "--- pg_stat_activity, each database's highest count:"
    awk '{ for (i = 2; i <= NF; i++) { split($i, a, "="); if (a[2] > m[a[1]]) m[a[1]] = a[2] } } END { for (d in m) print d, m[d] }' "$work/pg.txt" | sort
    echo "--- the pods' highest memory (kubectl top, MiB):"
    awk 'NF == 3 { sub("Mi", "", $3); if ($3 + 0 > m[$1]) m[$1] = $3 + 0 } END { for (p in m) print p, m[p] }' "$work/top.txt" | sort
    rm -f "$work/pg.txt" "$work/top.txt"
}
posts_per_process() { # a JSON map "<job> <instance> <route>": count
    promql 'sum by (job, instance, http_route) (http_server_request_duration_seconds_count{job=~"orders|inventory", http_request_method="POST"})' \
        | jq '[.data.result[] | {("\(.metric.job) \(.metric.instance) \(.metric.http_route)"): (.value[1] | tonumber)}] | add // {}'
}
oom_kills() {
    k get pods -A -o json | jq -r '.items[] | .metadata.namespace as $ns | .metadata.name as $p | .status.containerStatuses[]?
        | select(.lastState.terminated.reason == "OOMKilled" or .state.terminated.reason == "OOMKilled") | "OOMKilled: \($ns)/\($p) \(.name)"'
}
hpa_lines() {
    { k -n newstore get hpa -o json; k -n newstore get deploy -o json; } | jq -rs '
        (.[1].items | map({(.metadata.name): {ready: (.status.readyReplicas // 0), spec: .spec.replicas}}) | add // {}) as $d
        | .[0].items[] | .spec.scaleTargetRef.name as $t
        | "\(.metadata.name) cpu=\([.status.currentMetrics[]? | select(.type == "Resource") | .resource.current.averageUtilization] | first // "unknown")% wants=\(.status.desiredReplicas) spec=\($d[$t].spec) ready=\($d[$t].ready)"'
}
wait_at_two() {
    for _ in $(seq 1 60); do
        hpa_lines > "$work/h.txt"
        awk '{ for (i = 1; i <= NF; i++) if ($i ~ /^(wants|spec|ready)=/) { split($i, a, "="); if (a[2] != 2) bad = 1 } } END { exit bad }' "$work/h.txt" && { echo "every autoscaler back at 2"; return 0; }
        sleep 10
    done
    cat "$work/h.txt"; echo "MEASURE: not back at 2 after 600 s"
}

case "${1:-}" in
last-copy-runs)
    for run in 2 3; do
        echo "===== last-copy.js, run $run of 3"
        posts_per_process > "$work/before.txt"
        start_sampling
        deploy_started=$SECONDS
        "$kind_dir/k6.sh" last-copy.js; code=$?
        echo "run $run: k6.sh exit $code, $((SECONDS - deploy_started)) s"
        sleep 75   # one more export of every process
        stop_sampling
        posts_per_process > "$work/after.txt"
        echo "--- POSTs this run, per process (after minus before):"
        jq -rn --slurpfile b "$work/before.txt" --slurpfile a "$work/after.txt" \
            '$a[0] | to_entries[] | (.value - ($b[0][.key] // 0)) as $d | select($d > 0) | "\(.key) \($d)"' | sort
        oom_kills
        hpa_lines
    done
    ;;
quota-refusal)
    used="$(k -n newstore get resourcequota memory -o json | jq -r '.status.used["requests.memory"]')"
    hard="$(k -n newstore get resourcequota memory -o json | jq -r '.spec.hard["requests.memory"]')"
    used_mib="$(jq -rn --arg q "$used" '$q | capture("^(?<n>[0-9.]+)(?<u>[A-Za-z]*)$")
        | (.n | tonumber) * ({"": (1 / 1048576), Ki: (1 / 1024), Mi: 1, Gi: 1024, k: (1000 / 1048576), M: (1000000 / 1048576), G: (1000000000 / 1048576)}[.u]) | ceil')"
    lowered="$((used_mib + 128))Mi"
    echo "newstore requests: used $used of $hard; lowered to $lowered, below any third pod (catalog's is 192, gateway's 256)"
    trap 'k -n newstore patch resourcequota memory --type merge -p "{\"spec\":{\"hard\":{\"requests.memory\":\"$hard\"}}}" > /dev/null; stop_load' EXIT
    k -n newstore patch resourcequota memory --type merge -p "{\"spec\":{\"hard\":{\"requests.memory\":\"$lowered\"}}}"
    start_load "$work" 200 330s
    target=""
    for _ in $(seq 1 60); do
        sleep 5
        hpa_lines > "$work/h.txt"
        target="$(awk '/wants=3/ { print $1; exit }' "$work/h.txt")"
        [ -n "$target" ] && break
    done
    cat "$work/h.txt"
    [ -n "$target" ] || { echo "MEASURE: no HPA wanted 3 within 300 s"; exit 0; }
    echo "$target wants 3, $(since_load); waiting 60 s for the ReplicaSet's tries and a kube-state-metrics scrape"
    sleep 60
    hpa_lines
    k -n newstore get resourcequota memory
    echo "--- the ReplicaSet's events:"
    k -n newstore get events --field-selector reason=FailedCreate --sort-by=.lastTimestamp \
        -o custom-columns='TIME:.lastTimestamp,OBJECT:.involvedObject.name,MESSAGE:.message' | tail -n 5
    echo "--- the HPA's events:"
    k -n newstore get events --field-selector "involvedObject.name=$target,involvedObject.kind=HorizontalPodAutoscaler" \
        -o custom-columns='TIME:.lastTimestamp,REASON:.reason,MESSAGE:.message'
    echo "--- the cluster dashboard's panel \"Wanted and ready copies per workload\", for $target:"
    promql "sum by (deployment) (kube_deployment_spec_replicas{namespace=\"newstore\", deployment=\"$target\"})" | jq -c '.data.result'
    promql "sum by (deployment) (kube_deployment_status_replicas_ready{namespace=\"newstore\", deployment=\"$target\"})" | jq -c '.data.result'
    stop_load
    k -n newstore patch resourcequota memory --type merge -p "{\"spec\":{\"hard\":{\"requests.memory\":\"$hard\"}}}"
    trap - EXIT
    echo "quota restored to $hard"
    wait_at_two
    ;;
connections)
    trap 'k -n newstore rollout resume deploy/orders > /dev/null 2>&1; for d in orders inventory; do k -n newstore patch hpa "$d" --type merge -p "{\"spec\":{\"minReplicas\":2}}" > /dev/null; done' EXIT
    for d in orders inventory; do k -n newstore patch hpa "$d" --type merge -p '{"spec":{"minReplicas":3}}'; done
    for _ in $(seq 1 60); do
        [ "$(k -n newstore get deploy orders -o jsonpath='{.status.readyReplicas}')" = 3 ] \
            && [ "$(k -n newstore get deploy inventory -o jsonpath='{.status.readyReplicas}')" = 3 ] && break
        sleep 3
    done
    k -n newstore rollout restart deploy/orders
    for _ in $(seq 1 100); do
        [ "$(k -n newstore get pods -l app.kubernetes.io/name=orders,app.kubernetes.io/component=api --no-headers | wc -l | tr -d ' ')" -ge 4 ] && break
        sleep 0.2
    done
    k -n newstore rollout pause deploy/orders
    sleep 30
    k -n newstore get pods -l 'app.kubernetes.io/name in (orders,inventory),app.kubernetes.io/component=api' -o wide
    since="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
    k get secret newstore-ca -n cert-manager -o jsonpath='{.data.tls\.crt}' | base64 -d > "$work/ca.crt"
    chmod 755 "$work"; chmod 644 "$work/ca.crt"
    admin_user="$(k -n newstore get secret k6-keycloak-admin -o jsonpath='{.data.username}' | base64 -d)"
    admin_password="$(k -n newstore get secret k6-keycloak-admin -o jsonpath='{.data.password}' | base64 -d)"
    start_sampling
    KEYCLOAK_ADMIN_USER="$admin_user" KEYCLOAK_ADMIN_PASSWORD="$admin_password" docker run --rm --network host \
        -v "$repo_root/tests/load:/scripts:ro" -v "$work:/ca:ro" -e SSL_CERT_FILE=/ca/ca.crt \
        -e BASE_URL=https://localhost:8443 -e FAKEPAY_URL=http://localhost:8105 -e KEYCLOAK_URL=http://localhost:8180 \
        -e CREATOR_PASSWORD=orbital-kitchen -e KEYCLOAK_ADMIN_USER -e KEYCLOAK_ADMIN_PASSWORD -e P99_MS=3500 -e BURST_P99_MS=8000 \
        "$K6_IMAGE" run --quiet --no-color '--summary-trend-stats=med,p(95),p(99),max' /scripts/last-copy.js > "$work/k6.txt" 2>&1
    echo "k6 on the host: exit $?"
    tail -n 60 "$work/k6.txt"
    stop_sampling
    k -n newstore get pods -l 'app.kubernetes.io/name in (orders,inventory),app.kubernetes.io/component=api' -o wide
    echo "--- pool timeouts in the logs since $since (Npgsql: \"The connection pool has been exhausted\"):"
    for p in $(k -n newstore get pods -o name); do
        k -n newstore logs "$p" --all-containers --since-time="$since" 2> /dev/null | grep -i -c "pool has been exhausted" | sed "s|^|$p |"
    done
    k -n newstore rollout resume deploy/orders
    k -n newstore rollout status deploy/orders --timeout=300s
    for d in orders inventory; do k -n newstore patch hpa "$d" --type merge -p '{"spec":{"minReplicas":2}}'; done
    trap - EXIT
    wait_at_two
    ;;
*) echo "usage: $0 last-copy-runs|quota-refusal|connections" >&2; exit 2 ;;
esac
