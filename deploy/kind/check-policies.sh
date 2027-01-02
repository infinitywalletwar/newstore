#!/usr/bin/env bash
# Proves every path of deploy/kind/paths.txt from inside the cluster: for each line a throwaway pod with the caller's
# labels, in the caller's namespace, tries the callee's port. An allow line must connect and a deny line must not
# (Decision 17: every path is named, and the policies refuse the rest). A port-forward would pass any policy (ADR 0028),
# so the check runs from pods. CI's kind-smoke runs it after up.sh.
#
# Usage: deploy/kind/check-policies.sh [--values load|e2e]
#        --values: the values up.sh installed. The lines whose caller is newstore/k6 run only with load: the gateway
#        admits the Job k6 only under the load test's values.
#
# A caller's labels come from the cluster: the pod template of the Deployment, StatefulSet or Job of that name, or else
# a running pod labelled app.kubernetes.io/name=<name> (the Envoy proxies, whose Deployment Envoy Gateway names). The
# labels a controller adds to its own pods (pod-template-hash, the Job's uid and name, a StatefulSet's pod name) are
# dropped, so no ReplicaSet, StatefulSet or Job takes the throwaway pod as its own. Three callers are made up here
# (paths.txt's header). Each pod also carries newstore/check=policies, which no policy reads, and a readiness probe
# that always fails: a pod that is never ready receives no traffic from a Service that selects its labels.
#
# The pods start in batches of 32, once every autoscaler of newstore is at its minimum (they share its quota, below).
# Each pod of a batch is read and the batch's pods are removed before the next batch starts; the script prints one
# table and removes its pods, also when it fails.
set -euo pipefail

# shellcheck source=lib.sh
. "$(dirname "$0")/lib.sh"

values=""
while [ $# -gt 0 ]; do
    case "$1" in
        --values) values="${2:-}"; shift 2 ;;
        *) echo "unknown argument: $1" >&2; exit 2 ;;
    esac
done
case "$values" in "" | load | e2e) ;; *) echo "--values takes load or e2e, not '$values'" >&2; exit 2 ;; esac

work="$(mktemp -d)"
marker=newstore/check=policies
cleanup() {
    k delete pods -A -l "$marker" --ignore-not-found --wait=false > /dev/null 2>&1 || true
    rm -rf "$work"
}
trap cleanup EXIT

# The labels of a caller as one JSON object: $1 namespace, $2 name.
labels_of() {
    local ns="$1" name="$2" kind labels
    case "$name" in
        stranger) echo '{}'; return ;;
        k6) [ "$ns" = newstore ] && { echo '{"batch.kubernetes.io/job-name":"k6"}'; return; } ;;
    esac
    if [[ "$name" =~ ^(.+)-without-(.+-client)$ ]]; then
        labels_of "$ns" "${BASH_REMATCH[1]}" | jq -c --arg label "newstore/${BASH_REMATCH[2]}" 'del(.[$label])'
        return
    fi
    for kind in deployment statefulset job; do
        if labels="$(k -n "$ns" get "$kind" "$name" -o json 2> /dev/null | jq -c '.spec.template.metadata.labels // empty')" \
            && [ -n "$labels" ]; then
            break
        fi
        labels=""
    done
    if [ -z "$labels" ]; then
        labels="$(k -n "$ns" get pods -l "app.kubernetes.io/name=$name,!newstore/check" \
            --field-selector=status.phase=Running -o json | jq -c '.items[0].metadata.labels // empty')"
    fi
    if [ -z "$labels" ]; then
        echo "no Deployment, StatefulSet, Job or running pod named $name in $ns" >&2
        return 1
    fi
    jq -c 'del(.["pod-template-hash"], .["controller-revision-hash"], .["statefulset.kubernetes.io/pod-name"],
        .["apps.kubernetes.io/pod-index"], .["batch.kubernetes.io/controller-uid"], .["controller-uid"],
        .["batch.kubernetes.io/job-name"], .["job-name"])' <<< "$labels"
}

# Starts the pod for one line: $1 pod name, $2 namespace, $3 labels (JSON), $4 host, $5 port. Its log's last line is
# CONNECTED or REFUSED. Four tries, 2 s apart: kindnet may take a moment to admit a pod that has just started
# (check-data.sh), so a first refusal of an allowed caller is not yet an answer; a refused caller fails all four.
start_probe() {
    local name="$1" ns="$2" labels="$3" host="$4" port="$5"
    labels="$(jq -c '. + { "newstore/check": "policies" }' <<< "$labels")"
    k apply -f - > /dev/null <<EOF
{ "apiVersion": "v1", "kind": "Pod",
  "metadata": { "name": "$name", "namespace": "$ns", "labels": $labels },
  "spec": { "restartPolicy": "Never", "automountServiceAccountToken": false, "enableServiceLinks": false,
    "securityContext": { "runAsNonRoot": true, "runAsUser": 65534, "seccompProfile": { "type": "RuntimeDefault" } },
    "containers": [ { "name": "main", "image": "$BUSYBOX_IMAGE",
      "command": [ "sh", "-c", "for try in 1 2 3 4; do nc -w 3 \"\$0\" \"\$1\" < /dev/null && { echo CONNECTED; exit 0; }; sleep 2; done; echo REFUSED", "$host", "$port" ],
      "readinessProbe": { "exec": { "command": ["false"] }, "periodSeconds": 10 },
      "resources": { "requests": { "cpu": "10m", "memory": "16Mi" }, "limits": { "memory": "32Mi" } },
      "securityContext": { "allowPrivilegeEscalation": false, "capabilities": { "drop": ["ALL"] } } } ] } }
EOF
}

# A pod left by an earlier run would keep its old spec, so they go first.
k delete pods -A -l "$marker" --ignore-not-found --wait=true > /dev/null

# Read every line first, so a caller that cannot be found fails before any pod starts.
n=0
: > "$work/lines.txt"
while read -r caller callee verdict; do
    case "$caller" in "" | \#*) continue ;; esac
    case "$verdict" in allow | deny) ;; *) echo "paths.txt: '$caller $callee $verdict' must end in allow or deny" >&2; exit 1 ;; esac
    if [ "$caller" = newstore/k6 ] && [ "$values" != load ]; then
        echo "skip - - $callee $verdict $caller" >> "$work/lines.txt"
        continue
    fi
    n=$((n + 1))
    labels="$(labels_of "${caller%%/*}" "${caller#*/}")"
    echo "check-path-$n ${caller%%/*} $labels $callee $verdict $caller" >> "$work/lines.txt"
done < "$kind_dir/paths.txt"

# Each probe asks 16 MiB of requests, and all 67 of newstore's at once ask 1,072 MiB. With Community's copy newstore's
# quota kept 1,024 free at rest and would have refused the 65th, and the workers were 119 short (953 MiB left, ADR
# 0039's note of 2027-01-02). So they start in batches of at most 32 (512 MiB): every line is still probed, and a
# batch's pods are deleted before the next starts. Since media-worker's request went from 512 to 256 MiB the quota
# keeps 1,120 free at rest (5,120 less 4,000, check-budget.sh): all 67 at once would leave 48 MiB of it, less than one
# extra copy, and a batch leaves 608. An autoscaler's extra copy takes 256 or 320 MiB of the same headroom: with orders
# at 3 the quota refused a probe (run 50868801686). An HPA can add a copy for a service's start alone, with no load, and
# keeps it for its 300 s window. So the probes start only when every autoscaler is back at its minimum, as k6.sh's Job
# does (ADR 0035).
batch_size=32
wait_for_autoscalers_at_minimum 420 \
    || { echo "the probes need room in newstore's quota, which the autoscalers' extra copies still hold" >&2; exit 1; }

# batch-aa, batch-ab, … in the order of paths.txt; a skipped line takes a place in a batch but starts no pod.
split -l "$batch_size" "$work/lines.txt" "$work/batch-"
failures=0
printf '%-44s %-36s %-6s %s\n' CALLER CALLEE WANTED GOT
for batch in "$work"/batch-*; do
    while read -r pod ns labels callee verdict caller; do
        [ "$pod" = skip ] && continue
        start_probe "$pod" "$ns" "$labels" "${callee%:*}" "${callee##*:}"
    done < "$batch"
    while read -r pod ns labels callee verdict caller; do
        if [ "$pod" = skip ]; then
            printf '%-44s %-36s %-6s %s\n' "$caller" "$callee" "$verdict" "skipped: the Job k6 runs only with --values load"
            continue
        fi
        answer="NO ANSWER"
        if k -n "$ns" wait --for=jsonpath='{.status.phase}'=Succeeded "pod/$pod" --timeout=120s > /dev/null 2>&1; then
            answer="$(k -n "$ns" logs "$pod" | tail -n 1)"
        fi
        case "$verdict:$answer" in
            allow:CONNECTED | deny:REFUSED) result="$answer" ;;
            *) result="$answer  <- FAIL"; failures=$((failures + 1)) ;;
        esac
        printf '%-44s %-36s %-6s %s\n' "$caller" "$callee" "$verdict" "$result"
    done < "$batch"
    # The batch's requests go back to the quota and the workers before the next batch starts.
    k delete pods -A -l "$marker" --ignore-not-found --wait=true > /dev/null
done

if [ "$failures" -gt 0 ]; then
    echo "$failures path(s) did not behave as paths.txt says" >&2
    exit 1
fi
echo "every path behaves as paths.txt says"
