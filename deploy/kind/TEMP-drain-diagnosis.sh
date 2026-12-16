#!/usr/bin/env bash
# TEMP (Task 10's measurements; reverted with the other TEMP commits). Runs rollout-proof.sh once and records what the
# drain does to the front door:
#   - with "prestop0", gateway and catalog first get preStopSeconds 0 (step 2, the proof should fail);
#   - Envoy's access log gets the fields that say why a request ended;
#   - each proxy container's peak memory, read from its cgroup v2 `memory.peak` on the node every second;
#   - the drained proxy's logs, events and the kubelet's journal lines about it.
# Usage: deploy/kind/TEMP-drain-diagnosis.sh values|prestop0
set -uo pipefail
mode="${1:?values or prestop0}"
. "$(dirname "$0")/lib.sh"
out="$(mktemp -d)"

if [[ "$mode" == prestop0 ]]; then
    for name in gateway catalog; do
        h upgrade "$name" "deploy/helm/services/$name" --namespace newstore --reuse-values \
            --set "workloads.$name.shutdown.preStopSeconds=0" --wait --timeout 5m > /dev/null
        echo "TEMP: $name's preStop is now '$(k -n newstore get deploy "$name" -o jsonpath='{.spec.template.spec.containers[0].lifecycle}')'"
    done
fi

json=/spec/telemetry/accessLog/settings/0/format/json
k -n edge patch envoyproxy newstore --type json -p "[
  {\"op\":\"add\",\"path\":\"$json/response_flags\",\"value\":\"%RESPONSE_FLAGS%\"},
  {\"op\":\"add\",\"path\":\"$json/protocol\",\"value\":\"%PROTOCOL%\"},
  {\"op\":\"add\",\"path\":\"$json/upstream_failure\",\"value\":\"%UPSTREAM_TRANSPORT_FAILURE_REASON%\"}]" \
    || echo "TEMP: the access log patch failed"
sleep 15

# Every proxy container: pod, container, node, cgroup directory. The kind nodes use the systemd cgroup driver, so a
# container's cgroup is a directory named cri-containerd-<id>.scope under /sys/fs/cgroup/kubelet.slice.
k -n envoy-gateway-system get pods -l app.kubernetes.io/component=proxy -o json | jq -r '.items[] | .metadata.name as $p
    | .spec.nodeName as $n | .status.containerStatuses[] | "\($p) \(.name) \($n) \(.containerID | sub("^containerd://"; ""))"' \
    > "$out/containers.txt"
while read -r pod container node id; do
    dir="$(docker exec "$node" find /sys/fs/cgroup -type d -name "cri-containerd-$id.scope" 2> /dev/null | head -n 1)"
    echo "$pod $container $node $dir" >> "$out/cgroups.txt"
done < "$out/containers.txt"
echo "TEMP: the proxy containers' cgroups:"; cat "$out/cgroups.txt"
{
    while true; do
        while read -r pod container node dir; do
            [[ -n "$dir" ]] || continue
            peak="$(docker exec "$node" cat "$dir/memory.peak" 2> /dev/null)" && echo "$(date -u +%T) $pod $container $peak"
        done < "$out/cgroups.txt"
        sleep 1
    done
} > "$out/peaks.txt" 2>&1 &
sampler=$!

drained_proxy="$(k -n envoy-gateway-system get pods -l app.kubernetes.io/component=proxy --field-selector spec.nodeName=newstore-worker2 -o jsonpath='{.items[0].metadata.name}')"
drained_uid="$(k -n envoy-gateway-system get pod "$drained_proxy" -o jsonpath='{.metadata.uid}' 2> /dev/null)"
since="$(date -u '+%Y-%m-%d %H:%M:%S')"
for c in envoy shutdown-manager; do
    k -n envoy-gateway-system logs -f "$drained_proxy" -c "$c" --timestamps > "$out/$c.log" 2>&1 &
done
echo "TEMP: the proxy on newstore-worker2 is $drained_proxy"

status=0
deploy/kind/rollout-proof.sh || status=$?
kill "$sampler" 2> /dev/null

echo "--- TEMP: each proxy container's peak memory (cgroup memory.peak, MiB; the last reading before it went)"
awk '{ last[$2 " " $3] = $4 } END { for (k in last) printf "  %s %.1f MiB\n", k, last[k] / 1048576 }' "$out/peaks.txt" | sort
echo "--- TEMP: the kubelet on newstore-worker2 about $drained_proxy"
docker exec newstore-worker2 journalctl -u kubelet --since "$since" --no-pager -o short-iso-precise \
    | grep -E "${drained_proxy:-none}|${drained_uid:-none}|PreStop" | grep -v -i "volume" | tail -n 40
echo "--- TEMP: its events"
k get events -A -o json | jq -r --arg p "$drained_proxy" '.items[] | select(.involvedObject.name == $p)
    | "\(.lastTimestamp // .eventTime) \(.reason): \(.message)"' | sort | tail -n 12
echo "--- TEMP: its shutdown manager's log"; cat "$out/shutdown-manager.log"
echo "--- TEMP: its Envoy's log, without 200s"; grep -v -E '"status": ?"?200"?[,}]' "$out/envoy.log" | tail -n 30
echo "TEMP: mode $mode, rollout-proof.sh exited $status"
exit "$status"
