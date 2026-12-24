#!/usr/bin/env bash
# Proves that the autoscalers act (Review Focus 5, ADR 0035):
#   1. every autoscaler reads its metrics: five HPAs in newstore (gateway, catalog, inventory and orders are ours; KEDA
#      makes keda-hpa-delivery from Delivery's ScaledObject), each with a current CPU reading, not <unknown>; and each
#      Deployment is at its minimum of 2 (lib.sh, wait_for_autoscalers_at_minimum), so a third copy left by the load
#      test before it is not taken for this one's; that wait starts 45 s after the load test's Job ended, once the
#      HPAs have read its end (#292);
#   2. the Kafka half: a backlog on delivery.positions that Delivery cannot read yet (below); then, from the HPA's own
#      status, Delivery's lag alone must ask for 3 copies (lib.sh, wait_for_lag_to_want), whichever of its two triggers
#      moved first, and its third pod must be ready; it fails when the lag never asks for 3, even if CPU brought the
#      third copy; then the backlog drains, the lag every 10 s shows it, and the HPA's own status reads it under the
#      target before the HTTP half starts;
#   3. the HTTP half: tests/load/rollout.js at RATE searches a second (default 200) through the front door, until an HPA
#      of the four HTTP services wants 3 copies and its third pod is ready; meanwhile it records Delivery's lag a copy,
#      which must stay under the kafka trigger's target while nothing makes a backlog;
#   4. both back: every autoscaled Deployment returns to its minimum of 2 ready copies.
# The waits for the lag, for a third copy and for an HTTP service's third copy, in 2 and 3, fail after 5 minutes; the
# drain in 2 after 3 minutes, and the HPA's reading of it after 60 s. The waits for 2 copies (in 1, after its 45 s, and
# in 4) fail after 8 minutes: an HPA scales down only after its highest wish of the last 300 s has fallen (the default
# stabilization window, https://kubernetes.io/docs/tasks/run-application/horizontal-pod-autoscale/#default-behavior),
# and in 4 both halves wait out that window at the same time. The step took 11:34 to 12:50 in CI (runs 51481517847),
# most of it those two waits for a 300 s window.
#
# The Kafka half comes first because the halves' third copies share newstore's quota of requests, and an HTTP
# service's stays for its 300 s window. Run first, from the minimum (4,000 MiB), Delivery's third copy and the tools pod
# need 384 of the 1,120 MiB free, and still fit if Inventory and Orders rise meanwhile (5,024); the HTTP half then needs
# one third copy, 320 MiB at most. Run second, it met gateway's, inventory's and orders' third copies in run
# 51381932588 (with the tools pod, 5,024 of 5,120 in use), and Delivery's HPA wanted 3 with 2 ready for at least 271 s.
# The cost: the Kafka half no longer runs inside the HTTP services' scale-down window. Measured, both halves and the
# return to 2 took 5:34 to 7:07 in this change's ten green runs against 5:47 to 7:47 before (medians 6:46 and 6:24):
# about 20 s more.
#
# The backlog (#292): rounds of one Kafka transaction each, 30,000 records at 1,000 a second for 30 s, written by
# Kafka's producer tool, until the lag has asked. Delivery's consumer reads only committed records (librdkafka's
# isolation.level is read_committed by default), so it cannot read past an open transaction; KEDA counts every record
# up to each partition's end, so its lag stays at its cap (6 partitions × lagThreshold 25 = 150, 75 a copy with 2
# copies) for the whole 30 s, through at least one of the HPA's samples, which come every 15 s. At each commit Delivery
# reads the round.
# A backlog Delivery could read lasted only while the tool was sending: Delivery skips the tool's records (they carry no
# type header) without calling its handler, about 225,000 a second with 2 copies, so the lag fell to 0 in the second or
# two between rounds while the tool's next JVM started. Three rounds took about the HPA's 15 s, so its samples kept
# landing at the same point of the rounds: four in a row read 0 in run 51381932588, and none in 300 s saw the lag in
# run 51368605127.
# A run that fails or is stopped after the backlog started clears the rounds' records on its way out (cleanup,
# clear_backlog), so Delivery's group does not keep a lag that holds its HPA at 3 copies; when that is impossible (the
# tools pod or Kafka gone), cleanup says so and deploy/kind/autoscaling-proof.sh --clear does it later.
# Nothing of Delivery's settings changes. Kafka's producer tool runs in a pod of its own with the broker's image: in the
# broker's container it would share the broker's 1 GiB memory limit.
#
# Usage: deploy/kind/autoscaling-proof.sh   (the cluster up with --values load: the gateway's rate limiter is off;
#        RATE=<searches a second> changes the HTTP half's load). CI's kind-smoke runs it after the load test.
#        deploy/kind/autoscaling-proof.sh --clear   clears the backlog's records a stopped run could not, and exits.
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
backlog_seconds=30
backlog_rate=1000
work="$(mktemp -d)"
producer_pid=""
# Set from the backlog's first round until its records are cleared and the lag is 0 (clear_backlog below).
backlog_open=""
cleanup() {
    stop_load
    k -n newstore exec "$tools" -- touch /tmp/stop > /dev/null 2>&1 || true
    # A run that fails or is stopped mid-backlog leaves a round's records that Delivery's group never commits past: a
    # transaction open or aborted, or a commit marker. Its lag then holds Delivery's HPA at 3 copies, and the next
    # proof, k6.sh or check-policies.sh waits for the minimum in vain. So clear them, as the success path does: after
    # the open round ends (at its commit, backlog_seconds at most), or at once when its producer died.
    if [[ -n "$backlog_open" ]]; then
        echo "cleanup: the backlog's records are not cleared yet; clearing them"
        for _ in $(seq 1 $((backlog_seconds + 15))); do
            [[ -n "$producer_pid" ]] && kill -0 "$producer_pid" 2> /dev/null || break
            sleep 1
        done
        if clear_backlog > "$work/clear.txt" 2>&1; then
            cat "$work/clear.txt"
            echo "cleanup: cleared; the lag of $group is now $(lag 2> /dev/null || echo unknown)"
        else
            cat "$work/clear.txt" >&2
            echo "cleanup: could not clear them; Delivery's group may lag and its HPA keep 3 copies." \
                "Clear them with: deploy/kind/autoscaling-proof.sh --clear" >&2
        fi
    fi
    [[ -n "$producer_pid" ]] && kill "$producer_pid" 2> /dev/null || true
    k -n newstore delete pod "$tools" --ignore-not-found --wait=false > /dev/null 2>&1 || true
    rm -rf "$work"
}
trap cleanup EXIT
# A stop by INT (Ctrl-C) or TERM exits through cleanup too.
trap 'exit 130' INT
trap 'exit 143' TERM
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

# The pod Kafka's tools run in, as check-consumer-stop.sh's: the broker's image, the client label that Kafka's policy
# admits, and a small heap; with six positions of shipments Delivery does not have, one per line, of which the producer
# tool picks one for each record.
start_tools() {
    local kafka_image since id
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
    since="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
    for _ in $(seq 6); do
        id="$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n' | sed -E 's/^(.{8})(.{4}).(.{3}).(.{3})(.{12})$/\1-\2-4\3-8\4-\5/')"
        printf '{"ShipmentId":"%s","Seq":1,"Status":"InTransit","Latitude":0,"Longitude":0,"RecordedAt":"%s"}\n' "$id" "$since"
    done | k -n newstore exec -i "$tools" -- sh -c 'cat > /tmp/positions.txt'
}
# The group's lag, summed over the topic's partitions, as Kafka reports it. Not while the producer tool runs: two JVMs
# would not fit the pod's 256 MiB. Meanwhile the lag is KEDA's, from its HPA (lag/copy, the sum divided by the copies).
lag() {
    k -n newstore exec "$tools" -- /opt/kafka/bin/kafka-consumer-groups.sh --bootstrap-server "$bootstrap" \
        --describe --group "$group" 2> /dev/null \
        | awk '$1 == "GROUP" { for (i = 1; i <= NF; i++) if ($i == "LAG") c = i; next } c && $c ~ /^[0-9]+$/ { sum += $c } END { print sum + 0 }'
}
# Clears what the backlog's rounds leave, so Delivery's group can commit up to each partition's end. A producer with the
# rounds' transactional id first aborts a transaction a round left open: initTransactions "Ensures any transactions
# initiated by previous instances of the producer with the same transactional.id are completed. If the previous
# instance had failed with a transaction in progress, it will be aborted" (KafkaProducer at 4.3.2); it commits six
# records of its own. Then twelve records outside a transaction, two a partition by the round-robin partitioner, give
# Delivery something to commit past the commit and abort markers, which a read_committed consumer is never handed
# (measured: each commit left a lag of 1 a partition, run 51381932588). Each producer gives up after about 20 s
# (max.block.ms bounds initTransactions and commitTransaction; delivery.timeout.ms bounds a send). The tool's
# --command-property takes every property at once ("--command-property linger.ms=10 batch.size=32768", its help): given
# twice, only the last counts (run 51598449887: delivery.timeout.ms alone, under the default request.timeout.ms,
# failed the producer).
clear_backlog() {
    k -n newstore exec "$tools" -- sh -c '
        tool() { # <records> [<option>…]
            n=$1; shift
            out=$(/opt/kafka/bin/kafka-producer-perf-test.sh --bootstrap-server '"$bootstrap"' --topic '"$topic"' \
                --num-records "$n" --throughput -1 --payload-file /tmp/positions.txt "$@" \
                --command-property partitioner.class=org.apache.kafka.clients.producer.RoundRobinPartitioner \
                    max.block.ms=20000 request.timeout.ms=15000 delivery.timeout.ms=20000 2>&1)
            rc=$?
            if [ $rc -eq 0 ]; then echo "$out" | tail -n 1; else echo "$out" | tail -n 3; fi
            return $rc
        }
        tool 6 --transactional-id autoscaling-proof && tool 12'
}

# Clears what a stopped run left (cleanup prints this when it could not), then exits.
if [[ "${1:-}" == --clear ]]; then
    echo "== clearing the backlog's records on $topic, so that $group catches up"
    start_tools
    clear_backlog || fail "the records could not be cleared (above)"
    echo "the lag of $group is now $(lag)"
    exit 0
fi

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
# The HPAs read a load some seconds after it: when the load test's Job k6 ends just before this proof, they can still
# want their minimum here and ask for third copies 5 to 17 s later (all four HTTP services in run 51465662190 attempt
# 2), which hold newstore's quota for their 300 s window and leave no room for Delivery's. So the wait for the minimum
# starts settle_seconds (three HPA periods) after the Job's end; when the Job ended earlier, or there is none, at once.
# This relies on the HPAs acting within those 45 s. If they act later, Delivery's third copy and the tools pod still fit
# beside two HTTP third copies; beside three or four, Delivery's is refused and the step fails, never passes.
settle_seconds=45
job_end_age="$(k -n newstore get job k6 -o json 2> /dev/null | jq -r '
    [.status.completionTime, (.status.conditions[]? | select(.type == "Complete" or .type == "Failed") | .lastTransitionTime)]
    | map(select(. != null) | fromdateiso8601) | max // empty | now - . | floor')" || job_end_age=""
if [[ -n "$job_end_age" ]] && (( job_end_age < settle_seconds )); then
    echo "the load test's Job k6 ended ${job_end_age} s ago: $((settle_seconds - job_end_age)) s more, until the HPAs have read its end"
    sleep "$((settle_seconds - job_end_age))"
fi
wait_for_autoscalers_at_minimum "$back_limit" || fail "not every autoscaled Deployment is at its minimum of 2 before the proof"

# KEDA's HPA, its kafka metric: the lag a copy carries now, and its target (lagThreshold), as numbers ("585", "1100m").
lag_and_target() {
    k -n newstore get hpa keda-hpa-delivery -o json | jq -r '
        def number: capture("^(?<n>[0-9.]+)(?<u>[mkMG]?)$") | (.n | tonumber) * ({"": 1, m: 0.001, k: 1000, M: 1000000, G: 1000000000}[.u]);
        ([.status.currentMetrics[]? | select(.type == "External") | .external.current.averageValue | number] | first // 0) as $now
        | ([.spec.metrics[] | select(.type == "External") | .external.target.averageValue | number] | first) as $target
        | "\($now) \($target)"'
}

echo "== 2. the Kafka half: a backlog on $topic that Delivery cannot read yet, until Delivery's HPA wants 3 copies"
start_tools
echo "lag of $group before the backlog: $(lag)"
# Rounds of one transaction of backlog_seconds at backlog_rate records a second (the header says why), until /tmp/stop
# exists, and 10 at most: the wait's 5 minutes. --transaction-duration-ms commits once that time has passed since the
# transaction began; the round-robin partitioner gives each of the six partitions every sixth record. A new round's
# producer, with the same transactional id, aborts a transaction an earlier one left open. --bootstrap-server and
# --command-property are the tool's options since Kafka 4.2 (KIP-1147).
backlog_open=yes
k -n newstore exec "$tools" -- sh -c '
    rounds=0
    while [ ! -f /tmp/stop ] && [ $rounds -lt 10 ]; do
        echo "$(date -u +%T) a transaction opens"
        /opt/kafka/bin/kafka-producer-perf-test.sh --bootstrap-server '"$bootstrap"' --topic '"$topic"' \
            --num-records '"$((backlog_seconds * backlog_rate))"' --throughput '"$backlog_rate"' \
            --payload-file /tmp/positions.txt --transactional-id autoscaling-proof \
            --transaction-duration-ms '"$((backlog_seconds * 1000))"' \
            --command-property partitioner.class=org.apache.kafka.clients.producer.RoundRobinPartitioner 2>&1 | tail -n 1
        echo "$(date -u +%T) committed"
        rounds=$((rounds + 1))
    done' > "$work/producer.txt" 2>&1 &
producer_pid=$!
backlog_started=$SECONDS
# The lag trigger, judged on its own: the copies KEDA's kafka metric alone asks for, by the HPA's rule, from its status.
# CPU may bring the third copy first (run 51059019346: CPU at +27 s, the lag still unread at +16 s); the proof then
# still waits for the lag to ask for 3, and fails if it never does.
wait_for_lag_to_want 3 "$wait_limit" || { cat "$work/producer.txt"; hpa_lines; fail "the lag did not ask for Delivery's third copy within ${wait_limit} s of the backlog"; }
# The lag has asked: the round now open is the last.
k -n newstore exec "$tools" -- touch /tmp/stop
# THROWAWAY (#292 fix round 1, reverted next): the round's producer dies mid-transaction. Watch the lag with the
# transaction open and after the coordinator aborts it (transaction.timeout.ms, 60 s); then fail, so cleanup clears it.
# The pattern is split, so the killing shell's own command line does not match it (the first try killed itself).
k -n newstore exec "$tools" -- sh -c 'p=Producer; q=Performance; for d in /proc/[0-9]*; do [ "${d#/proc/}" = "$$" ] && continue; case "$(tr "\0" " " < "$d/cmdline" 2> /dev/null)" in *"org.apache.kafka.tools.$p$q"*) kill -9 "${d#/proc/}" && echo "killed the producer tool, pid ${d#/proc/}";; esac; done' || true
echo "throwaway: $(date -u +%T) the producer tool was killed mid-round"
for _ in $(seq 1 9); do
    sleep 10
    echo "throwaway: $(date -u +%T) the group's lag $(lag); $(hpa_lines | grep '^keda-hpa')"
done
fail "throwaway: a deliberate failure with the round's transaction killed, to watch cleanup clear it (#292 fix round 1)"
while [[ "$(wants delivery)" -lt 3 || "$(ready delivery)" -lt 3 ]]; do
    (( SECONDS - backlog_started < wait_limit )) || { hpa_lines; fail "delivery did not reach 3 ready copies within ${wait_limit} s of the backlog"; }
    sleep 5
done
echo "delivery has 3 ready copies, $((SECONDS - backlog_started)) s after the backlog started: $(hpa_lines | grep '^keda-hpa')"
# Which trigger moved first, for the log only: the HPA's events name the metric of each rescale.
k -n newstore get events --field-selector involvedObject.name=keda-hpa-delivery,reason=SuccessfulRescale \
    --sort-by=.lastTimestamp -o custom-columns='TIME:.lastTimestamp,MESSAGE:.message'
echo "the lag asked for the third copy (KEDA's kafka metric, from the HPA's status), and the third copy is ready"
# The last round ends with its commit, at most backlog_seconds after it opened.
wait "$producer_pid" || true
producer_pid=""
echo "the producer tool's rounds (each one transaction: records sent, records a second, …):"
cat "$work/producer.txt"
# Each commit leaves a marker at the end of every partition, which Delivery never commits past on its own (a lag of 1 a
# partition until the next record), and the rollout proof after this one wants every group's lag at 0.
echo "clearing the rounds' records (clear_backlog: six in a transaction of their own, then twelve outside one):"
clear_backlog || fail "the backlog's records could not be cleared (above)"
k -n newstore get pods -l app.kubernetes.io/name=delivery,app.kubernetes.io/component=api -o wide
# The drain: the lag every 10 s until it is 0, with the copies reading it; it fails after 3 minutes, here rather than in
# the rollout proof, which wants every group's lag at 0.
echo "the backlog drains (lag every 10 s):"
for _ in $(seq 1 18); do
    current="$(lag)"
    echo "$(at) lag $current, delivery ready $(ready delivery)"
    [[ "$current" -eq 0 ]] && break
    sleep 10
done
[[ "$current" -eq 0 ]] || fail "the backlog did not drain: the lag of $group is still $current after 3 minutes"
backlog_open=""
# The drain as the HPA sees it: its status holds its last sample until the next, up to 15 s later, and until then it is
# the backlog's, which the HTTP half below would record as Delivery's lag "as usual" (run 51450522258 attempt 2 printed
# "at most 50"). So wait for a sample under the target, up to 60 s.
hpa_drained=""
for _ in $(seq 1 12); do
    read -r lag_now lag_target <<< "$(lag_and_target)"
    if awk -v now="$lag_now" -v target="$lag_target" 'BEGIN { exit !(now < target) }'; then
        hpa_drained=yes
        break
    fi
    sleep 5
done
[[ -n "$hpa_drained" ]] || fail "Delivery's HPA still reads ${lag_now} a copy (its target is ${lag_target}) 60 s after the backlog drained"
echo "Delivery's HPA reads the drained lag: $lag_now a copy (its target is $lag_target)"
# The tools pod's 128 MiB goes back to newstore's quota before the HTTP half.
k -n newstore delete pod "$tools" --wait=false > /dev/null

echo "== 3. the HTTP half: $rate searches a second until an HPA wants 3 copies"
start_load "$work" "$rate" 330s
scaled=""
# Delivery's lag a copy while the system runs as usual (the courier's positions, no backlog): it must stay under the
# target, or Delivery would scale for nothing. Recorded, not checked: the Kafka half above checks the lag's trigger.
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
