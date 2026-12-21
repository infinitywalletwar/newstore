#!/usr/bin/env bash
# Runs a load test from tests/load/ as the Job k6 in newstore, follows its log and exits with the Job's result.
#
# Usage: deploy/kind/k6.sh <script> [-e NAME=value …]   e.g. deploy/kind/k6.sh last-copy.js -e P99_MS=5000
#        (needs the cluster up with --values load: the gateway admits the Job, Inventory's TTL is 30 s, FakePay's test
#        endpoint is on, and the Secret k6-keycloak-admin exists; needs kubectl, jq and ruby)
#
# The Job starts only when every autoscaler of newstore is at its minimum (up to 420 s of waiting): its 512 MiB comes
# from the quota headroom that the autoscalers' extra copies also use (ADR 0035).
#
# The scripts reach the Job as the ConfigMap k6-scripts, made from tests/load/*.js on every run. The Job is
# deploy/kind/k6-job.yaml with the image K6_IMAGE and the args run, the script and the options given here; k6 passes a
# -e option to the script as __ENV, over the Job's own environment. A previous Job k6 is deleted first.
set -euo pipefail

# shellcheck source=lib.sh
. "$(dirname "$0")/lib.sh"

if [ $# -lt 1 ]; then
    echo "usage: $0 <script> [-e NAME=value …]" >&2
    exit 2
fi
script="$1"
shift
if [ ! -f "$repo_root/tests/load/$script" ]; then
    echo "no tests/load/$script" >&2
    exit 2
fi
k -n newstore get secret k6-keycloak-admin > /dev/null \
    || { echo "no Secret k6-keycloak-admin in newstore: install with deploy/kind/up.sh --values load" >&2; exit 1; }

from_files=()
for file in "$repo_root"/tests/load/*.js; do
    from_files+=("--from-file=$file")
done
k -n newstore create configmap k6-scripts "${from_files[@]}" --dry-run=client -o yaml | k apply -f - > /dev/null

k -n newstore delete job k6 --ignore-not-found --wait=true > /dev/null
# The Job asks for 512 MiB of newstore's 1,248 MiB of headroom, and an autoscaler's extra copies take from the same
# headroom: with the four HTTP services at 3, the quota refused the Job's pod (run 50060905130). So it starts only when
# every autoscaler is back at its minimum (ADR 0035).
wait_for_autoscalers_at_minimum 420 \
    || { echo "the Job k6 needs 512 MiB of newstore's quota, which the autoscalers' extra copies still hold" >&2; exit 1; }
# k6-job.yaml to JSON (the Mac has no yq; Ruby reads YAML, as the chart checks do), then the image and the args.
args="$(jq -cn --arg script "/scripts/$script" '["run", "--summary-trend-stats=med,p(95),p(99),max", $script] + $ARGS.positional' --args -- "$@")"
# shellcheck disable=SC2016 # $stdin is Ruby's
ruby -ryaml -rjson -e 'puts JSON.generate(YAML.safe_load($stdin.read))' < "$kind_dir/k6-job.yaml" \
    | jq --arg image "$K6_IMAGE" --argjson args "$args" '.spec.template.spec.containers[0] |= (.image = $image | .args = $args)' \
    | k apply -f - > /dev/null
echo "the Job k6 runs $script with $K6_IMAGE"

# The log can be followed once the pod has left Pending (the image may still be pulling).
for _ in $(seq 1 90); do
    phase="$(k -n newstore get pods -l batch.kubernetes.io/job-name=k6 -o jsonpath='{.items[0].status.phase}' 2> /dev/null || true)"
    case "$phase" in Running | Succeeded | Failed) break ;; esac
    sleep 2
done
k -n newstore logs -f job/k6 || true

# The Job's result: Complete or Failed (backoffLimit 0, so the first failure is the last).
for _ in $(seq 1 60); do
    result="$(k -n newstore get job k6 -o json | jq -r '[.status.conditions[]? | select(.status == "True") | .type]
        | if index("Complete") then "Complete" elif index("Failed") then "Failed" else "" end')"
    [ -n "$result" ] && break
    sleep 2
done
case "$result" in
    Complete) echo "the Job k6 completed" ;;
    Failed) echo "the Job k6 failed: $(k -n newstore get job k6 -o jsonpath='{.status.conditions[?(@.type=="Failed")].message}')" >&2; exit 1 ;;
    *) echo "the Job k6 has no result after its log ended" >&2; exit 1 ;;
esac
