#!/usr/bin/env bash
# Runs a load test from tests/load/ with k6 in a container on the host's network, through the front door at
# https://localhost:8443 as a browser comes in, and exits with k6's code (99: a threshold failed).
#
# Usage: deploy/kind/k6-front-door.sh [--summary <file>] <script> [-e NAME=value …]
#        e.g. deploy/kind/k6-front-door.sh last-copy.js -e LATENCY_BOUNDS=steady -e P99_MS=3500
#        (needs the cluster up with --values load, as deploy/kind/k6.sh does; needs Docker, kubectl, jq and ruby)
#        With --summary, k6 also writes its end-of-test summary to <file> as JSON (k6's --summary-export), from which
#        CI's report_latency (tests/load/lib.sh) reads the burst's p99.
#
# The same test as k6.sh runs in the Job k6, from another place. The environment is the Job's (deploy/kind/k6-job.yaml),
# so the buyers and the rates are the same, but not the Job's own STEADY_VUS: here the steady load's VUs follow P99_MS,
# which CI passes here only (k6_front_door_env in lib.sh). Its Secret's values (the Keycloak admin) come from the
# cluster. Only the addresses change to the ones the runner reaches: the gateway through the front door, Keycloak
# through the Gateway on 8180, FakePay on its node port 8105 (deploy/kind/README.md, "Reach it"). kind's latency gate runs here (the
# steady load's bound; the burst's p99 is measured, not gated), because on GitHub's AWS-hosted runners the pod network
# between the gateway and the Job's pod stalls for about a minute in the burst (ADR 0036).
#
# The Job's environment goes in as the container's environment, and the addresses and the options given here as k6's -e
# options: k6 reads the container's environment as __ENV, a -e option wins over it, and the last -e of a name wins
# (measured with grafana/k6:2.4.0). k6 checks the front door's certificate against the cluster's CA through
# SSL_CERT_FILE, as start_load does in lib.sh. No quota is involved: k6 runs on the runner, outside newstore.
set -euo pipefail

# shellcheck source-path=SCRIPTDIR source=lib.sh
. "$(dirname "$0")/lib.sh"

summary=""
if [ "${1:-}" = --summary ] && [ $# -ge 2 ]; then
    summary="$2"
    shift 2
fi
if [ $# -lt 1 ]; then
    echo "usage: $0 [--summary <file>] <script> [-e NAME=value …]" >&2
    exit 2
fi
script="$1"
shift
if [ ! -f "$repo_root/tests/load/$script" ]; then
    echo "no tests/load/$script" >&2
    exit 2
fi

work="$(mktemp -d)"
container=newstore-front-door-k6
cleanup() {
    docker rm -f "$container" > /dev/null 2>&1 || true
    rm -rf "$work"
}
trap cleanup EXIT

front_door_ca "$work"
# Where k6 writes its summary: the image's user (k6, uid 12345) must be able to write there.
mkdir "$work/out"
chmod 777 "$work/out"
[ -z "$summary" ] || rm -f "$summary"

# The Job's own values but its VU count (k6_front_door_env), then its Secret's: exported, and named to docker without a value,
# so no secret is on a command line.
container_env=()
while IFS= read -r line; do
    container_env+=(-e "$line")
done < <(k6_front_door_env)
while read -r name secret key; do
    value="$(k -n newstore get secret "$secret" -o json | jq -r --arg key "$key" '.data[$key] // empty | @base64d')"
    [ -n "$value" ] || { echo "no key $key in the Secret $secret of newstore: install with deploy/kind/up.sh --values load" >&2; exit 1; }
    export "$name=$value"
    container_env+=(-e "$name")
done < <(k6_job_json | jq -r '.spec.template.spec.containers[0].env[]
    | select(.valueFrom.secretKeyRef) | "\(.name) \(.valueFrom.secretKeyRef.name) \(.valueFrom.secretKeyRef.key)"')

docker pull --quiet "$K6_IMAGE" > /dev/null
docker rm -f "$container" > /dev/null 2>&1 || true
echo "k6 runs $script with $K6_IMAGE on the runner, through https://localhost:8443"
code=0
docker run --rm --name "$container" --network host \
    -v "$repo_root/tests/load:/scripts:ro" -v "$work:/ca:ro" -v "$work/out:/out" -e SSL_CERT_FILE=/ca/ca.crt \
    "${container_env[@]}" "$K6_IMAGE" run --no-color '--summary-trend-stats=med,p(95),p(99),max' \
    --summary-export=/out/summary.json \
    -e BASE_URL=https://localhost:8443 -e KEYCLOAK_URL=http://localhost:8180 -e FAKEPAY_URL=http://localhost:8105 \
    "$@" "/scripts/$script" || code=$?
echo "k6 exited with $code"
if [ -n "$summary" ]; then
    cp "$work/out/summary.json" "$summary" 2> /dev/null || echo "k6 wrote no summary" >&2
fi
exit "$code"
