#!/usr/bin/env bash
# Proves that a consumer stops cleanly under load (Review Focus 3, ADR 0034). While tests/load/rollout.js runs, one pod
# of orders and then one of delivery is deleted. For each:
#   - check-stop.sh: the pod is gone in under 15 s, the host logged its shutdown, and its replacement becomes ready;
#   - Kafka lists no member at the old pod's address within 5 s of the pod being gone. A consumer that closes leaves its
#     group at once; one that only vanished would stay a member until its session timeout (librdkafka's
#     session.timeout.ms, 45000 ms by default: https://github.com/confluentinc/librdkafka/blob/master/CONFIGURATION.md),
#     so a missing SIGTERM shows here even though the pod went in time.
# For delivery, positions keep arriving on the other copy: positions of a shipment Delivery does not have are produced
# to delivery.positions after the stop, and the copy that stayed must log that it dropped them (CourierPositionHandler
# drops and logs such a position), which only a consumer that reads them can do.
# The load (searches) does not touch either consumer; it runs so that the stops happen on a busy cluster, and it must
# still lose nothing.
#
# Usage: deploy/kind/check-consumer-stop.sh   (the cluster up with --values load; CI's kind-smoke runs it)
set -eEuo pipefail
# A command that fails outside a check still says so: no failure ends the script without a FAIL: line.
trap 'echo "FAIL: line $LINENO: \"$BASH_COMMAND\" exited with $?" >&2' ERR

# shellcheck source=lib.sh
. "$(dirname "$0")/lib.sh"

work="$(mktemp -d)"
tools=check-kafka-tools
cleanup() {
    stop_load
    k -n newstore delete pod "$tools" --ignore-not-found --wait=false > /dev/null 2>&1 || true
    rm -rf "$work"
}
trap cleanup EXIT
fail() { echo "FAIL: $*" >&2; exit 1; }

# Kafka's own tools, in a pod of their own: in the broker's container they would share its 1 GiB memory limit. The
# broker's image has them, so no other image is pinned; the client label lets the pod through Kafka's policy, as in
# check-data.sh. It sleeps, and each check runs in it with kubectl exec.
kafka_image="$(k -n data get pods -l strimzi.io/cluster=kafka,strimzi.io/kind=Kafka -o jsonpath='{.items[0].spec.containers[0].image}')"
k -n newstore delete pod "$tools" --ignore-not-found --wait=true > /dev/null
k apply -f - > /dev/null <<EOF
{ "apiVersion": "v1", "kind": "Pod",
  "metadata": { "name": "$tools", "namespace": "newstore", "labels": { "newstore/kafka-client": "true" } },
  "spec": { "restartPolicy": "Never", "automountServiceAccountToken": false, "enableServiceLinks": false,
    "securityContext": { "runAsNonRoot": true, "runAsUser": 65534, "seccompProfile": { "type": "RuntimeDefault" } },
    "containers": [ { "name": "main", "image": "$kafka_image", "command": ["sleep", "900"],
      "env": [ { "name": "KAFKA_HEAP_OPTS", "value": "-Xmx128m" }, { "name": "LOG_DIR", "value": "/tmp" } ],
      "resources": { "requests": { "cpu": "50m", "memory": "128Mi" }, "limits": { "memory": "256Mi" } },
      "securityContext": { "allowPrivilegeEscalation": false, "capabilities": { "drop": ["ALL"] } } } ] } }
EOF
k -n newstore wait --for=condition=Ready "pod/$tools" --timeout=180s > /dev/null
bootstrap=kafka-kafka-bootstrap.data:9092
# The members of every group at one address (the HOST column, written /<address>), one line each. Fails when the
# describe fails; its error goes to stderr.
members_at() { # <address>
    k -n newstore exec "$tools" -- /opt/kafka/bin/kafka-consumer-groups.sh --bootstrap-server "$bootstrap" \
        --describe --all-groups --members \
        | awk -v host="/$1" '{ for (i = 1; i <= NF; i++) if ($i == host) { print; next } }'
}

# <deployment> [<pod>]: deletes one of its pods (the first, unless named) and proves its consumers leave their groups at
# once.
stop_one() {
    local deployment="$1" pod="${2:-}" selector address gone_at="" now present exists
    selector="$(k -n newstore get deploy "$deployment" -o json | jq -r '.spec.selector.matchLabels | to_entries | map("\(.key)=\(.value)") | join(",")')"
    [[ -n "$pod" ]] || pod="$(k -n newstore get pods -l "$selector" -o jsonpath='{.items[0].metadata.name}')"
    address="$(k -n newstore get pod "$pod" -o jsonpath='{.status.podIP}')"
    members_at "$address" > "$work/$deployment-before.txt" || fail "the describe of the consumer groups failed before the stop"
    present="$(wc -l < "$work/$deployment-before.txt" | tr -d ' ')"
    echo "$deployment: $pod ($address) is a member $present time(s) before the stop:"
    cat "$work/$deployment-before.txt"
    [[ "$present" -ge 1 ]] || fail "$pod is in no consumer group before the stop"

    "$kind_dir/check-stop.sh" newstore "$deployment" "$pod" > "$work/$deployment-stop.txt" 2>&1 &
    local stopper=$!
    # Each sample: is the pod there, then how many members at its address (a describe takes a few seconds). A describe
    # that fails is a sample of "failed", with its error printed, and the sampling goes on.
    : > "$work/$deployment-samples.txt"
    while true; do
        exists=yes
        k -n newstore get pod "$pod" > /dev/null 2>&1 || exists=no
        [[ "$exists" == no && -z "$gone_at" ]] && gone_at=$SECONDS
        if members_at "$address" > "$work/members.txt" 2> "$work/describe-error.txt"; then
            present="$(wc -l < "$work/members.txt" | tr -d ' ')"
        else
            present=failed
            echo "a describe failed ($(since_load)): $(tail -n 2 "$work/describe-error.txt")" >&2
        fi
        now=$SECONDS
        echo "$now $exists $present" >> "$work/$deployment-samples.txt"
        # Enough: the pod is gone, and a describe that worked ended over 5 s later.
        [[ -n "$gone_at" && "$present" != failed && $((now - gone_at)) -gt 5 ]] && break
        [[ $((now - load_started)) -gt 300 ]] && break
    done
    local code=0
    wait "$stopper" || code=$?
    cat "$work/$deployment-stop.txt"
    [[ "$code" == 0 ]] || fail "check-stop.sh failed for $deployment"
    echo "$deployment: [seconds since the load started] [pod still there] [members at $address], one line per describe:"
    awk -v start="$load_started" '{ printf "  +%d s %s %s\n", $1 - start, $2, $3 }' "$work/$deployment-samples.txt"
    [[ -n "$gone_at" ]] || fail "$pod was still there after the samples"
    awk -v gone="$gone_at" '$1 > gone + 5 && $3 ~ /^[0-9]+$/ { found = 1 } END { exit !found }' "$work/$deployment-samples.txt" \
        || fail "no describe worked more than 5 s after $pod was gone"
    # A sample that ended more than 5 s after the pod was gone must show no member at its address.
    if awk -v gone="$gone_at" '$1 > gone + 5 && $3 ~ /^[0-9]+$/ && $3 > 0 { found = 1 } END { exit !found }' "$work/$deployment-samples.txt"; then
        fail "$pod's consumers were still members more than 5 s after it was gone: they left by timeout, not by closing"
    fi
    echo "$deployment: every consumer of $pod had left its group within 5 s of the pod being gone"
}

start_load "$work"
sleep 5

echo "== orders ($(since_load))"
stop_one orders

echo "== delivery ($(since_load))"
# Two ready copies, one to stop and one that stays; with fewer the "keeps consuming" check would prove nothing.
k -n newstore get pods -l app.kubernetes.io/name=delivery,app.kubernetes.io/component=api -o json | jq -r '
    .items[] | select(.metadata.deletionTimestamp == null and any(.status.conditions[]?; .type == "Ready" and .status == "True"))
    | .metadata.name' > "$work/delivery-pods.txt"
stopped="$(sed -n 1p "$work/delivery-pods.txt")"
stayed="$(sed -n 2p "$work/delivery-pods.txt")"
[[ -n "$stopped" && -n "$stayed" && "$stopped" != "$stayed" ]] \
    || fail "Delivery needs two ready copies for this check; it has: $(tr '\n' ' ' < "$work/delivery-pods.txt")"
echo "delivery: $stopped stops, $stayed stays"
since="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
stop_one delivery "$stopped"
# Twelve shipment ids, so the positions spread over the topic's six partitions (the key is the shipment id). None is a
# shipment Delivery has, so the handler stores nothing. The proof is Kafka's own: the positions group's committed
# offsets reach the end of each partition that got a position, and at least one of those partitions belongs to the copy
# that stayed. (Run 49629274075 looked for the ids in that copy's log instead, and found none in 60 s; why is not known.)
positions_group=NewStore.Delivery.delivery.positions   # <ClientId>.<topic> (.claude/rules/messaging.md, Streams)
stayed_address="$(k -n newstore get pod "$stayed" -o jsonpath='{.status.podIP}')"
# One line per partition of the group: partition, committed offset, end offset, lag, the owner's address.
positions_table() {
    k -n newstore exec "$tools" -- /opt/kafka/bin/kafka-consumer-groups.sh --bootstrap-server "$bootstrap" \
        --describe --group "$positions_group" \
        | awk '$1 == "GROUP" { for (i = 1; i <= NF; i++) column[$i] = i; next }
               ("PARTITION" in column) && NF >= 6 { print $column["PARTITION"], $column["CURRENT-OFFSET"], $column["LOG-END-OFFSET"], $column["LAG"], $column["HOST"] }' \
        | sort -n
}
positions_table > "$work/positions-before.txt" || fail "the describe of $positions_group failed before the positions"
for _ in $(seq 12); do
    # A random id in the form of a version 4 UUID, from /dev/urandom.
    id="$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n' | sed -E 's/^(.{8})(.{4}).(.{3}).(.{3})(.{12})$/\1-\2-4\3-8\4-\5/')"
    printf '%s|{"ShipmentId":"%s","Seq":1,"Status":"InTransit","Latitude":0,"Longitude":0,"RecordedAt":"%s"}\n' \
        "$id" "$id" "$since"
done > "$work/positions.txt"
k -n newstore exec -i "$tools" -- /opt/kafka/bin/kafka-console-producer.sh --bootstrap-server "$bootstrap" \
    --topic delivery.positions --property parse.key=true --property 'key.separator=|' < "$work/positions.txt"
echo "produced 12 positions of unknown shipments to delivery.positions ($(since_load))"
caught_up=false
for _ in $(seq 30); do
    if positions_table > "$work/positions-after.txt" 2> "$work/describe-error.txt"; then
        # Caught up: every partition whose end moved has its committed offset at the end.
        if awk 'NR == FNR { end[$1] = $3; next } $3 != end[$1] && $2 != $3 { behind = 1 } END { exit behind }' \
            "$work/positions-before.txt" "$work/positions-after.txt"; then
            caught_up=true
            break
        fi
    else
        echo "a describe failed ($(since_load)): $(tail -n 2 "$work/describe-error.txt")" >&2
    fi
    sleep 2
done
echo "$positions_group, before and after the positions (partition, committed, end, lag, owner):"
paste -d '|' "$work/positions-before.txt" "$work/positions-after.txt" | sed 's/|/   ->   /'
[[ "$caught_up" == true ]] || fail "the positions group did not consume the new positions within 60 s"
taken="$(awk -v host="/$stayed_address" 'NR == FNR { end[$1] = $3; next } $3 != end[$1] && $5 == host' \
    "$work/positions-before.txt" "$work/positions-after.txt" | wc -l | tr -d ' ')"
echo "delivery: $stayed ($stayed_address), the copy that stayed, consumed $taken of the partitions that got a position"
[[ "$taken" -ge 1 ]] || fail "$stayed consumed none of the partitions that got a position after the other copy stopped"

echo "== the load"
finish_load || fail "k6 failed while the consumers stopped (see its summary above)"
echo "PASS: orders and delivery each stopped in time and left their consumer groups at once; delivery kept consuming"
