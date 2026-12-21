#!/usr/bin/env bash
# Checks what tests/load/last-copy.js gates on in each place it runs, from the options k6 itself reads (k6 inspect, in
# the pinned image K6_IMAGE): no stack and no cluster. CI's charts job runs it.
#
#   - Compose and the Mac (the script's defaults): the correctness thresholds and the latency bounds.
#   - kind's Job k6, with the environment of deploy/kind/k6-job.yaml: the correctness thresholds only. kind's latency
#     gate runs from k6 on the runner through the front door instead (deploy/kind/k6-front-door.sh, ADR 0036).
#   - LATENCY_BOUNDS=on with CI's bounds, as kind's front-door run passes them: the latency bounds come back, with the
#     numbers given.
#
# The correctness thresholds are the same everywhere; only sold_out follows the number of buyers (all but the 10 winners).
# A value of LATENCY_BOUNDS other than on or off must stop the script, not run it without its bounds.
#
# Whether the Job blocks kind-smoke (deploy/kind/lib.sh, runner_cloud and job_blocks): it does everywhere but on a
# runner whose set-up information says "Cloud: AWS" (the owner, 2026-12-21; #261). A runner whose cloud is Azure, is
# unknown or cannot be read blocks: the rule fails closed. Checked on set-up files written here, as the runner's are.
#
# Usage: tests/load/check-thresholds.sh   (needs Docker, jq and ruby)
set -euo pipefail

# shellcheck source-path=SCRIPTDIR source=../../deploy/kind/lib.sh
. "$(dirname "$0")/../../deploy/kind/lib.sh"

failures=0
fail() { echo "FAIL $*" >&2; failures=$((failures + 1)); }

# The thresholds k6 reads from last-copy.js with these -e options, as one JSON object.
thresholds() {
    docker run --rm -v "$repo_root/tests/load:/scripts:ro" "$K6_IMAGE" inspect "$@" /scripts/last-copy.js | jq -c '.thresholds'
}

correctness='["checks","copies_confirmed","http_req_duration{name:fakepay-pay}","http_req_duration{name:login}",
  "http_req_duration{name:pay}","http_req_duration{name:poll}","http_req_failed","server_errors","sold_out","steady_vu_turns"]'
latency='["dropped_iterations","http_req_duration{name:reserve-steady}","http_req_duration{name:reserve}"]'

# $1 what, $2 the thresholds, $3 the names it must have (JSON array): exactly those.
expect_names() {
    local got
    got="$(jq -c 'keys' <<< "$2")"
    if [ "$got" = "$(jq -c 'sort' <<< "$3")" ]; then
        echo "ok   $1: $(jq -r 'join(", ")' <<< "$got")"
    else
        fail "$1: thresholds $got, wanted $(jq -c 'sort' <<< "$3")"
    fi
}
# $1 what, $2 the thresholds, $3 the name, $4 the expression it must have.
expect_value() {
    local got
    got="$(jq -r --arg n "$3" '.[$n] // [] | join(" ")' <<< "$2")"
    if [ "$got" = "$4" ]; then echo "ok   $1: $3 $got"; else fail "$1: $3 is '$got', wanted '$4'"; fi
}

docker pull --quiet "$K6_IMAGE" > /dev/null

echo "== Compose and the Mac: the script's defaults"
defaults="$(thresholds)"
expect_names "defaults" "$defaults" "$(jq -cn --argjson a "$correctness" --argjson b "$latency" '$a + $b')"
expect_value "defaults" "$defaults" sold_out "count==990"
expect_value "defaults" "$defaults" "http_req_duration{name:reserve}" "p(99)<3000"
expect_value "defaults" "$defaults" "http_req_duration{name:reserve-steady}" "p(99)<1000"
expect_value "defaults" "$defaults" dropped_iterations "count==0"

echo "== kind's Job k6: deploy/kind/k6-job.yaml's environment"
job_env=()
while IFS= read -r line; do job_env+=(-e "$line"); done < <(k6_job_env)
job="$(thresholds "${job_env[@]}")"
expect_names "the Job" "$job" "$correctness"
buyers="$(k6_job_env | awk -F= '$1 == "BUYERS" { print $2 }')"
expect_value "the Job" "$job" sold_out "count==$((buyers - 10))"
# Every correctness threshold but sold_out is the defaults' own expression.
if [ "$(jq -c 'del(.sold_out)' <<< "$job")" = "$(jq -c --argjson l "$latency" 'del(.sold_out) | delpaths($l | map([.]))' <<< "$defaults")" ]; then
    echo "ok   the Job: every other correctness threshold is the defaults' own"
else
    fail "the Job: a correctness threshold differs from the defaults'"
fi

echo "== kind's front door: the Job's environment with LATENCY_BOUNDS=on and CI's bounds"
door="$(thresholds "${job_env[@]}" -e LATENCY_BOUNDS=on -e P99_MS=3500 -e BURST_P99_MS=8000)"
expect_names "the front door" "$door" "$(jq -cn --argjson a "$correctness" --argjson b "$latency" '$a + $b')"
expect_value "the front door" "$door" "http_req_duration{name:reserve}" "p(99)<8000"
expect_value "the front door" "$door" "http_req_duration{name:reserve-steady}" "p(99)<3500"
expect_value "the front door" "$door" dropped_iterations "count==0"

echo "== a value of LATENCY_BOUNDS that is neither on nor off"
if thresholds -e LATENCY_BOUNDS=of > /dev/null 2>&1; then
    fail "LATENCY_BOUNDS=of: k6 read the script; it must refuse it"
else
    echo "ok   LATENCY_BOUNDS=of: the script refuses it"
fi

echo "== whether the Job blocks kind-smoke, by the runner's cloud"
setup="$(mktemp -d)"
trap 'rm -rf "$setup"' EXIT
# The runner prints each group of its .setup_info in the job log's set-up step; the cloud is a line of one group's detail.
setup_info() { # <file> <cloud line, or nothing>
    jq -n --arg detail "$(printf 'Hosted Compute Agent\nVersion: 20261111.635\nRegion: somewhere\n%s' "$2")" \
        '[{ group: "Runner Image Provisioner", detail: $detail }, { group: "Operating System", detail: "Ubuntu\n24.04.5\nLTS" }]' > "$1"
}
setup_info "$setup/aws.json" "Cloud: AWS"
setup_info "$setup/azure.json" "Cloud: Azure"
setup_info "$setup/other.json" "Cloud: Elsewhere"
setup_info "$setup/none.json" ""
echo 'not json' > "$setup/broken.json"
# <file> <the cloud it must read> <blocks or does not block>
expect_cloud() {
    local cloud verdict=blocks
    cloud="$(runner_cloud "$1")"
    job_blocks "$cloud" || verdict="does not block"
    if [ "$cloud" = "$2" ] && [ "$verdict" = "$3" ]; then
        echo "ok   $(basename "$1"): cloud '${cloud}', the Job $verdict"
    else
        fail "$(basename "$1"): cloud '$cloud' (wanted '$2'), the Job $verdict (wanted: $3)"
    fi
}
expect_cloud "$setup/aws.json" AWS "does not block"
expect_cloud "$setup/azure.json" Azure blocks
expect_cloud "$setup/other.json" Elsewhere blocks
expect_cloud "$setup/none.json" "" blocks
expect_cloud "$setup/broken.json" "" blocks
expect_cloud "$setup/missing.json" "" blocks

if [ "$failures" -gt 0 ]; then
    echo "$failures check(s) failed" >&2
    exit 1
fi
echo "last-copy.js gates as each place needs"
