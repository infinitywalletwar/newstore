# shellcheck shell=bash
# Shared by CI's load-test steps on both stacks: compose-smoke sources it, and so does deploy/kind/lib.sh, for kind-smoke
# and tests/load/check-thresholds.sh. Source it; it does nothing on its own. It reads the runner (its cloud and its CPU
# model), decides what the load test's latency gates on (slow_cpu_models, latency_bounds; ADR 0036), reports a latency
# that does not gate (report_latency) and the steady VUs' sign-ins (report_signins). Written for bash 3.2 (the Mac's
# /bin/bash) as well as CI's bash 5.

# The cloud a GitHub-hosted runner runs in, as the job log's set-up step prints it ("Cloud: AWS"): the runner prints each
# group of the file .setup_info in its root directory, the parent of the directory that holds Runner.Worker
# (actions/runner, ADR 0354 and HostContext.cs). Prints nothing when the file is missing, unreadable or has no such line.
runner_cloud() { # [<.setup_info file>]; without one, the running runner's
    local file="${1:-}" pid exe
    if [ -z "$file" ]; then
        pid="$(pgrep -o -x Runner.Worker 2> /dev/null || true)"
        exe="$( [ -n "$pid" ] && readlink -f "/proc/$pid/exe" 2> /dev/null || true)"
        [ -n "$exe" ] || return 0
        file="$(dirname "$(dirname "$exe")")/.setup_info"
    fi
    [ -r "$file" ] || return 0
    jq -r '.[]? | (.detail // .Detail // empty) | split("\n")[] | select(startswith("Cloud: ")) | ltrimstr("Cloud: ")' \
        "$file" 2> /dev/null | tr -d '\r ' | head -n 1 || true
}
# The runner's CPU model as lscpu names it ("AMD EPYC 7763 64-Core Processor"): the first "Model name:" line, trimmed,
# because a host with several sockets or kinds of core prints one line for each. Nothing when lscpu cannot be read or
# names no model.
runner_cpu_model() { # [<lscpu output file>]; without one, the running host's lscpu
    { if [ -n "${1:-}" ]; then cat "$1"; else lscpu; fi; } 2> /dev/null \
        | sed -n 's/^Model name:[[:space:]]*//p' | head -n 1 | sed 's/[[:space:]]*$//' || true
}
# "a runner in <cloud> (<CPU model>)", for a warning; "unknown" for what cannot be read.
runner_named() { # <cloud> <CPU model>
    echo "a runner in ${1:-an unknown cloud} (${2:-an unknown CPU model})"
}
# The CPU models on which the last-copy load test only warns about its latency, in compose-smoke (the owner, 2026-12-23)
# and on kind's front door (2026-12-24; ADR 0036, "The slowest runner warns" and "The same rule on kind"): the steady and
# the burst's p99 and the drops are printed against their bounds, and correctness still gates. One model a line, exactly
# as runner_cpu_model prints it; add or remove one only with runs that show it.
#   AMD EPYC 7763: in compose-smoke (run 51418408615 attempt 4) the stack completed about 165 to 205 buys a second of the
#   300 offered, steady p99 5.10 s and 605 arrivals dropped, while every copy sold right; the same code passed on five
#   other runners. On kind's front door runs 51467116497 (steady p99 5.15 s, 302 dropped) and 51469688462 (29 dropped)
#   failed the same way with every copy sold right, while 51464407029 passed at 2.96 s.
slow_cpu_models() {
    cat <<'MODELS'
AMD EPYC 7763 64-Core Processor
MODELS
}
# The LATENCY_BOUNDS a CI step runs last-copy.js with on a runner of this CPU model: report on a model of
# slow_cpu_models, and the step's own bounds everywhere else (on in compose-smoke, steady on kind's front door). An empty
# model (lscpu unreadable) gets the step's own bounds: the rule fails closed, as job_blocks does.
latency_bounds() { # <CPU model> <the step's LATENCY_BOUNDS on any other model>
    if [ -n "${1:-}" ] && slow_cpu_models | grep -qxF -- "$1"; then echo report; else echo "$2"; fi
}
# Prints, from k6's summary export, each latency of last-copy.js that does not gate this run next to its bound: kind's
# burst everywhere (LATENCY_BOUNDS=steady) and all three on a slow CPU model, in compose-smoke and on kind's front door
# (LATENCY_BOUNDS=report; ADR 0036). Then one GitHub Actions warning that names the runner and every value at or over its bound, and one for
# every value the summary lacks. It never fails: k6's exit code gates.
# A bound is burst=<ms> (the burst's reserve p99), steady=<ms> (the steady load's) or dropped=<count> (arrivals k6 could not
# start). k6's rules are p(99)<bound and count==0, so a p99 at its bound is over, and so is any drop. k6 writes each
# metric's statistics, times in milliseconds, under .metrics[<name>] (grafana/k6:2.4.0). A p99 prints floored to 0.1 ms,
# so one just under its bound never prints as the bound.
report_latency() { # <summary export> <runner> <what it does not fail> <bound>...
    local summary="$1" runner="$2" consequence="$3" bound name limit metric stat label unit rule value over over_all="" missing=""
    shift 3
    for bound in "$@"; do
        name="${bound%%=*}" limit="${bound#*=}" unit=" ms" rule=below
        case "$name" in
            burst) metric='http_req_duration{name:reserve}' stat='p(99)' label="the burst's reserve p99" ;;
            steady) metric='http_req_duration{name:reserve-steady}' stat='p(99)' label="the steady load's reserve p99" ;;
            dropped) metric=dropped_iterations stat=count label="arrivals dropped" unit="" rule=at-most ;;
            *) echo "report_latency: no bound named '$name'" >&2; return 2 ;;
        esac
        value="" over=""
        read -r value over <<< "$(jq -r --arg m "$metric" --arg s "$stat" --argjson b "$limit" --arg rule "$rule" '
            .metrics[$m][$s] // empty
            | "\(. * 10 | floor / 10) \(if $rule == "below" then . >= $b else . > $b end)"' "$summary" 2> /dev/null || true)"
        if [ -z "$value" ]; then
            missing="$missing, $label"
        elif [ "$over" = true ]; then
            if [ "$rule" = below ]; then echo "$label: $value$unit, at or over its bound of $limit$unit"
            else echo "$label: $value$unit, over its bound of $limit$unit"; fi
            over_all="$over_all, $label $value$unit against $limit$unit"
        else
            if [ "$rule" = below ]; then echo "$label: $value$unit, under its bound of $limit$unit"
            else echo "$label: $value$unit, within its bound of $limit$unit"; fi
        fi
    done
    if [ -n "$over_all" ]; then
        echo "::warning title=A latency bound that does not gate here was crossed (ADR 0036)::$runner: ${over_all#, }. $consequence"
    fi
    if [ -n "$missing" ]; then
        echo "::warning title=A latency could not be read (ADR 0036)::$runner: no value for ${missing#, } in $summary, so it went unreported. $consequence"
    fi
}
# Prints the steady VUs' sign-ins from k6's summary export: how many signed in in the warm-up and how many inside the
# measured window (steady_late_signins; tests/load/README.md, "The sign-in warm-up"), and a GitHub Actions warning when any
# did late or the summary cannot be read. Printing only, no threshold, and it never fails: the warm-up reaches every VU
# only because k6 2.4.0 hands arrivals to its VUs in turn, which k6 does not promise, so a k6 upgrade that changes it
# shows here under its own name. A counter k6 never added to prints no line in k6's end-of-test summary; one missing from
# the export counts 0 here.
report_signins() { # <summary export> <runner>
    local summary="$1" runner="$2" counts warmup late
    if ! counts="$(jq -er '.metrics | objects
            | "\(.steady_warmup_signins.count // 0) \(.steady_late_signins.count // 0)"' "$summary" 2> /dev/null)"; then
        echo "::warning title=The steady sign-ins could not be read::$runner: $summary has no k6 metrics, so steady_late_signins went unreported. It does not fail the run."
        return 0
    fi
    read -r warmup late <<< "$counts"
    echo "the steady VUs' sign-ins: $warmup in the warm-up, $late inside the measured window (steady_late_signins)"
    if [ "$late" != 0 ]; then
        echo "::warning title=Steady VUs signed in inside the measured window::$runner: steady_late_signins $late. The warm-up did not reach every steady VU, so their sign-ins weighed on the window the steady bound measures; k6 does not promise which VU runs an arrival. It does not fail the run."
    fi
}
