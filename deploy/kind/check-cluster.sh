#!/usr/bin/env bash
# Checks the cluster by what it refuses: three Ready nodes on the pinned Kubernetes, each node's allocatable memory at
# its share, the API server's GOMEMLIMIT (lib.sh, check_the_api_server_memory), and in the namespace newstore the
# LimitRange's defaults, the quota, pod security and the default-deny NetworkPolicy. CI's kind-smoke runs it after
# up.sh; on the Mac it runs against the cluster up.sh made.
#
# Usage: deploy/kind/check-cluster.sh   (removes the two pods and the policy it creates, also when it fails)
set -euo pipefail

# shellcheck source=lib.sh
. "$(dirname "$0")/lib.sh"

ns=newstore
work="$(mktemp -d)"
port_forward_pid=""
cleanup() {
    if [ -n "$port_forward_pid" ]; then kill "$port_forward_pid" 2> /dev/null || true; fi
    k -n "$ns" delete pod check-server check-client --ignore-not-found --wait=false > /dev/null
    k -n "$ns" delete networkpolicy check-allow-client --ignore-not-found > /dev/null
    rm -rf "$work"
}
trap cleanup EXIT

fail() { echo "FAIL $*" >&2; exit 1; }

# A pod that passes the restricted Pod Security Standard. $1 name, $2 the container's resources as JSON, $3 its args.
pod() {
    cat <<EOF
{ "apiVersion": "v1", "kind": "Pod",
  "metadata": { "name": "$1", "namespace": "$ns", "labels": { "app": "$1" } },
  "spec": {
    "securityContext": { "runAsNonRoot": true, "runAsUser": 65534, "seccompProfile": { "type": "RuntimeDefault" } },
    "containers": [ { "name": "main", "image": "$BUSYBOX_IMAGE", "args": $3, "resources": $2,
      "securityContext": { "allowPrivilegeEscalation": false, "capabilities": { "drop": ["ALL"] } } } ] } }
EOF
}

echo "== nodes"
version="${KIND_NODE_IMAGE#*:}"
version="${version%@*}"
ready="$(k get nodes -o json | jq -r --arg v "$version" \
    '[.items[] | select(.status.nodeInfo.kubeletVersion == $v)
     | select(any(.status.conditions[]; .type == "Ready" and .status == "True"))] | length')"
[ "$ready" = 3 ] || fail "$ready of 3 nodes are Ready on $version"
echo "three nodes, Ready, $version"
check_the_fence
check_the_api_server_memory

echo "== a pod without resources gets the LimitRange's defaults"
pod check-defaults '{}' '["true"]' | k create --dry-run=server -o json -f - > "$work/defaults.json"
jq -e '.spec.containers[0].resources == { "limits": { "memory": "128Mi" }, "requests": { "cpu": "50m", "memory": "64Mi" } }' \
    "$work/defaults.json" > /dev/null || fail "defaults: $(jq -c '.spec.containers[0].resources' "$work/defaults.json")"
jq -c '.spec.containers[0].resources' "$work/defaults.json"

echo "== a pod that requests 6 GiB is refused by the quota"
if pod check-quota '{ "requests": { "memory": "6Gi" }, "limits": { "memory": "6Gi" } }' '["true"]' \
    | k create --dry-run=server -f - > /dev/null 2> "$work/quota.txt"; then
    fail "a 6 GiB pod was admitted"
fi
grep -q 'exceeded quota' "$work/quota.txt" || fail "refused, but not by the quota: $(cat "$work/quota.txt")"
cat "$work/quota.txt"

echo "== a pod that runs as root is refused by pod security"
if k -n "$ns" run check-root --image="$BUSYBOX_IMAGE" --restart=Never --dry-run=server -- true > /dev/null 2> "$work/root.txt"; then
    fail "a root pod was admitted"
fi
grep -q 'violates PodSecurity "restricted' "$work/root.txt" || fail "refused, but not by pod security: $(cat "$work/root.txt")"
cut -c1-160 "$work/root.txt"

echo "== default-deny: a pod cannot reach another pod's port until a policy allows it"
# A previous run deletes its pods without waiting; reusing a pod that is still terminating would test a dying server.
k -n "$ns" delete pod check-server check-client --ignore-not-found --wait=true > /dev/null
pod check-server '{}' '["sh", "-c", "echo ok > /tmp/index.html && exec httpd -f -p 8080 -h /tmp"]' | k apply -f - > /dev/null
pod check-client '{}' '["sleep", "600"]' | k apply -f - > /dev/null
k -n "$ns" wait --for=condition=Ready pod/check-server pod/check-client --timeout=2m > /dev/null
server_ip="$(k -n "$ns" get pod check-server -o jsonpath='{.status.podIP}')"
reach() { k -n "$ns" exec check-client -- wget -q -O - -T 3 "http://$server_ip:8080/" 2> /dev/null; }
# A refusal by a policy drops the packets, so wget times out; any other failure (the server not listening yet, an exec
# error) is not a refusal.
# (busybox's wget says "download timed out"; with pipefail a grep in a pipe would see exec's exit code, so no pipe.)
refused() {
    local answer
    answer="$(k -n "$ns" exec check-client -- wget -q -O - -T 3 "http://$server_ip:8080/" 2>&1 || true)"
    [[ "$answer" == *"timed out"* ]]
}
# The server answers inside its own pod, where no policy applies, so a timeout below is the policy and not the server.
for _ in $(seq 1 10); do
    [ "$(k -n "$ns" exec check-server -- wget -q -O - -T 2 http://127.0.0.1:8080/ 2> /dev/null)" = ok ] && break
    sleep 1
done
[ "$(k -n "$ns" exec check-server -- wget -q -O - -T 2 http://127.0.0.1:8080/ 2> /dev/null)" = ok ] \
    || fail "check-server does not answer on its own port"
# kindnet enforces policies with kube-network-policies, which sends to its policy check only the packets of pod
# addresses in the nftables set podips-v4, and rewrites that set at most once a second. A pod's address joins the set
# a moment after the pod is Ready (measured on the Mac: 0.25 to 0.97 s after the pod got its address, 0.07 to 0.80 s
# after it was Ready; ADR 0028), and until then its connections pass. So the check waits up to policy_deadline
# seconds for the first refusal, and fails if the pod is still reachable then; with no default-deny policy at all it is
# never refused, and fails.
policy_deadline=30
denied=no
passed=0
for _ in $(seq 1 "$policy_deadline"); do
    if refused; then denied=yes; break; fi
    passed=$((passed + 1))
    sleep 1
done
[ "$denied" = yes ] || fail "check-client still reached check-server under default-deny after ${policy_deadline} s"
echo "denied: check-client cannot reach $server_ip:8080 (connections that passed first: $passed)"

# Does a kubectl port-forward to the denied pod connect? The plan's call 1 asks; this prints the answer, and ADR 0028
# records the one measured on kind.
k -n "$ns" port-forward pod/check-server 18080:8080 > /dev/null 2>&1 &
port_forward_pid=$!
forwarded=no
for _ in $(seq 1 20); do
    if curl --silent --max-time 2 http://127.0.0.1:18080/ | grep -q ok; then forwarded=yes; break; fi
    sleep 0.5
done
kill "$port_forward_pid" 2> /dev/null || true
wait "$port_forward_pid" 2> /dev/null || true
port_forward_pid=""
echo "kubectl port-forward to the denied pod connects: $forwarded"

k apply -f - > /dev/null <<EOF
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata: { name: check-allow-client, namespace: $ns }
spec:
  podSelector: { matchLabels: { app: check-server } }
  policyTypes: [Ingress]
  ingress:
    - from: [ { podSelector: { matchLabels: { app: check-client } } } ]
      ports: [ { port: 8080 } ]
EOF
allowed=no
for _ in $(seq 1 "$policy_deadline"); do
    if [ "$(reach)" = ok ]; then allowed=yes; break; fi
    sleep 1
done
[ "$allowed" = yes ] || fail "check-client still cannot reach check-server ${policy_deadline} s after the allow rule"
echo "allowed: check-client reaches check-server after the allow rule"
echo "every check passed"
