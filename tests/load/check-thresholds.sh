#!/usr/bin/env bash
# Checks what tests/load/last-copy.js gates on in each place it runs, from the options k6 itself reads (k6 inspect, in
# the pinned image K6_IMAGE): no stack and no cluster. CI's charts job runs it.
#
#   - Compose and the Mac (the script's defaults): the full load (1,000 buyers, 300 buys a second), the correctness
#     thresholds and the latency bounds. compose-smoke's bounds (P99_MS=3500, BURST_P99_MS=8000) keep all three, the
#     burst's p99 among them.
#   - compose-smoke and kind's front door on a CPU model of slow_cpu_models (tests/load/lib.sh), with
#     LATENCY_BOUNDS=report: the same load and correctness thresholds; the three latency thresholds cannot fail, so k6
#     still measures what CI prints against the bounds, with a warning (the owner, 2026-12-23 and 2026-12-24; ADR 0036).
#     Which models get report, and that an unknown one gets the step's own bounds.
#   - kind's Job k6, with the environment of deploy/kind/k6-job.yaml: kind's load (250 buyers, 100 buys a second, its own
#     200 steady VUs) and the correctness thresholds only. kind's latency gate runs from k6 on the runner through the front door instead
#     (deploy/kind/k6-front-door.sh, ADR 0036).
#   - LATENCY_BOUNDS=steady with CI's steady bound, as kind's front-door run passes it, on the Job's environment without the
#     Job's VU count (k6_front_door_env): the same buyers and rate, and the VUs the bound needs; the steady load's
#     p99 and dropped_iterations gate, and the burst's reserves keep a threshold that cannot fail, p(99)>=0, so k6 still
#     measures their p99, which CI prints against 8 s (the owner, 2026-12-23; ADR 0036).
#
# The correctness thresholds are the same everywhere; only sold_out follows the number of buyers (all but the 10 winners:
# 990 by default, 240 on kind).
# The steady load's VUs follow its rate and its bound P99_MS: the rate times the bound, plus 1 % of its arrivals and one
# (last-copy.js, STEADY_VUS), unless STEADY_VUS is given, as kind's Job gives it. The steady scenario starts with a warm-up
# in which every steady VU signs in (20 s at VUs / 15 a second, then 1 s down to 10 a second); its measured window after
# that keeps the ramp and the hold it had.
# A value of LATENCY_BOUNDS other than on, steady, report or off must stop the script, not run it without its bounds,
# and so must a STEADY_VUS that is not a whole number above 0.
#
# Whether the Job blocks kind-smoke (runner_cloud in tests/load/lib.sh, job_blocks in deploy/kind/lib.sh): it does everywhere but on a
# runner whose set-up information says "Cloud: AWS" (the owner, 2026-12-21; #261). A runner whose cloud is Azure, is
# unknown or cannot be read blocks: the rule fails closed. Checked on set-up files written here, as the runner's are.
#
# And unexpected.js, with which last-copy.js prints a response it did not expect (#300): once a VU, and the failed check
# still fails the run, also when the printing itself throws. Checked with k6 runs of made-up responses.
#
# And runner_cpu_model (tests/load/lib.sh): the first model lscpu names, or nothing. And report_latency (the same file), with which CI
# prints a latency that does not gate against its bound (kind's burst everywhere; every latency bound and the drops of
# compose-smoke on a slow CPU model): a warning that names the runner and the values when one is at or over, a warning
# when the summary lacks one, and never a failure. And report_signins (the same file): the steady VUs' sign-ins in the
# warm-up and late (steady_late_signins), a warning when any is late, never a failure. Checked on lscpu outputs and
# summary exports written here.
#
# And rollout.js, the steady load of the three proofs under a load (ADR 0034): a failed request and a 5xx fail it
# everywhere, a dropped arrival too unless DROPPED_ARRIVALS=report (the drain's), and any other value stops it. And
# judge_load (deploy/kind/lib.sh), with which rollout-proof.sh judges k6's result: its counts on every run, a warning
# naming #258 for dropped arrivals in the drain, and a failure for a failed request or a 5xx in both, or for dropped
# arrivals elsewhere. Checked with k6 inspect and on summary exports written here.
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
# The steady scenario's shape: when it starts, its first rate, then each stage as <target>/<duration>.
shape() { options "$@" | jq -r '.scenarios.steady | "at \(.startTime) from \(.startRate): " + ([.stages[] | "\(.target)/\(.duration)"] | join(" "))'; }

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
# $1 what, $2 the steady scenario's shape (shape's output), $3 the shape it must have.
expect_shape() {
    if [ "$2" = "$3" ]; then echo "ok   $1: steady $2"; else fail "$1: steady $2, wanted $3"; fi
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
# The warm-up: 20 s at VUs / 15 a second (24), each arrival only signing its VU in, then 1 s down to 10 a second. Then the
# measured window, the same as before the warm-up: from 10 to 300 a second over 15 s, then 300 a second for 10 s.
expect_shape "defaults" "$(shape)" "at 1m8s from 24: 24/20s 10/1s 300/15s 300/10s"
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
expect_shape "compose-smoke" "$(shape "${compose_options[@]}")" "at 1m8s from 74: 74/20s 10/1s 300/15s 300/10s"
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
# The Job gates no latency, so it keeps the 200 steady VUs it had: k6-job.yaml sets STEADY_VUS (the owner, 2026-12-23).
expect_vus "the Job" "$(vus "${job_env[@]}")" "200 preallocated, at most 200"
expect_shape "the Job" "$(shape "${job_env[@]}")" "at 1m8s from 14: 14/20s 10/1s 100/15s 100/10s"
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
# k6-front-door.sh takes the Job's environment without the Job's own STEADY_VUS (k6_front_door_env).
door_env=()
while IFS= read -r line; do door_env+=(-e "$line"); done < <(k6_front_door_env)
door_options=("${door_env[@]}" -e LATENCY_BOUNDS=steady -e P99_MS=3500)
expect_load "the front door" "$(load "${door_options[@]}")" "250 buyers, 100 a second"
# 100 a second for 3.5 s, plus 1 % of the 1,825 arrivals and one: 350 + 19 + 1.
expect_vus "the front door" "$(vus "${door_options[@]}")" "370 preallocated, at most 370"
expect_shape "the front door" "$(shape "${door_options[@]}")" "at 1m8s from 25: 25/20s 10/1s 100/15s 100/10s"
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

echo "== compose-smoke on a slow CPU model: LATENCY_BOUNDS=report"
# A step's choice (latency_bounds): report on a model of slow_cpu_models, and on every other model, an unknown one
# included, the bounds that step gates with: on in compose-smoke, steady on kind's front door.
expect_bounds() { # <CPU model> <the step's bounds elsewhere> <wanted LATENCY_BOUNDS>
    local got
    got="$(latency_bounds "$1" "$2")"
    if [ "$got" = "$3" ]; then echo "ok   CPU '$1', $2 elsewhere: LATENCY_BOUNDS=$got"
    else fail "CPU '$1', $2 elsewhere: LATENCY_BOUNDS=$got, wanted $3"; fi
}
expect_bounds "AMD EPYC 7763 64-Core Processor" on report
expect_bounds "AMD EPYC 9V45 96-Core Processor" on on
expect_bounds "Intel(R) Xeon(R) 6975P-C" on on
expect_bounds "AMD EPYC 7763" on on
expect_bounds "" on on
slow_options=(-e P99_MS=3500 -e BURST_P99_MS=8000 -e LATENCY_BOUNDS=report)
# The same load as on every other runner: only what gates changes.
expect_load "a slow runner" "$(load "${slow_options[@]}")" "1000 buyers, 300 a second"
expect_vus "a slow runner" "$(vus "${slow_options[@]}")" "1105 preallocated, at most 1105"
expect_shape "a slow runner" "$(shape "${slow_options[@]}")" "at 1m8s from 74: 74/20s 10/1s 300/15s 300/10s"
slow="$(thresholds "${slow_options[@]}")"
expect_names "a slow runner" "$slow" "$(jq -cn --argjson a "$correctness" --argjson b "$latency" '$a + $b')"
# Measured, not gated: thresholds that cannot fail keep the metrics in the summary.
expect_value "a slow runner" "$slow" "http_req_duration{name:reserve}" "p(99)>=0"
expect_value "a slow runner" "$slow" "http_req_duration{name:reserve-steady}" "p(99)>=0"
expect_value "a slow runner" "$slow" dropped_iterations "count>=0"
# Correctness gates there as everywhere.
expect_value "a slow runner" "$slow" sold_out "count==990"
if [ "$(jq -c --argjson l "$latency" 'delpaths($l | map([.]))' <<< "$slow")" = "$(jq -c --argjson l "$latency" 'delpaths($l | map([.]))' <<< "$defaults")" ]; then
    echo "ok   a slow runner: every correctness threshold is the defaults' own"
else
    fail "a slow runner: a correctness threshold differs from the defaults'"
fi

echo "== kind's front door on a slow CPU model: LATENCY_BOUNDS=report (the owner, 2026-12-24)"
# The same list and the same choice as compose-smoke's; elsewhere kind's front door keeps steady.
expect_bounds "AMD EPYC 7763 64-Core Processor" steady report
expect_bounds "AMD EPYC 9V45 96-Core Processor" steady steady
expect_bounds "Intel(R) Xeon(R) 6975P-C" steady steady
expect_bounds "" steady steady
slow_door_options=("${door_env[@]}" -e LATENCY_BOUNDS=report -e P99_MS=3500)
# The same load as kind's front door on every other runner: only what gates changes.
expect_load "kind, a slow runner" "$(load "${slow_door_options[@]}")" "250 buyers, 100 a second"
expect_vus "kind, a slow runner" "$(vus "${slow_door_options[@]}")" "370 preallocated, at most 370"
expect_shape "kind, a slow runner" "$(shape "${slow_door_options[@]}")" "at 1m8s from 25: 25/20s 10/1s 100/15s 100/10s"
slow_door="$(thresholds "${slow_door_options[@]}")"
expect_names "kind, a slow runner" "$slow_door" "$(jq -cn --argjson a "$correctness" --argjson b "$latency" '$a + $b')"
expect_value "kind, a slow runner" "$slow_door" "http_req_duration{name:reserve}" "p(99)>=0"
expect_value "kind, a slow runner" "$slow_door" "http_req_duration{name:reserve-steady}" "p(99)>=0"
expect_value "kind, a slow runner" "$slow_door" dropped_iterations "count>=0"
# Correctness gates there as everywhere.
expect_value "kind, a slow runner" "$slow_door" sold_out "count==240"
if [ "$(jq -c --argjson l "$latency" 'delpaths($l | map([.]))' <<< "$slow_door")" = "$(jq -c --argjson l "$latency" 'delpaths($l | map([.]))' <<< "$door")" ]; then
    echo "ok   kind, a slow runner: every correctness threshold is the front door's own"
else
    fail "kind, a slow runner: a correctness threshold differs from the front door's"
fi

echo "== a value of LATENCY_BOUNDS that is not on, steady, report or off, and a STEADY_VUS that is no count"
if thresholds -e LATENCY_BOUNDS=of > /dev/null 2>&1; then
    fail "LATENCY_BOUNDS=of: k6 read the script; it must refuse it"
else
    echo "ok   LATENCY_BOUNDS=of: the script refuses it"
fi
for bad in 0 -5 1.5 two; do
    if thresholds -e "STEADY_VUS=$bad" > /dev/null 2>&1; then
        fail "STEADY_VUS=$bad: k6 read the script; it must refuse it"
    else
        echo "ok   STEADY_VUS=$bad: the script refuses it"
    fi
done

echo "== rollout.js: a failed request and a 5xx fail it everywhere; a dropped arrival fails it unless DROPPED_ARRIVALS=report"
# The thresholds k6 reads from rollout.js with these -e options. report is the drain's (rollout-proof.sh --drain; the
# owner, 2026-12-30, #258): its dropped_iterations threshold cannot fail, so k6 still counts the drops and judge_load
# (deploy/kind/lib.sh) decides.
rollout_thresholds() {
    docker run --rm -v "$repo_root/tests/load:/scripts:ro" "$K6_IMAGE" inspect "$@" /scripts/rollout.js | jq -c '.thresholds'
}
rollout_gate="$(rollout_thresholds)"
expect_names "rollout.js, the default" "$rollout_gate" '["dropped_iterations","http_req_failed","server_errors"]'
expect_value "rollout.js, the default" "$rollout_gate" http_req_failed 'rate==0'
expect_value "rollout.js, the default" "$rollout_gate" server_errors 'count==0'
expect_value "rollout.js, the default" "$rollout_gate" dropped_iterations 'count==0'
rollout_report="$(rollout_thresholds -e DROPPED_ARRIVALS=report)"
expect_names "rollout.js, the drain's" "$rollout_report" '["dropped_iterations","http_req_failed","server_errors"]'
expect_value "rollout.js, the drain's" "$rollout_report" http_req_failed 'rate==0'
expect_value "rollout.js, the drain's" "$rollout_report" server_errors 'count==0'
expect_value "rollout.js, the drain's" "$rollout_report" dropped_iterations 'count>=0'
if rollout_thresholds -e DROPPED_ARRIVALS=warn > /dev/null 2>&1; then
    fail "DROPPED_ARRIVALS=warn: k6 read rollout.js; it must refuse it"
else
    echo "ok   DROPPED_ARRIVALS=warn: rollout.js refuses it"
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

echo "== runner_cpu_model: the first model lscpu names"
# lscpu's lines as a runner prints them; a host with two sockets or two kinds of core has one Model name line each.
lscpu_output() { # <file> <Model name lines…>
    local model
    { echo "Architecture:                            x86_64"; echo "CPU(s):                                  4"
      for model in "${@:2}"; do echo "Model name:                              $model"; done
      echo "Thread(s) per core:                      2"; } > "$1"
}
lscpu_output "$setup/one.txt" "AMD EPYC 7763 64-Core Processor"
lscpu_output "$setup/sockets.txt" "AMD EPYC 7763 64-Core Processor" "AMD EPYC 7763 64-Core Processor"
lscpu_output "$setup/hybrid.txt" "AMD EPYC 9V45 96-Core Processor" "AMD EPYC 7763 64-Core Processor"
lscpu_output "$setup/nomodel.txt"
expect_model() { # <file> <wanted model>
    local got
    got="$(runner_cpu_model "$1")"
    if [ "$got" = "$2" ]; then echo "ok   $(basename "$1"): '$got'"; else fail "$(basename "$1"): '$got', wanted '$2'"; fi
}
expect_model "$setup/one.txt" "AMD EPYC 7763 64-Core Processor"
expect_model "$setup/sockets.txt" "AMD EPYC 7763 64-Core Processor"
expect_model "$setup/hybrid.txt" "AMD EPYC 9V45 96-Core Processor"
expect_model "$setup/nomodel.txt" ""
expect_model "$setup/missing.txt" ""
# Unreadable is unknown, and an unknown model gates: the rule fails closed.
expect_bounds "$(runner_cpu_model "$setup/missing.txt")" on on
expect_bounds "$(runner_cpu_model "$setup/missing.txt")" steady steady
expect_bounds "$(runner_cpu_model "$setup/sockets.txt")" steady report
if [ "$(runner_named Azure "AMD EPYC 7763 64-Core Processor")" = "a runner in Azure (AMD EPYC 7763 64-Core Processor)" ] \
    && [ "$(runner_named "" "")" = "a runner in an unknown cloud (an unknown CPU model)" ]; then
    echo "ok   runner_named: the cloud and the model, or 'unknown'"
else
    fail "runner_named: '$(runner_named Azure "AMD EPYC 7763 64-Core Processor")' and '$(runner_named "" "")'"
fi

echo "== report_latency: a latency that does not gate, against its bound; a warning when over; never a failure"
# A summary as k6 --summary-export writes it: each metric's statistics, times in milliseconds, under .metrics[<name>]
# (grafana/k6:2.4.0, seen in this pull request's first CI run). A dash leaves the metric out.
summary_export() { # <file> <the burst's reserve p99> <the steady load's reserve p99> <dropped arrivals>
    jq -n --arg burst "$2" --arg steady "$3" --arg dropped "$4" '{ root_group: {}, metrics: ({}
        + (if $burst == "-" then {} else { "http_req_duration{name:reserve}":
            { med: 1, "p(95)": 2, "p(99)": ($burst | tonumber), max: 9000, thresholds: { "p(99)>=0": false } } } end)
        + (if $steady == "-" then {} else { "http_req_duration{name:reserve-steady}":
            { med: 1, "p(95)": 2, "p(99)": ($steady | tonumber), max: 9000, thresholds: { "p(99)>=0": false } } } end)
        + (if $dropped == "-" then {} else { dropped_iterations:
            { count: ($dropped | tonumber), rate: 1, thresholds: { "count>=0": false } } } end)) }' > "$1"
}
summary_export "$setup/under.json" 2460.37 - -
summary_export "$setup/just-under.json" 7999.96 - -
summary_export "$setup/at.json" 8000 - -
summary_export "$setup/over.json" 8520.44 - -
summary_export "$setup/slow-over.json" 4690 5100.32 605
summary_export "$setup/slow-within.json" 4110 2910 0
summary_export "$setup/no-burst.json" - 2910 0
runner="$(runner_named Azure "AMD EPYC 7763 64-Core Processor")"
# <what> <summary file> <a line it must print> <a warning it must print, or none> <bound>…
# Run as CI runs it, under errexit, so "never fails" is tested where it matters.
expect_report() {
    local what="$1" file="$2" line="$3" warning="$4" code=0
    shift 4
    ( set -e; report_latency "$file" "$runner" "It does not fail the run." "$@" ) > "$setup/out.txt" 2>&1 || code=$?
    if [ "$code" -ne 0 ]; then
        fail "$what: report_latency returned $code; it never fails, k6's exit code gates"
    elif ! grep -qF "$line" "$setup/out.txt"; then
        fail "$what: no line with '$line'; its output: $(tr '\n' ' ' < "$setup/out.txt")"
    elif [ "$warning" = none ] && grep -q '^::warning' "$setup/out.txt"; then
        fail "$what: it warned: $(grep '^::warning' "$setup/out.txt")"
    elif [ "$warning" != none ] && ! grep '^::warning' "$setup/out.txt" | grep -qF "$warning"; then
        fail "$what: no warning with '$warning'; its output: $(tr '\n' ' ' < "$setup/out.txt")"
    else
        echo "ok   $what: $(tr '\n' ' ' < "$setup/out.txt")"
    fi
}
# kind's burst (Decision 1).
expect_report "kind, under" "$setup/under.json" "the burst's reserve p99: 2460.3 ms, under its bound of 8000 ms" none burst=8000
# Floored, not rounded: a p99 just under the bound never prints as the bound.
expect_report "kind, just under" "$setup/just-under.json" "the burst's reserve p99: 7999.9 ms, under its bound of 8000 ms" none burst=8000
# k6's rule is p(99)<8000, so 8000 itself is over.
expect_report "kind, at the bound" "$setup/at.json" "the burst's reserve p99: 8000 ms, at or over its bound of 8000 ms" \
    "the burst's reserve p99 8000 ms against 8000 ms" burst=8000
expect_report "kind, over" "$setup/over.json" "the burst's reserve p99: 8520.4 ms, at or over its bound of 8000 ms" \
    "a runner in Azure (AMD EPYC 7763 64-Core Processor): the burst's reserve p99 8520.4 ms against 8000 ms" burst=8000
# compose-smoke on a slow CPU model (Decision 3): the steady bound, the burst's and the drops.
expect_report "slow runner, steady and drops over" "$setup/slow-over.json" "arrivals dropped: 605, over its bound of 0" \
    "the steady load's reserve p99 5100.3 ms against 3500 ms, arrivals dropped 605 against 0" \
    steady=3500 burst=8000 dropped=0
expect_report "slow runner, its burst under" "$setup/slow-over.json" "the burst's reserve p99: 4690 ms, under its bound of 8000 ms" \
    "AMD EPYC 7763 64-Core Processor" steady=3500 burst=8000 dropped=0
expect_report "slow runner, all within" "$setup/slow-within.json" "arrivals dropped: 0, within its bound of 0" none \
    steady=3500 burst=8000 dropped=0
expect_report "no burst in the summary" "$setup/no-burst.json" "could not be read" "the burst's reserve p99" \
    steady=3500 burst=8000 dropped=0
expect_report "no summary at all" "$setup/missing.json" "could not be read" "could not be read" burst=8000

echo "== report_signins: the steady VUs' sign-ins, in the warm-up and late; a warning when any is late; never a failure"
# A counter k6 never added to prints no line in k6's summary (no run of this pull request printed steady_late_signins), and
# the export may lack it too, so a summary without it means none was late. A dash leaves the metric out.
signins_export() { # <file> <warm-up sign-ins> <late sign-ins>
    jq -n --arg warmup "$2" --arg late "$3" '{ root_group: {}, metrics: ({}
        + (if $warmup == "-" then {} else { steady_warmup_signins: { count: ($warmup | tonumber), rate: 1 } } end)
        + (if $late == "-" then {} else { steady_late_signins: { count: ($late | tonumber), rate: 1 } } end)) }' > "$1"
}
signins_export "$setup/signins-none-late.json" 1105 -
signins_export "$setup/signins-late.json" 1093 12
echo '{}' > "$setup/signins-no-metrics.json"
# <what> <summary file> <a line it must print> <a warning it must print, or none>; under errexit, as CI runs it.
expect_signins() {
    local what="$1" file="$2" line="$3" warning="$4" code=0
    ( set -e; report_signins "$file" "$runner" ) > "$setup/out.txt" 2>&1 || code=$?
    if [ "$code" -ne 0 ]; then
        fail "$what: report_signins returned $code; it never fails"
    elif ! grep -qF "$line" "$setup/out.txt"; then
        fail "$what: no line with '$line'; its output: $(tr '\n' ' ' < "$setup/out.txt")"
    elif [ "$warning" = none ] && grep -q '^::warning' "$setup/out.txt"; then
        fail "$what: it warned: $(grep '^::warning' "$setup/out.txt")"
    elif [ "$warning" != none ] && ! grep '^::warning' "$setup/out.txt" | grep -qF "$warning"; then
        fail "$what: no warning with '$warning'; its output: $(tr '\n' ' ' < "$setup/out.txt")"
    else
        echo "ok   $what: $(tr '\n' ' ' < "$setup/out.txt")"
    fi
}
expect_signins "none late" "$setup/signins-none-late.json" \
    "the steady VUs' sign-ins: 1105 in the warm-up, 0 inside the measured window (steady_late_signins)" none
expect_signins "twelve late" "$setup/signins-late.json" \
    "the steady VUs' sign-ins: 1093 in the warm-up, 12 inside the measured window (steady_late_signins)" \
    "a runner in Azure (AMD EPYC 7763 64-Core Processor): steady_late_signins 12"
expect_signins "a summary without metrics" "$setup/signins-no-metrics.json" "could not be read" "could not be read"
expect_signins "no summary at all" "$setup/missing.json" "could not be read" "could not be read"

echo "== judge_load: rollout.js's result; a dropped arrival warns in the drain and fails elsewhere; a failed request fails both"
# A summary as k6 --summary-export writes it for rollout.js (grafana/k6:2.4.0, measured against a stand-in server for
# this pull request): counts under .metrics[<name>].count, http_req_failed's failed requests as .passes (its samples
# that were true), times in milliseconds. One request an iteration, so http_reqs counts the iterations too.
rollout_export() { # <file> <iterations> <dropped> <failed requests> <5xx> <the slowest request, ms>
    jq -n --argjson it "$2" --argjson dropped "$3" --argjson failed "$4" --argjson errors "$5" --argjson max "$6" '
        { root_group: {}, metrics: {
            iterations: { count: $it, rate: 1 }, http_reqs: { count: $it, rate: 1 },
            dropped_iterations: { count: $dropped, rate: 1, thresholds: { "count>=0": false } },
            http_req_failed: { passes: $failed, fails: ($it - $failed), value: ($failed / $it),
                thresholds: { "rate==0": ($failed > 0) } },
            server_errors: { count: $errors, rate: 0, thresholds: { "count==0": ($errors > 0) } },
            http_req_duration: { med: 20.5, "p(95)": 900.1, "p(99)": 2400.7, max: $max } } }' > "$1"
}
# The nightly's first drain (CI run 49923580836): 306 dropped, p99 6.76 s, max 8.84 s; none failed.
rollout_export "$setup/drops.json" 5695 306 0 0 8840.27
rollout_export "$setup/clean.json" 6000 0 0 0 1280.56
# The drain without the sleep (CI run 49693624331, prestop0-3): 14 failed, all 5xx, and 177 dropped.
rollout_export "$setup/failed.json" 5823 177 14 14 7350.1
echo '{ "root_group": {}, "metrics": {} }' > "$setup/rollout-no-metrics.json"
# <what> <k6's exit code> <summary file> <gate or report> <passes or fails> <a line it must print> <a warning, or none>
# On the left of ||, as rollout-proof.sh calls it: errexit does not apply there (the set -e inside is ignored), so
# judge_load must return its verdict itself, which is what this checks.
expect_judge() {
    local what="$1" code="$2" file="$3" mode="$4" want="$5" line="$6" warning="$7" got=0
    ( set -e; judge_load "$code" "$file" "$mode" "$runner" ) > "$setup/out.txt" 2>&1 || got=$?
    if [ "$want" = passes ] && [ "$got" -ne 0 ]; then
        fail "$what: judge_load returned $got, wanted it to pass; its output: $(tr '\n' ' ' < "$setup/out.txt")"
    elif [ "$want" = fails ] && [ "$got" -ne 1 ]; then
        fail "$what: judge_load returned $got, wanted 1; its output: $(tr '\n' ' ' < "$setup/out.txt")"
    elif ! grep -qF "$line" "$setup/out.txt"; then
        fail "$what: no line with '$line'; its output: $(tr '\n' ' ' < "$setup/out.txt")"
    elif [ "$warning" = none ] && grep -q '^::warning' "$setup/out.txt"; then
        fail "$what: it warned: $(grep '^::warning' "$setup/out.txt")"
    elif [ "$warning" != none ] && ! grep '^::warning' "$setup/out.txt" | grep -F -- "$warning" > /dev/null; then
        fail "$what: no warning with '$warning'; its output: $(tr '\n' ' ' < "$setup/out.txt")"
    else
        echo "ok   $what ($want): $(tr '\n' ' ' < "$setup/out.txt")"
    fi
}
counts_drops="k6's result: 5695 requests, 0 failed, 0 with a 5xx; 306 of 6001 arrivals dropped; the slowest request 8840.2 ms"
expect_judge "the drain, arrivals dropped and no request failed" 0 "$setup/drops.json" report passes "$counts_drops" \
    "::warning title=The drain proof dropped arrivals (#258)::a runner in Azure (AMD EPYC 7763 64-Core Processor): 306 of 6001 arrivals dropped, the slowest request 8840.2 ms"
# Without --drain k6's own threshold fails on the drops (exit 99), and the judge says so too.
expect_judge "the rolling restart, the same drops" 99 "$setup/drops.json" gate fails "$counts_drops" none
expect_judge "the rolling restart, the same drops, even were k6's code 0" 0 "$setup/drops.json" gate fails \
    "306 arrival(s) dropped" none
counts_failed="k6's result: 5823 requests, 14 failed, 14 with a 5xx; 177 of 6000 arrivals dropped"
expect_judge "the drain, a failed request" 99 "$setup/failed.json" report fails "$counts_failed" none
expect_judge "the rolling restart, a failed request" 99 "$setup/failed.json" gate fails "$counts_failed" none
expect_judge "the drain, a failed request, even were k6's code 0" 0 "$setup/failed.json" report fails \
    "14 request(s) failed, 14 with a 5xx" none
counts_clean="k6's result: 6000 requests, 0 failed, 0 with a 5xx; 0 of 6000 arrivals dropped; the slowest request 1280.5 ms"
expect_judge "the drain, nothing dropped" 0 "$setup/clean.json" report passes "$counts_clean" none
expect_judge "the rolling restart, nothing dropped" 0 "$setup/clean.json" gate passes "$counts_clean" none
expect_judge "the drain, k6 failed without a count to show" 99 "$setup/clean.json" report fails "k6 exited with 99" none
expect_judge "the drain, a summary without metrics" 0 "$setup/rollout-no-metrics.json" report fails "cannot be read" none
expect_judge "the drain, no summary at all" 0 "$setup/missing.json" report fails "cannot be read" none

echo "== which proof gets the lenient mode: only rollout-proof.sh --drain (the owner, 2026-12-30, #258)"
# The choice, dropped_arrivals_for (deploy/kind/lib.sh): report for the drain, gate for anything else.
for case in "true report" "false gate" "_ gate" "yes gate"; do
    with_drain="${case% *}" want="${case#* }"
    [ "$with_drain" = _ ] && with_drain=""
    got="$(dropped_arrivals_for "$with_drain")"
    if [ "$got" = "$want" ]; then echo "ok   dropped_arrivals_for '$with_drain': $got"
    else fail "dropped_arrivals_for '$with_drain': $got, wanted $want"; fi
done
# The default every other proof gets: check-consumer-stop.sh and check-rollback.sh never set it.
if [ "$load_dropped_arrivals" = gate ]; then echo "ok   load_dropped_arrivals is gate by default"
else fail "load_dropped_arrivals is '$load_dropped_arrivals' by default, wanted gate"; fi
# What start_load hands k6: a stand-in docker records the run's arguments (and front_door_ca needs no cluster).
docker() { [ "$1" = run ] && echo "$*" > "$setup/docker-run.txt"; return 0; }
front_door_ca() { :; }
for mode in gate report; do
    rm -f "$setup/docker-run.txt"
    load_dropped_arrivals="$mode"
    start_load "$setup" > /dev/null
    wait "$load_pid" 2> /dev/null || true
    if grep -qF -- "-e DROPPED_ARRIVALS=$mode " "$setup/docker-run.txt" 2> /dev/null; then
        echo "ok   start_load with load_dropped_arrivals=$mode hands k6 DROPPED_ARRIVALS=$mode"
    else
        fail "start_load with load_dropped_arrivals=$mode: k6 got '$(cat "$setup/docker-run.txt" 2> /dev/null)'"
    fi
done
load_pid="" load_dropped_arrivals=gate
unset -f docker front_door_ca
# rollout-proof.sh needs a cluster to run, so its wiring is read, not run: the mode comes from dropped_arrivals_for and
# its --drain flag alone, step 6 judges with that mode, and the proof fails on the judge's verdict. One line each,
# exactly, so nothing can be added at either end of them.
proof="$repo_root/deploy/kind/rollout-proof.sh"
choice="$(grep -n 'load_dropped_arrivals=' "$proof" || true)"
judge="$(grep -n '^judge_load ' "$proof" || true)"
verdict="$(grep -A1 '^judge_load ' "$proof" | tail -n 1 || true)"
# shellcheck disable=SC2016 # single quotes: the pattern is rollout-proof.sh's own text, $ and all
if [ "$(wc -l <<< "$choice")" -eq 1 ] && [[ "$choice" == *':load_dropped_arrivals="$(dropped_arrivals_for "$with_drain")"' ]]; then
    echo "ok   rollout-proof.sh picks the mode once, by dropped_arrivals_for \"\$with_drain\""
else
    fail "rollout-proof.sh picks the mode otherwise than once by dropped_arrivals_for \"\$with_drain\": $choice"
fi
# shellcheck disable=SC2016,SC1003 # single quotes: rollout-proof.sh's own text, $ and the closing \ and all
if [ "$(wc -l <<< "$judge")" -eq 1 ] && [[ "$judge" == *':judge_load "$k6_code" "$work/out/summary.json" "$load_dropped_arrivals" "$runner" \' ]]; then
    echo "ok   rollout-proof.sh judges with that mode"
else
    fail "rollout-proof.sh does not judge with load_dropped_arrivals, or not on a line of its own: $judge"
fi
if [ -n "$judge" ] && [ "$verdict" = '    || fail "k6'"'"'s result fails the proof (why above)"' ]; then
    echo "ok   rollout-proof.sh fails the proof when judge_load fails"
else
    fail "rollout-proof.sh does not fail on judge_load's verdict: '$verdict'"
fi
# lib.sh sets the mode in two lines and no more: the default gate, and start_load handing it to k6.
lib_setters="$(grep -nE '^[^#]*(load_dropped_arrivals=|DROPPED_ARRIVALS=)' "$repo_root/deploy/kind/lib.sh" || true)"
# shellcheck disable=SC2016 # single quotes: the pattern is lib.sh's own text, $ and all
if [ "$(wc -l <<< "$lib_setters")" -eq 2 ] && [[ "$(sed -n 1p <<< "$lib_setters")" == *:load_dropped_arrivals=gate ]] &&
    [[ "$(sed -n 2p <<< "$lib_setters")" == *'-e "DROPPED_ARRIVALS=$load_dropped_arrivals" '* ]]; then
    echo "ok   lib.sh sets the mode in its default and in start_load only"
else
    fail "lib.sh sets the mode elsewhere too: $(tr '\n' ' ' <<< "$lib_setters")"
fi
# The files that set the mode outside a comment: in a .sh or .yml file a line with no # before the name, in a .js file
# a line that does not start with //. Not seen: a setter after a # (or after code and // in .js) on the same line, and
# one that names the variable without "=", such as read -r … <<< or printf -v.
mode_setters() { # <root>: the files, relative to it, on one line
    (
        cd "$1" || exit 0
        {
            grep -rlE '^[^#]*(load_dropped_arrivals=|DROPPED_ARRIVALS=)' deploy .github tests/load \
                --include='*.sh' --include='*.yml' 2> /dev/null || true
            grep -rlE '^[[:space:]]*([^/[:space:]]|/[^/]).*(load_dropped_arrivals=|DROPPED_ARRIVALS=)' deploy .github \
                tests/load --include='*.js' 2> /dev/null || true
        } | { grep -vx 'tests/load/check-thresholds.sh' || true; } | sort -u | paste -sd ' ' -
    )
}
# A case for the rule: a // comment naming the variable is not a setter, a line of code is, and so is a .sh line.
mkdir -p "$setup/tree/deploy" "$setup/tree/.github" "$setup/tree/tests/load"
printf '// rollout-proof.sh --drain passes DROPPED_ARRIVALS=report\n' > "$setup/tree/tests/load/commented.js"
printf "const flag = 'DROPPED_ARRIVALS=report';\n" > "$setup/tree/tests/load/code.js"
printf '# load_dropped_arrivals=report is only said here\nload_dropped_arrivals=report\n' > "$setup/tree/deploy/set.sh"
got="$(mode_setters "$setup/tree")"
if [ "$got" = "deploy/set.sh tests/load/code.js" ]; then echo "ok   mode_setters skips comments: $got"
else fail "mode_setters on the cases: '$got', wanted 'deploy/set.sh tests/load/code.js'"; fi
# No other file sets the mode, so check-consumer-stop.sh, check-rollback.sh or a workflow step cannot make a drop pass.
setters="$(mode_setters "$repo_root")"
if [ "$setters" = "deploy/kind/lib.sh deploy/kind/rollout-proof.sh" ]; then
    echo "ok   only lib.sh and rollout-proof.sh set the mode: $setters"
else
    fail "the mode is set in: $setters (wanted deploy/kind/lib.sh deploy/kind/rollout-proof.sh)"
fi

echo "== unexpected.js: an unexpected response is printed once a VU, and its check still fails the run (#300)"
# A k6 run of the pinned image with made-up responses: one the step expects, then two it does not. Only the first
# unexpected one is printed (one line a VU), with its scenario, request, status, X-Trace-Id and 300 characters of body;
# the failed check still crosses checks: rate==1, so k6 exits 99, as it does without the line.
mkdir -m 755 "$setup/k6"
cat > "$setup/k6/unexpected-test.js" <<'SCRIPT'
import { check } from 'k6';
import { expectStatus, logUnexpected } from '/scripts/unexpected.js';

export const options = { thresholds: { checks: ['rate==1'] } };
const response = (status, body) => ({ status, body, headers: { 'X-Trace-Id': '4bf92f3577b34da6a3ce929d0e0e4736' }, error: '' });

export default function () {
  expectStatus(response(201, '{}'), 'reserve', 201, 409);
  const failed = response(502, 'x'.repeat(500));
  expectStatus(failed, 'reserve', 201, 409);
  logUnexpected(response(500, 'the second one'), 'reserve-steady');
  check(failed, { 'order is 201 or 409 sold-out': (r) => r.status === 201 || r.status === 409 });
}
SCRIPT
chmod 644 "$setup/k6/unexpected-test.js"
code=0
docker run --rm -v "$repo_root/tests/load:/scripts:ro" -v "$setup/k6:/t:ro" "$K6_IMAGE" run --quiet --no-color --iterations 1 \
    /t/unexpected-test.js > "$setup/unexpected.txt" 2>&1 || code=$?
lines="$(grep -c 'unexpected response:' "$setup/unexpected.txt" || true)"
want='unexpected response: scenario=default request=reserve status=502 X-Trace-Id=4bf92f3577b34da6a3ce929d0e0e4736'
body="$(grep -o 'body=\\"x*\\"' "$setup/unexpected.txt" | head -n 1 || true)"
if [ "$code" = 99 ] && [ "$lines" = 1 ] && grep -qF "$want" "$setup/unexpected.txt" && [ "${#body}" = $((300 + 9)) ] \
    && ! grep -q 'the second one' "$setup/unexpected.txt"; then
    echo "ok   one line for the first unexpected response, 300 characters of body, and k6 still exits 99 on the failed check"
else
    fail "unexpected.js: exit $code (wanted 99), $lines line(s) (wanted 1), body '${body:0:40}…' (${#body} characters, wanted 309); its output: $(tr '\n' ' ' < "$setup/unexpected.txt" | cut -c1-600)"
fi

# The logging is output only, even when it fails: a response whose headers cannot be read makes it throw inside, and the
# check after it still runs and fails the run (exit 99). Both ways in are tried, the direct call (the burst's order) and
# expectStatus (every other check).
cat > "$setup/k6/unexpected-throws-test.js" <<'SCRIPT'
import { check } from 'k6';
import { expectStatus, logUnexpected } from '/scripts/unexpected.js';

export const options = { thresholds: { checks: ['rate==1'] } };
const broken = { status: 502, body: 'x', get headers() { throw new Error('a header that cannot be read'); } };

export default function () {
  logUnexpected(broken, 'reserve');
  expectStatus(broken, 'reserve-steady', 201);
  check(broken, { 'order is 201 or 409 sold-out': (r) => r.status === 201 || r.status === 409 });
}
SCRIPT
chmod 644 "$setup/k6/unexpected-throws-test.js"
code=0
docker run --rm -v "$repo_root/tests/load:/scripts:ro" -v "$setup/k6:/t:ro" "$K6_IMAGE" run --quiet --no-color --iterations 1 \
    /t/unexpected-throws-test.js > "$setup/unexpected-throws.txt" 2>&1 || code=$?
if [ "$code" = 99 ] && ! grep -q 'a header that cannot be read' "$setup/unexpected-throws.txt"; then
    echo "ok   logging that throws is swallowed, and the check after it still fails the run (exit 99)"
else
    fail "unexpected.js, logging that throws: exit $code (wanted 99, the check's failure); its output: $(tr '\n' ' ' < "$setup/unexpected-throws.txt" | cut -c1-600)"
fi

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
