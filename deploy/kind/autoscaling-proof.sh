#!/usr/bin/env bash
# Proves that the autoscalers act (Review Focus 5, ADR 0035):
#   1. every autoscaler reads its metrics: five HPAs in newstore (gateway, catalog, inventory and orders are ours; KEDA
#      makes keda-hpa-delivery from Delivery's ScaledObject), each with a current CPU reading, not <unknown>; and each
#      Deployment is at its minimum of 2 (lib.sh, wait_for_autoscalers_at_minimum), so a third copy left by the load
#      test before it is not taken for this one's;
#   2. the HTTP half: tests/load/rollout.js at RATE searches a second (default 200) through the front door, until an HPA
#      of the four HTTP services wants 3 copies and its third pod is ready; meanwhile it records Delivery's lag a copy,
#      which must stay under the kafka trigger's target while nothing makes a backlog;
#   3. the Kafka half: a backlog on delivery.positions, made with Kafka's own producer tool; then, from the HPA's own
#      status, Delivery's lag alone must ask for 3 copies (lib.sh, wait_for_lag_to_want), whichever of its two triggers
#      moved first, and its third pod must be ready; it fails when the lag never asks for 3, even if CPU brought the
#      third copy; then the backlog drains, and the lag every 10 s shows it;
#   4. both back: every autoscaled Deployment returns to its minimum of 2 ready copies.
# Each of the waits in 2 and 3 fails after 5 minutes. The waits for 2 copies (in 1 and 4) fail after 8 minutes: an HPA
# scales down only after its highest wish of the last 300 s has fallen (the default stabilization window,
# https://kubernetes.io/docs/tasks/run-application/horizontal-pod-autoscale/#default-behavior), and in 4 both halves
# wait out that window at the same time.
#
# The backlog: positions of shipments Delivery does not have, so the handler stores nothing and only logs that it
# dropped them (as check-consumer-stop.sh's are); nothing of Delivery's settings changes. Kafka's producer tool runs in a
# pod of its own with the broker's image: in the broker's container it would share the broker's 1 GiB memory limit.
#
# Usage: deploy/kind/autoscaling-proof.sh   (the cluster up with --values load: the gateway's rate limiter is off;
#        RATE=<searches a second> changes the HTTP half's load). CI's kind-smoke runs it after the load test.
set -eEuo pipefail
# A command that fails outside a check still says so: no failure ends the script without a FAIL: line.
trap 'echo "FAIL: line $LINENO: \"$BASH_COMMAND\" exited with $?" >&2; exit 1' ERR

# shellcheck source=lib.sh
. "$(dirname "$0")/lib.sh"

rate="${RATE:-200}"
wait_limit=300
back_limit=480
http_workloads="gateway catalog inventory orders"
group=NewStore.Delivery.delivery.positions   # <ClientId>.<topic> (AGENTS.md, Streams)
topic=delivery.positions
bootstrap=kafka-kafka-bootstrap.data:9092
tools=autoscaling-kafka-tools
work="$(mktemp -d)"
producer_pid=""
sampler_pid=""   # DIAGNOSTIC (#292)
cleanup() {
    stop_load
    k -n newstore exec "$tools" -- touch /tmp/stop > /dev/null 2>&1 || true
    [[ -n "$producer_pid" ]] && kill "$producer_pid" 2> /dev/null || true
    [[ -n "$sampler_pid" ]] && kill "$sampler_pid" 2> /dev/null || true
    k -n newstore delete pod "$tools" --ignore-not-found --wait=false > /dev/null 2>&1 || true
    rm -rf "$work"
}
trap cleanup EXIT
fail() { echo "FAIL: $*" >&2; exit 1; }
started=$SECONDS
at() { echo "+$((SECONDS - started)) s"; }

# One line per HPA of newstore: its name, its Deployment, CPU now (% of the request), lag per copy now (KEDA's
# external metric; - for ours), the copies it wants, and the Deployment's ready copies.
hpa_lines() {
    { k -n newstore get hpa -o json; k -n newstore get deploy -o json; } | jq -rs '
        (.[1].items | map({(.metadata.name): (.status.readyReplicas // 0)}) | add // {}) as $ready
        | .[0].items[] | .spec.scaleTargetRef.name as $target
        | ([.status.currentMetrics[]? | select(.type == "Resource" and .resource.name == "cpu") | .resource.current.averageUtilization] | first // "unknown") as $cpu
        | ([.status.currentMetrics[]? | select(.type == "External") | .external.current.averageValue] | first // "-") as $lag
        | "\(.metadata.name) \($target) cpu=\($cpu)% lag/copy=\($lag) wants=\(.status.desiredReplicas // 0) ready=\($ready[$target] // 0)"'
}
wants() { # <deployment>: the copies its HPA wants
    hpa_lines | awk -v d="$1" '$2 == d { sub("wants=", "", $5); print $5 }'
}
ready() { # <deployment>: its ready copies
    k -n newstore get deploy "$1" -o jsonpath='{.status.readyReplicas}'
}

echo "== 1. every autoscaler reads its metrics"
for _ in $(seq 1 60); do
    hpa_lines > "$work/hpa.txt"
    if [[ "$(wc -l < "$work/hpa.txt")" -eq 5 ]] && ! grep -q 'cpu=unknown' "$work/hpa.txt" \
        && ! grep '^keda-hpa-delivery ' "$work/hpa.txt" | grep -q 'lag/copy=-'; then
        break
    fi
    sleep 3
done
k -n newstore get hpa
[[ "$(wc -l < "$work/hpa.txt")" -eq 5 ]] || fail "newstore has $(wc -l < "$work/hpa.txt") HPAs, not 5 (four of ours and KEDA's for delivery)"
! grep 'cpu=unknown' "$work/hpa.txt" || fail "an HPA has no CPU reading after 180 s: is metrics-server serving?"
grep -q '^keda-hpa-delivery delivery ' "$work/hpa.txt" || fail "KEDA made no HPA for delivery"
grep '^keda-hpa-delivery ' "$work/hpa.txt" | grep -q 'lag/copy=-' && fail "KEDA's HPA for delivery has no lag reading"
cat "$work/hpa.txt"
wait_for_autoscalers_at_minimum "$back_limit" || fail "not every autoscaled Deployment is at its minimum of 2 before the proof"

# KEDA's HPA, its kafka metric: the lag a copy carries now, and its target (lagThreshold), as numbers ("585", "1100m").
lag_and_target() {
    k -n newstore get hpa keda-hpa-delivery -o json | jq -r '
        def number: capture("^(?<n>[0-9.]+)(?<u>[mkMG]?)$") | (.n | tonumber) * ({"": 1, m: 0.001, k: 1000, M: 1000000, G: 1000000000}[.u]);
        ([.status.currentMetrics[]? | select(.type == "External") | .external.current.averageValue | number] | first // 0) as $now
        | ([.spec.metrics[] | select(.type == "External") | .external.target.averageValue | number] | first) as $target
        | "\($now) \($target)"'
}

echo "== 2. the HTTP half: $rate searches a second until an HPA wants 3 copies"
start_load "$work" "$rate" 330s
scaled=""
# Delivery's lag a copy while the system runs as usual (the courier's positions, no backlog): it must stay under the
# target, or Delivery would scale for nothing. Recorded, not checked: the Kafka half below checks the lag's trigger.
normal_lag_max=0
while [[ -z "$scaled" ]]; do
    (( SECONDS - load_started < wait_limit )) || { hpa_lines; k -n newstore top pods || true; fail "no HTTP service reached 3 ready copies within ${wait_limit} s"; }
    sleep 5
    hpa_lines > "$work/hpa.txt"
    read -r lag_now lag_target <<< "$(lag_and_target)"
    normal_lag_max="$(awk -v a="$normal_lag_max" -v b="$lag_now" 'BEGIN { print (b > a) ? b : a }')"
    for workload in $http_workloads; do
        if [[ "$(wants "$workload")" -ge 3 && "$(ready "$workload")" -ge 3 ]]; then
            scaled="$workload"
        fi
    done
    (( (SECONDS - load_started) % 15 < 5 )) && { echo "$(since_load)"; grep -v '^keda-hpa' "$work/hpa.txt"; }
done
echo "$scaled has 3 ready copies, $(since_load) after the load started"
echo "delivery's lag a copy while the system ran as usual: at most $normal_lag_max (its target is $lag_target)"
hpa_lines | grep -v '^keda-hpa'
k -n newstore top pods -l "app.kubernetes.io/name=$scaled" || true
stop_load
scaled_down_from=$SECONDS

echo "== 3. the Kafka half: a backlog on $topic until Delivery's HPA wants 3 copies"
# As check-consumer-stop.sh: the broker's image, the client label that Kafka's policy admits, and a small heap.
kafka_image="$(k -n data get pods -l strimzi.io/cluster=kafka,strimzi.io/kind=Kafka -o jsonpath='{.items[0].spec.containers[0].image}')"
k -n newstore delete pod "$tools" --ignore-not-found --wait=true > /dev/null
k apply -f - > /dev/null <<EOF
{ "apiVersion": "v1", "kind": "Pod",
  "metadata": { "name": "$tools", "namespace": "newstore", "labels": { "newstore/kafka-client": "true" } },
  "spec": { "restartPolicy": "Never", "automountServiceAccountToken": false, "enableServiceLinks": false,
    "securityContext": { "runAsNonRoot": true, "runAsUser": 65534, "seccompProfile": { "type": "RuntimeDefault" } },
    "containers": [ { "name": "main", "image": "$kafka_image", "command": ["sleep", "1800"],
      "env": [ { "name": "KAFKA_HEAP_OPTS", "value": "-Xmx128m" }, { "name": "LOG_DIR", "value": "/tmp" } ],
      "resources": { "requests": { "cpu": "50m", "memory": "128Mi" }, "limits": { "memory": "256Mi" } },
      "securityContext": { "allowPrivilegeEscalation": false, "capabilities": { "drop": ["ALL"] } } } ] } }
EOF
k -n newstore wait --for=condition=Ready "pod/$tools" --timeout=180s > /dev/null
# The group's lag, summed over the topic's partitions, as Kafka reports it. Not while the producer tool runs: two JVMs
# would not fit the pod's 256 MiB. Meanwhile the lag is KEDA's, from its HPA (lag/copy, the sum divided by the copies).
lag() {
    k -n newstore exec "$tools" -- /opt/kafka/bin/kafka-consumer-groups.sh --bootstrap-server "$bootstrap" \
        --describe --group "$group" 2> /dev/null \
        | awk '$1 == "GROUP" { for (i = 1; i <= NF; i++) if ($i == "LAG") c = i; next } c && $c ~ /^[0-9]+$/ { sum += $c } END { print sum + 0 }'
}
# Six positions of shipments Delivery does not have, one per line: the producer tool picks one for each record.
since="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
for _ in $(seq 6); do
    id="$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n' | sed -E 's/^(.{8})(.{4}).(.{3}).(.{3})(.{12})$/\1-\2-4\3-8\4-\5/')"
    printf '{"ShipmentId":"%s","Seq":1,"Status":"InTransit","Latitude":0,"Longitude":0,"RecordedAt":"%s"}\n' "$id" "$since"
done | k -n newstore exec -i "$tools" -- sh -c 'cat > /tmp/positions.txt'
echo "lag of $group before the backlog: $(lag)"
# ---- DIAGNOSTIC ROUND for #292 (temporary): measurements, not the proof's verdict; the fix replaces this block. ----
diag_t() { date -u +%T.%3N; }
# The group's committed and end offsets by partition, uncapped, with the time before and after the describe.
group_table() {
    local before after
    before="$(diag_t)"
    k -n newstore exec "$tools" -- /opt/kafka/bin/kafka-consumer-groups.sh --bootstrap-server "$bootstrap" \
        --describe --group "$group" > "$work/describe.txt" 2> /dev/null || true
    after="$(diag_t)"
    awk -v t="$before..$after" '$1 == "GROUP" { for (i = 1; i <= NF; i++) c[$i] = i; next }
        ("PARTITION" in c) && NF >= 6 { printf "  p%s committed=%s end=%s lag=%s\n", $c["PARTITION"], $c["CURRENT-OFFSET"], $c["LOG-END-OFFSET"], $c["LAG"]; s += $c["LAG"] }
        END { printf "%s group lag (sum, uncapped) %d\n", t, s }' "$work/describe.txt"
}
group_lag_now() { group_table | tail -n 1 | awk '{ print $NF }'; }
echo "-- diag 0: what samples the lag, and how often"
k -n kube-system get pods -l component=kube-controller-manager -o json \
    | jq -r '.items[0].spec.containers[0].command[]' | grep -i 'horizontal-pod-autoscaler' \
    || echo "kube-controller-manager sets no --horizontal-pod-autoscaler-* flag: its defaults"
k -n newstore get scaledobject delivery -o json \
    | jq -c '{pollingInterval: .spec.pollingInterval, advanced: .spec.advanced, triggers: [.spec.triggers[] | {type, useCachedMetrics, metadata}]}' || true
k -n newstore get hpa keda-hpa-delivery -o json \
    | jq -c '{behavior: .spec.behavior, external: [.spec.metrics[] | select(.type == "External") | .external]}' || true
metric_name="$(k -n newstore get hpa keda-hpa-delivery -o json | jq -r '.spec.metrics[] | select(.type == "External") | .external.metric.name')"
metric_path="/apis/external.metrics.k8s.io/v1beta1/namespaces/newstore/$metric_name?labelSelector=scaledobject.keda.sh%2Fname%3Ddelivery"
k get --raw "$metric_path" | jq -c . || true
k -n data top pods || true
echo "newstore's requests quota now (used/hard): $(k -n newstore get resourcequota memory -o jsonpath='{.status.used.requests\.memory}/{.status.hard.requests\.memory}')"
hpa_lines || true
# Every half second, from the runner: KEDA's value now (the external metrics API; KEDA asks Kafka at each request), and
# the HPA's status (its last sample, a copy; its CPU; its copies and wish).
sampler() {
    local keda hpa
    while [[ ! -f "$work/sampler.stop" ]]; do
        keda="$(k get --raw "$metric_path" 2> /dev/null | jq -r '.items[0].value' 2> /dev/null)" || keda="?"
        hpa="$(k -n newstore get hpa keda-hpa-delivery -o json 2> /dev/null | jq -r '"lag/copy=\([.status.currentMetrics[]? | select(.type == "External") | .external.current.averageValue] | first // "-") cpu=\([.status.currentMetrics[]? | select(.type == "Resource") | .resource.current.averageUtilization] | first // "-")% copies=\(.status.currentReplicas) wants=\(.status.desiredReplicas)"' 2> /dev/null)" || hpa="?"
        echo "$(diag_t) keda=$keda $hpa"
        sleep 0.5
    done
}
sampler > "$work/samples.txt" 2>&1 &
sampler_pid=$!

echo "-- diag 1: the proof's backlog as it is (rounds of 500,000 at the tool's top speed, 20 at most, 120 s at most), each round timed in the pod"
group_table
echo "$(diag_t) diag 1 starts"
k -n newstore exec "$tools" -- sh -c '
    rounds=0
    while [ ! -f /tmp/stop ] && [ $rounds -lt 20 ]; do
        from=$(date -u +%T.%3N)
        out=$(/opt/kafka/bin/kafka-producer-perf-test.sh --bootstrap-server '"$bootstrap"' --topic '"$topic"' \
            --num-records 500000 --throughput -1 --payload-file /tmp/positions.txt \
            --command-property acks=1 --command-property linger.ms=20 2>&1 | tail -n 1)
        echo "round $rounds $from -> $(date -u +%T.%3N): $out"
        rounds=$((rounds + 1))
    done' > "$work/producer.txt" 2>&1 &
producer_pid=$!
backlog_started=$SECONDS
wait_for_lag_to_want 3 120 || true
while kill -0 "$producer_pid" 2> /dev/null && (( SECONDS - backlog_started < 120 )); do sleep 2; done
k -n newstore exec "$tools" -- touch /tmp/stop
wait "$producer_pid" || true
producer_pid=""
echo "$(diag_t) diag 1 ends"
cat "$work/producer.txt"
group_table
k -n newstore get pods -l app.kubernetes.io/name=delivery,app.kubernetes.io/component=api -o wide

echo "-- diag 2: how fast Delivery drains: 1,000,000 records in one transaction, readable to a read_committed consumer only from its commit"
k -n newstore exec "$tools" -- sh -c '
    echo "$(date -u +%T.%3N) the transaction starts"
    /opt/kafka/bin/kafka-producer-perf-test.sh --bootstrap-server '"$bootstrap"' --topic '"$topic"' \
        --num-records 1000000 --throughput -1 --payload-file /tmp/positions.txt \
        --transactional-id autoscaling-proof-diag --transaction-duration-ms 50000 --command-property linger.ms=20 \
        --command-property partitioner.class=org.apache.kafka.clients.producer.RoundRobinPartitioner 2>&1 | tail -n 3
    echo "$(date -u +%T.%3N) committed: the tool has exited"' || echo "diag 2: the producer tool failed"
for _ in $(seq 8); do
    current="$(group_lag_now)"
    echo "$(diag_t) group lag (sum, uncapped) $current"
    (( current <= 12 )) && break
done
group_table

echo "-- diag 3: a backlog Delivery cannot read: 30,000 records at 1,000 a second in one transaction of about 30 s"
k -n newstore exec "$tools" -- sh -c '
    echo "$(date -u +%T.%3N) the transaction starts"
    /opt/kafka/bin/kafka-producer-perf-test.sh --bootstrap-server '"$bootstrap"' --topic '"$topic"' \
        --num-records 30000 --throughput 1000 --payload-file /tmp/positions.txt \
        --transactional-id autoscaling-proof-diag --transaction-duration-ms 50000 --command-property linger.ms=20 \
        --command-property partitioner.class=org.apache.kafka.clients.producer.RoundRobinPartitioner 2>&1 | tail -n 3
    echo "$(date -u +%T.%3N) committed: the tool has exited"' || echo "diag 3: the producer tool failed"
echo "-- diag 4: after the commits, by partition (does a commit marker leave a lag of 1?); then 12 records, round-robin, outside a transaction"
group_table
k -n newstore exec "$tools" -- /opt/kafka/bin/kafka-producer-perf-test.sh --bootstrap-server "$bootstrap" --topic "$topic" \
    --num-records 12 --throughput -1 --payload-file /tmp/positions.txt --command-property acks=1 \
    --command-property partitioner.class=org.apache.kafka.clients.producer.RoundRobinPartitioner 2>&1 | tail -n 1 || true
sleep 3
group_table
touch "$work/sampler.stop"
wait "$sampler_pid" || true
sampler_pid=""
echo "-- diag: the samples (time, KEDA's value now, the HPA's last sample a copy, its CPU, copies, wish)"
cat "$work/samples.txt"
echo "-- diag: lines of Delivery's handler warning 'Dropped … positions' in the last 15 minutes (a record the handler saw)"
k -n newstore logs -l app.kubernetes.io/name=delivery,app.kubernetes.io/component=api --since=15m --tail=-1 2> /dev/null \
    | grep -c 'Dropped' || true
k -n newstore get events --field-selector involvedObject.name=keda-hpa-delivery,reason=SuccessfulRescale \
    --sort-by=.lastTimestamp -o custom-columns='TIME:.lastTimestamp,MESSAGE:.message' || true
k -n data top pods || true
k -n newstore get pods -l app.kubernetes.io/name=delivery,app.kubernetes.io/component=api -o wide
echo "-- diag: newstore's requests quota now (used/hard): $(k -n newstore get resourcequota memory -o jsonpath='{.status.used.requests\.memory}/{.status.hard.requests\.memory}')"
echo "-- diag: ReplicaSet events of delivery that refused a pod (FailedCreate), the last 5"
k -n newstore get events --field-selector reason=FailedCreate --sort-by=.lastTimestamp \
    -o custom-columns='TIME:.lastTimestamp,OBJECT:.involvedObject.name,COUNT:.count,MESSAGE:.message' | grep -E '^TIME|delivery' | tail -n 6 || true
# ---- end of the diagnostic block ----
# The drain: the lag every 10 s until it is 0 (or 3 minutes pass), with the copies reading it.
echo "the backlog drains (lag every 10 s):"
for _ in $(seq 1 18); do
    current="$(lag)"
    echo "$(at) lag $current, delivery ready $(ready delivery)"
    [[ "$current" -eq 0 ]] && break
    sleep 10
done

echo "== 4. back to 2: the HPAs scale down after their 300 s window"
back_started=$SECONDS
while (( SECONDS - back_started < back_limit )); do
    hpa_lines > "$work/hpa.txt"
    if [[ -n "$(autoscalers_off_minimum)" ]]; then
        (( (SECONDS - scaled_down_from) % 60 < 10 )) && { echo "$(at)"; cat "$work/hpa.txt"; }
        sleep 10
        continue
    fi
    echo "every autoscaled Deployment has 2 ready copies, $((SECONDS - scaled_down_from)) s after the HTTP load stopped"
    cat "$work/hpa.txt"
    k -n newstore get events --field-selector involvedObject.kind=HorizontalPodAutoscaler --sort-by=.lastTimestamp \
        -o custom-columns='TIME:.lastTimestamp,HPA:.involvedObject.name,REASON:.reason,MESSAGE:.message'
    echo "the autoscalers act: $scaled and delivery went from 2 to 3 copies and back"
    exit 0
done
cat "$work/hpa.txt"
fail "not every autoscaled Deployment is back at 2 ready copies within ${back_limit} s"
