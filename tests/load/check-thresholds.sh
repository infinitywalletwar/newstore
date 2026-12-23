#!/usr/bin/env bash
# Checks what tests/load/last-copy.js gates on in each place it runs, from the options k6 itself reads (k6 inspect, in
# the pinned image K6_IMAGE): no stack and no cluster. CI's charts job runs it.
#
#   - Compose and the Mac (the script's defaults): the full load (1,000 buyers, 300 buys a second), the correctness
#     thresholds and the latency bounds. compose-smoke's bounds (P99_MS=3500, BURST_P99_MS=8000) keep all three, the
#     burst's p99 among them.
#   - kind's Job k6, with the environment of deploy/kind/k6-job.yaml: kind's load (250 buyers, 100 buys a second) and
#     the correctness thresholds only. kind's latency gate runs from k6 on the runner through the front door instead
#     (deploy/kind/k6-front-door.sh, ADR 0036).
#   - LATENCY_BOUNDS=steady with CI's steady bound, as kind's front-door run passes it: the same load; the steady load's
#     p99 and dropped_iterations gate, and the burst's reserves keep a threshold that cannot fail, p(99)>=0, so k6 still
#     measures their p99, which CI prints against 8 s (the owner, 2026-12-23; ADR 0036).
#
# The correctness thresholds are the same everywhere; only sold_out follows the number of buyers (all but the 10 winners:
# 990 by default, 240 on kind).
# The steady load's VUs follow its rate and its bound P99_MS: the rate times the bound, plus 1 % of its arrivals and one
# (last-copy.js, STEADY_VUS).
# A value of LATENCY_BOUNDS other than on, steady or off must stop the script, not run it without its bounds.
#
# Whether the Job blocks kind-smoke (deploy/kind/lib.sh, runner_cloud and job_blocks): it does everywhere but on a
# runner whose set-up information says "Cloud: AWS" (the owner, 2026-12-21; #261). A runner whose cloud is Azure, is
# unknown or cannot be read blocks: the rule fails closed. Checked on set-up files written here, as the runner's are.
#
# And report_burst_p99 (lib.sh), with which kind-smoke prints the burst's p99 against its bound of 8 s: a warning that
# names the runner's cloud and CPU when it is at or over, a warning when the summary cannot be read, and never a
# failure. Checked on summary exports written here, in k6's format.
#
# And apply_within_quota (deploy/kind/lib.sh), with which kind-smoke's check pods wait out newstore's quota: a pod that
# the quota refuses is tried again until a bound, any other error fails at once. Checked against a stand-in for kubectl.
#
# And how the autoscalers' proof judges Delivery's lag trigger (lib.sh, lag_wants and wait_for_lag_to_want): the copies
# KEDA's kafka metric alone asks for, from the HPA's own status, whichever trigger moved first; a proof whose lag never
# asks for 3 fails at its bound even when CPU brought the third copy. Checked on HPA objects written here.
#
# Usage: tests/load/check-thresholds.sh   (needs Docker, jq and ruby)
set -euo pipefail

# shellcheck source-path=SCRIPTDIR source=../../deploy/kind/lib.sh
. "$(dirname "$0")/../../deploy/kind/lib.sh"

failures=0
fail() { echo "FAIL $*" >&2; failures=$((failures + 1)); }

# The options k6 reads from last-copy.js with these -e options, as one JSON object.
options() {
    docker run --rm -v "$repo_root/tests/load:/scripts:ro" "$K6_IMAGE" inspect "$@" /scripts/last-copy.js
}
# Their thresholds, as one JSON object.
thresholds() { options "$@" | jq -c '.thresholds'; }
# Their load: the burst's buyers (the VUs of last_copy) and the steady load's top rate a second.
load() { options "$@" | jq -r '"\(.scenarios.last_copy.vus) buyers, \(.scenarios.steady.stages[-1].target) a second"'; }
# The steady load's VUs: preallocated and the most it may have.
vus() { options "$@" | jq -r '"\(.scenarios.steady.preAllocatedVUs) preallocated, at most \(.scenarios.steady.maxVUs)"'; }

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
# $1 what, $2 the load it runs (load's output), $3 the load it must run.
expect_load() {
    if [ "$2" = "$3" ]; then echo "ok   $1: $2"; else fail "$1: runs $2, wanted $3"; fi
}
# $1 what, $2 the steady load's VUs (vus's output), $3 the VUs it must have.
expect_vus() {
    if [ "$2" = "$3" ]; then echo "ok   $1: steady VUs $2"; else fail "$1: steady VUs $2, wanted $3"; fi
}

docker pull --quiet "$K6_IMAGE" > /dev/null

echo "== Compose and the Mac: the script's defaults"
expect_load "defaults" "$(load)" "1000 buyers, 300 a second"
# 300 a second for P99_MS's 1 s, plus 1 % of the 5,325 arrivals and one: 300 + 54 + 1.
expect_vus "defaults" "$(vus)" "355 preallocated, at most 355"
defaults="$(thresholds)"
expect_names "defaults" "$defaults" "$(jq -cn --argjson a "$correctness" --argjson b "$latency" '$a + $b')"
expect_value "defaults" "$defaults" sold_out "count==990"
expect_value "defaults" "$defaults" "http_req_duration{name:reserve}" "p(99)<3000"
expect_value "defaults" "$defaults" "http_req_duration{name:reserve-steady}" "p(99)<1000"
expect_value "defaults" "$defaults" dropped_iterations "count==0"

echo "== compose-smoke: the defaults with CI's bounds"
compose_options=(-e P99_MS=3500 -e BURST_P99_MS=8000)
expect_load "compose-smoke" "$(load "${compose_options[@]}")" "1000 buyers, 300 a second"
# 300 a second for 3.5 s, plus 1 % of the 5,325 arrivals and one: 1,050 + 54 + 1 (#102).
expect_vus "compose-smoke" "$(vus "${compose_options[@]}")" "1105 preallocated, at most 1105"
compose="$(thresholds "${compose_options[@]}")"
expect_names "compose-smoke" "$compose" "$(jq -cn --argjson a "$correctness" --argjson b "$latency" '$a + $b')"
# Compose keeps gating the burst's latency under the full load (the owner, 2026-12-23).
expect_value "compose-smoke" "$compose" "http_req_duration{name:reserve}" "p(99)<8000"
expect_value "compose-smoke" "$compose" "http_req_duration{name:reserve-steady}" "p(99)<3500"
expect_value "compose-smoke" "$compose" dropped_iterations "count==0"

echo "== kind's Job k6: deploy/kind/k6-job.yaml's environment"
job_env=()
while IFS= read -r line; do job_env+=(-e "$line"); done < <(k6_job_env)
# kind's burst is 250 buyers and its steady load 100 buys a second (the owner, 2026-12-23; ADR 0036).
expect_load "the Job" "$(load "${job_env[@]}")" "250 buyers, 100 a second"
# No bound gates here, and P99_MS keeps its default of 1 s: 100 + 1 % of the 1,825 arrivals (19) + 1.
expect_vus "the Job" "$(vus "${job_env[@]}")" "120 preallocated, at most 120"
job="$(thresholds "${job_env[@]}")"
expect_names "the Job" "$job" "$correctness"
expect_value "the Job" "$job" sold_out "count==240"
# Every correctness threshold but sold_out is the defaults' own expression.
if [ "$(jq -c 'del(.sold_out)' <<< "$job")" = "$(jq -c --argjson l "$latency" 'del(.sold_out) | delpaths($l | map([.]))' <<< "$defaults")" ]; then
    echo "ok   the Job: every other correctness threshold is the defaults' own"
else
    fail "the Job: a correctness threshold differs from the defaults'"
fi

echo "== kind's front door: the Job's environment with LATENCY_BOUNDS=steady and CI's steady bound"
door_options=("${job_env[@]}" -e LATENCY_BOUNDS=steady -e P99_MS=3500)
expect_load "the front door" "$(load "${door_options[@]}")" "250 buyers, 100 a second"
# 100 a second for 3.5 s, plus 1 % of the 1,825 arrivals and one: 350 + 19 + 1.
expect_vus "the front door" "$(vus "${door_options[@]}")" "370 preallocated, at most 370"
door="$(thresholds "${door_options[@]}")"
expect_names "the front door" "$door" "$(jq -cn --argjson a "$correctness" --argjson b "$latency" '$a + $b')"
expect_value "the front door" "$door" sold_out "count==240"
expect_value "the front door" "$door" "http_req_duration{name:reserve-steady}" "p(99)<3500"
expect_value "the front door" "$door" dropped_iterations "count==0"
# On kind the burst's p99 is measured, not gated (the owner, 2026-12-23): a threshold that cannot fail keeps its metric.
expect_value "the front door" "$door" "http_req_duration{name:reserve}" "p(99)>=0"
if [ "$(jq -c --argjson l "$latency" 'del(.sold_out) | delpaths($l | map([.]))' <<< "$door")" = "$(jq -c --argjson l "$latency" 'del(.sold_out) | delpaths($l | map([.]))' <<< "$defaults")" ]; then
    echo "ok   the front door: every other correctness threshold is the defaults' own"
else
    fail "the front door: a correctness threshold differs from the defaults'"
fi

echo "== a value of LATENCY_BOUNDS that is neither on, steady nor off"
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

echo "== report_burst_p99: kind's burst p99 against its bound, a warning when over, never a failure"
# A summary as k6 --summary-export writes it: each Trend's statistics, in milliseconds, under .metrics[<name>]
# (grafana/k6:2.4.0, seen in this pull request's first CI run).
summary_export() { # <file> <the burst's reserve p99 in ms>
    jq -n --argjson p "$2" '{ root_group: {}, metrics: { "http_req_duration{name:reserve}":
        { med: 1, "p(95)": 2, "p(99)": $p, max: 9000, thresholds: { "p(99)>=0": false } } } }' > "$1"
}
summary_export "$setup/under.json" 2460.37
summary_export "$setup/over.json" 8520.44
summary_export "$setup/at.json" 8000
echo '{"root_group": {}, "metrics": {}}' > "$setup/no-burst.json"
# <what> <summary file> <a line it must print> <a warning it must print, or none>
expect_report() {
    local code=0
    report_burst_p99 "$2" 8000 Azure "AMD EPYC 7763 64-Core Processor" > "$setup/out.txt" 2>&1 || code=$?
    if [ "$code" -ne 0 ]; then
        fail "$1: report_burst_p99 returned $code; it never fails, k6's exit code gates"
    elif ! grep -qF "$3" "$setup/out.txt"; then
        fail "$1: no line with '$3'; its output: $(tr '\n' ' ' < "$setup/out.txt")"
    elif [ "$4" = none ] && grep -q '^::warning' "$setup/out.txt"; then
        fail "$1: it warned: $(grep '^::warning' "$setup/out.txt")"
    elif [ "$4" != none ] && ! grep '^::warning' "$setup/out.txt" | grep -qF "$4"; then
        fail "$1: no warning with '$4'; its output: $(tr '\n' ' ' < "$setup/out.txt")"
    else
        echo "ok   $1: $(tr '\n' ' ' < "$setup/out.txt")"
    fi
}
expect_report "under the bound" "$setup/under.json" "the burst's reserve p99: 2460.4 ms, under its bound of 8000 ms" none
expect_report "over the bound" "$setup/over.json" "the burst's reserve p99: 8520.4 ms, at or over its bound of 8000 ms" \
    "8520.4 ms against BURST_P99_MS=8000 on a runner in Azure (AMD EPYC 7763 64-Core Processor)"
# k6's rule is p(99)<8000, so 8000 itself is over.
expect_report "at the bound" "$setup/at.json" "8000 ms, at or over its bound of 8000 ms" "8000 ms against BURST_P99_MS=8000"
expect_report "no burst in the summary" "$setup/no-burst.json" "could not be read" "could not be read"
expect_report "no summary at all" "$setup/missing.json" "could not be read" "could not be read"

echo "== apply_within_quota: a pod the quota refuses is tried again, until a bound"
# A stand-in for kubectl: refuses with the quota's message while the count in $setup/refusals is above 0, then accepts;
# with "other" in $setup/mode it fails with another error. It counts its calls in $setup/calls.
k() {
    local refusals
    cat > /dev/null
    echo $(( $(cat "$setup/calls") + 1 )) > "$setup/calls"
    if [ "$(cat "$setup/mode")" = other ]; then
        echo 'Error from server (Forbidden): pods "check-x" is forbidden: violates PodSecurity "restricted:latest"' >&2
        return 1
    fi
    refusals="$(cat "$setup/refusals")"
    if [ "$refusals" -gt 0 ]; then
        echo $((refusals - 1)) > "$setup/refusals"
        echo 'Error from server (Forbidden): error when creating "STDIN": pods "check-x" is forbidden: exceeded quota: memory, requested: requests.memory=128Mi, used: requests.memory=5Gi, limited: requests.memory=5Gi' >&2
        return 1
    fi
    echo "pod/check-x created"
}
# <what> <mode> <refusals> <bound in s> <wanted: applied or failed> <wanted kubectl calls, n or n+> [<text the output must hold>]
expect_apply() {
    local got=applied calls
    echo "$2" > "$setup/mode"; echo "$3" > "$setup/refusals"; echo 0 > "$setup/calls"
    apply_within_quota "$4" <<< '{"kind": "Pod"}' > "$setup/out.txt" 2>&1 || got=failed
    calls="$(cat "$setup/calls")"
    # "2+" means at least 2: a bound in seconds allows one call more or less, as the clock falls.
    if [ "$got" = "$5" ] && { [ "$calls" = "$6" ] || { [ "${6%+}" != "$6" ] && [ "$calls" -ge "${6%+}" ]; }; } \
        && { [ -z "${7:-}" ] || grep -qF "$7" "$setup/out.txt"; }; then
        echo "ok   $1: $got after $calls call(s)"
    else
        fail "$1: $got after $calls call(s), wanted $5 after $6; its output: $(tr '\n' ' ' < "$setup/out.txt")"
    fi
}
quota_retry_interval=1
expect_apply "refused twice, then accepted" quota 2 30 applied 3 "the quota refuses it for now"
expect_apply "refused until the bound" quota 1000 2 failed 2+ "the quota still refuses it after"
expect_apply "another error" other 0 30 failed 1 "violates PodSecurity"
unset -f k

echo "== lag_wants: the copies Delivery's lag alone asks for, from the HPA's status"
# KEDA's HPA for delivery as kubectl prints it: <copies now> <lag a copy now> [<cpu % now>]; target 25 a copy, max 3.
hpa_json() {
    jq -n --argjson n "$1" --arg lag "$2" --argjson cpu "${3:-10}" '{
        spec: { maxReplicas: 3, metrics: [
            { type: "External", external: { metric: { name: "s0-kafka-delivery-positions" }, target: { type: "AverageValue", averageValue: "25" } } },
            { type: "Resource", resource: { name: "cpu", target: { type: "Utilization", averageUtilization: 70 } } } ] },
        status: { currentReplicas: $n, desiredReplicas: $n, currentMetrics: [
            { type: "External", external: { metric: { name: "s0-kafka-delivery-positions" }, current: { averageValue: $lag } } },
            { type: "Resource", resource: { name: "cpu", current: { averageUtilization: $cpu } } } ] } }'
}
# <what> <copies now> <lag a copy> <wanted copies>
expect_lag_wants() {
    local got
    got="$(hpa_json "$2" "$3" | lag_wants)"
    if [ "$got" = "$4" ]; then echo "ok   $1: the lag asks for $got"; else fail "$1: the lag asks for '$got', wanted $4"; fi
}
expect_lag_wants "2 copies, idle (500m a copy)" 2 500m 1
expect_lag_wants "2 copies, 30 a copy" 2 30 3
expect_lag_wants "2 copies, at the target (25 a copy)" 2 25 2
expect_lag_wants "3 copies after CPU, 20 a copy" 3 20 3
expect_lag_wants "3 copies after CPU, no lag read yet" 3 0 0
expect_lag_wants "2 copies, 59500m a copy (capped at the maximum)" 2 59500m 3

echo "== wait_for_lag_to_want: bounded, and blind to which trigger moved first"
# A stand-in for kubectl that answers each call with the next HPA of $setup/hpas (one JSON per line), then the last.
k() {
    local n
    n=$(( $(cat "$setup/calls") + 1 )); echo "$n" > "$setup/calls"
    sed -n "${n}p" "$setup/hpas" | grep . || tail -n 1 "$setup/hpas"
}
lag_poll_interval=1
# <what> <bound in s> <wanted: passed or failed> <text the output must hold> <HPA JSON lines…>
expect_lag_wait() {
    local what="$1" bound="$2" want="$3" text="$4" got=passed
    shift 4
    printf '%s\n' "$@" > "$setup/hpas"; echo 0 > "$setup/calls"
    wait_for_lag_to_want 3 "$bound" > "$setup/out.txt" 2>&1 || got=failed
    if [ "$got" = "$want" ] && grep -qF "$text" "$setup/out.txt"; then
        echo "ok   $what: $got"
    else
        fail "$what: $got (wanted $want); its output: $(tr '\n' ' ' < "$setup/out.txt")"
    fi
}
expect_lag_wait "the lag rises past its target" 10 passed "the lag asks for 3 copies" \
    "$(hpa_json 2 0 | jq -c .)" "$(hpa_json 2 500m | jq -c .)" "$(hpa_json 2 40 | jq -c .)"
expect_lag_wait "CPU brought the third copy first, then the lag" 10 passed "the lag asks for 3 copies" \
    "$(hpa_json 3 0 95 | jq -c .)" "$(hpa_json 3 21 40 | jq -c .)"
expect_lag_wait "CPU alone brought the third copy; the lag never passes" 2 failed "the lag never asked for 3 copies" \
    "$(hpa_json 3 0 95 | jq -c .)" "$(hpa_json 3 1 95 | jq -c .)"
unset -f k

if [ "$failures" -gt 0 ]; then
    echo "$failures check(s) failed" >&2
    exit 1
fi
echo "last-copy.js gates as each place needs"
