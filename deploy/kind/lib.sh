# shellcheck shell=bash disable=SC2034 # the variables are for the scripts that source this file
# Shared by the scripts in deploy/kind/. Source it; it does nothing on its own.
# Written for bash 3.2 (the Mac's /bin/bash) as well as CI's bash 5: no associative arrays, no mapfile.

kind_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo_root="$(cd "$kind_dir/../.." && pwd)"
cluster_name=newstore
registry_name=kind-registry
registry_port=5001

set -a
# shellcheck source=versions.env
. "$kind_dir/versions.env"
set +a

# Where each pinned chart comes from: <version variable> <repository URL, or "oci"> <chart, or the OCI reference>.
# The repositories are the ones each project's install guide names; the version is never written here.
charts() {
    cat <<'EOF'
GATEWAY_CRDS_VERSION          oci   oci://docker.io/envoyproxy/gateway-crds-helm
ENVOY_GATEWAY_VERSION         oci   oci://docker.io/envoyproxy/gateway-helm
CERT_MANAGER_VERSION          https://charts.jetstack.io                            cert-manager
EXTERNAL_SECRETS_VERSION      https://charts.external-secrets.io                    external-secrets
CNPG_CHART_VERSION            https://cloudnative-pg.github.io/charts               cloudnative-pg
STRIMZI_VERSION               https://strimzi.io/charts/                            strimzi-kafka-operator
KEDA_VERSION                  https://kedacore.github.io/charts                     keda
METRICS_SERVER_CHART_VERSION  https://kubernetes-sigs.github.io/metrics-server/     metrics-server
KUBE_PROMETHEUS_STACK_VERSION https://prometheus-community.github.io/helm-charts    kube-prometheus-stack
LOKI_CHART_VERSION            https://grafana-community.github.io/helm-charts       loki
TEMPO_CHART_VERSION           https://grafana-community.github.io/helm-charts       tempo
OTEL_COLLECTOR_CHART_VERSION  https://open-telemetry.github.io/opentelemetry-helm-charts opentelemetry-collector
EOF
}

# The add-ons, in install order: <release> <namespace> <version variable>. Each has its values file,
# deploy/helm/addons/<release>.yaml. The Gateway API CRDs come first, because cert-manager looks for them only when it
# starts; the namespaces come from platform-base.
addons() {
    cat <<'EOF'
gateway-crds      envoy-gateway-system  GATEWAY_CRDS_VERSION
cert-manager      cert-manager          CERT_MANAGER_VERSION
envoy-gateway     envoy-gateway-system  ENVOY_GATEWAY_VERSION
external-secrets  external-secrets      EXTERNAL_SECRETS_VERSION
cloudnative-pg    cnpg-system           CNPG_CHART_VERSION
strimzi           strimzi               STRIMZI_VERSION
keda              keda                  KEDA_VERSION
metrics-server    kube-system           METRICS_SERVER_CHART_VERSION
EOF
}

# The telemetry add-ons (up.sh, step observability), in install order, in the same form as addons(). Each has its
# values file, deploy/helm/addons/<release>.yaml. The stores and Grafana come first, so the collector's exporters have
# somewhere to send, and the collector before its agents, which send to it. The collector and its agents are two
# releases of one chart.
observability_addons() {
    cat <<'EOF'
kube-prometheus-stack  observability  KUBE_PROMETHEUS_STACK_VERSION
loki                   observability  LOKI_CHART_VERSION
tempo                  observability  TEMPO_CHART_VERSION
collector              observability  OTEL_COLLECTOR_CHART_VERSION
collector-agent        observability  OTEL_COLLECTOR_CHART_VERSION
EOF
}

# The image tags an add-on takes from versions.env besides its chart's version, as helm options: where a chart's
# default image is not the version Compose runs (ruling T7 of the Phase 5 pre-flight). up.sh installs with them, and
# the checks render with them, so check-images.sh inspects the image the cluster really pulls.
addon_pins() { # <release>
    case "$1" in
        kube-prometheus-stack) echo "--set grafana.image.tag=$GRAFANA_IMAGE_TAG" ;;
        loki) echo "--set loki.image.tag=$LOKI_IMAGE_TAG" ;;
        collector | collector-agent) echo "--set image.tag=$OTEL_COLLECTOR_IMAGE_TAG" ;;
    esac
}

# The arguments that name a chart and its pinned version for helm show, template and upgrade, e.g.
#   helm show chart $(chart_args KEDA_VERSION)
chart_args() {
    local var="$1" repo chart
    read -r repo chart <<<"$(charts | awk -v v="$var" '$1 == v { print $2, $3 }')"
    if [ -z "$chart" ]; then
        echo "no chart for $var in deploy/kind/lib.sh" >&2
        return 1
    fi
    if [ "$repo" = oci ]; then
        echo "$chart --version ${!var}"
    else
        echo "$chart --repo $repo --version ${!var}"
    fi
}

# The pins the platform chart reads, as helm options. up.sh installs every platform release with them, and the chart
# checks render with the same ones, so a version lives in versions.env only.
platform_pins() {
    echo "--set floci.image=$FLOCI_IMAGE --set secretSeed.image=$AWS_CLI_IMAGE --set postgres.image=$POSTGRES_IMAGE" \
        "--set redis.image=$REDIS_IMAGE --set kafka.version=$KAFKA_VERSION --set-string keycloak.image=$KEYCLOAK_IMAGE"
}

# kubectl and helm on this cluster only, whatever the current context is.
k() { kubectl --context "kind-$cluster_name" "$@"; }
h() { helm --kube-context "kind-$cluster_name" "$@"; }

# Each node's share of the VM's memory for pods, in MiB (Global Constraints of the Phase 5 plan; AGENTS.md, "Cluster").
control_plane_share=1536
worker_share=5120

# Fails when a node's allocatable memory is more than 50 MiB away from its share, for example after the VM's memory
# changed under an existing cluster (then delete it with down.sh and run up.sh again).
check_the_fence() {
    local node share allocatable_mib
    for node in $(kind get nodes --name "$cluster_name"); do
        share=$worker_share
        [ "$node" = "$cluster_name-control-plane" ] && share=$control_plane_share
        allocatable_mib=$(( $(k get node "$node" -o jsonpath='{.status.allocatable.memory}' | sed 's/Ki$//') / 1024 ))
        echo "$node: $allocatable_mib MiB allocatable, share $share MiB"
        if [ $(( allocatable_mib - share )) -gt 50 ] || [ $(( share - allocatable_mib )) -gt 50 ]; then
            echo "the fence is not in place on $node; recreate the cluster: deploy/kind/down.sh && deploy/kind/up.sh" >&2
            return 1
        fi
    done
}

# kube-apiserver's soft memory limit for Go's runtime, from kubeadm's patch (deploy/kind/kubeadm-patches/): without it
# the API server outgrew the control plane node's 1,536 MiB share while kube-prometheus-stack installed (ADR 0028's
# note of 2026-12-13). Fails when the running API server has a different one, as on a cluster made before the patch
# (then recreate it: deploy/kind/down.sh && deploy/kind/up.sh).
check_the_api_server_memory() {
    local want got runtime
    want="$(awk '/name: GOMEMLIMIT/ { getline; print $2 }' "$kind_dir/kubeadm-patches/kube-apiserver+strategic.yaml")"
    got="$(k -n kube-system get pod "kube-apiserver-$cluster_name-control-plane" \
        -o jsonpath='{.spec.containers[0].env[?(@.name=="GOMEMLIMIT")].value}')"
    runtime="$(k get --raw /metrics | awk '$1 == "go_gc_gomemlimit_bytes" { printf "%d", $2 }')"
    echo "kube-apiserver: GOMEMLIMIT '$got' in its pod, $runtime bytes in its runtime; the patch says '$want'"
    if [ -z "$want" ] || [ "$got" != "$want" ] || [ "$runtime" != "$(( ${want%MiB} * 1024 * 1024 ))" ]; then
        echo "the API server has no GOMEMLIMIT of $want; recreate the cluster: deploy/kind/down.sh && deploy/kind/up.sh" >&2
        return 1
    fi
}

# The steady load of tests/load/rollout.js (50 searches a second for 120 s, unless a rate and a duration are given), from
# k6 in a container on the host's network, through the front door at https://localhost:8443, as a browser comes in.
# Runs in the background:
#   start_load <directory> [<rate> <duration>]   writes k6's output to <directory>/k6.txt and sets load_pid and
#                                                load_started ($SECONDS); e.g. start_load "$work" 200 330s
#   finish_load              waits for k6, prints its summary and returns its exit code (99: a threshold failed)
#   stop_load                stops k6 if it still runs; each script's EXIT trap calls it
# The container has a name of its own, so a run whose script was killed (and could not stop it) is removed by the next.
# k6 checks the front door's certificate against the cluster's CA: Go, which k6 is written in, takes its trusted roots
# from SSL_CERT_FILE when it is set (https://pkg.go.dev/crypto/x509#SystemCertPool).
# Writes the cluster's CA, which signed the front door's certificate, to <directory>/ca.crt, for k6 in a container to
# mount: the image's user (k6, uid 12345) reads it, and mktemp -d makes a directory only its owner can open.
front_door_ca() { # <directory>
    k get secret newstore-ca -n cert-manager -o jsonpath='{.data.tls\.crt}' | base64 -d > "$1/ca.crt"
    chmod 755 "$1"
    chmod 644 "$1/ca.crt"
}
load_pid=""
load_started=0
load_dir=""
load_container=newstore-rollout-k6
start_load() {
    load_dir="$1"
    local rate="${2:-50}" duration="${3:-120s}"
    front_door_ca "$load_dir"
    # Pulled first, so the load starts when load_started says, not after a download.
    docker pull --quiet "$K6_IMAGE" > /dev/null
    docker rm -f "$load_container" > /dev/null 2>&1 || true
    docker run --rm --name "$load_container" --network host \
        -v "$repo_root/tests/load:/scripts:ro" -v "$load_dir:/ca:ro" -e SSL_CERT_FILE=/ca/ca.crt \
        "$K6_IMAGE" run --quiet --no-color '--summary-trend-stats=med,p(95),p(99),max' \
        -e "RATE=$rate" -e "DURATION=$duration" /scripts/rollout.js \
        > "$load_dir/k6.txt" 2>&1 &
    load_pid=$!
    load_started=$SECONDS
    echo "k6 runs rollout.js ($K6_IMAGE): $rate requests a second for $duration to https://localhost:8443/api/videos"
}
finish_load() {
    local code=0
    wait "$load_pid" || code=$?
    load_pid=""
    echo "--- k6's summary (exit code $code, $((SECONDS - load_started)) s after the load started):"
    cat "$load_dir/k6.txt"
    return "$code"
}
stop_load() {
    [[ -n "$load_pid" ]] && kill "$load_pid" 2> /dev/null || true
    load_pid=""
    docker rm -f "$load_container" > /dev/null 2>&1 || true
}
# Why containers restarted: for each line "<namespace>/<pod>/<container> …" of a file, the container's last
# termination (reason, exit code, start and end), the last 80 lines of its previous run's log, and the pod's events.
explain_restarts() { # <file>
    local key namespace pod container
    while read -r key _; do
        namespace="${key%%/*}" pod="${key#*/}" container="${pod#*/}" pod="${pod%%/*}"
        echo "--- $namespace/$pod, container $container: its last termination"
        k -n "$namespace" get pod "$pod" -o json 2> /dev/null | jq -c --arg c "$container" \
            '.status.containerStatuses[]? | select(.name == $c) | .lastState.terminated // "none"' || echo "the pod is gone"
        echo "--- its previous run's log, the last 80 lines"
        k -n "$namespace" logs "$pod" -c "$container" --previous --timestamps --tail=80 2>&1 || true
        echo "--- its events"
        k -n "$namespace" get events --field-selector "involvedObject.name=$pod" --sort-by=.lastTimestamp \
            -o custom-columns='TIME:.lastTimestamp,TYPE:.type,REASON:.reason,MESSAGE:.message' 2>&1 || true
    done < "$1"
}
# deploy/kind/k6-job.yaml as JSON (the Mac has no yq; Ruby reads YAML, as the chart checks do).
k6_job_json() {
    # shellcheck disable=SC2016 # $stdin is Ruby's
    ruby -ryaml -rjson -e 'puts JSON.generate(YAML.safe_load($stdin.read))' < "$kind_dir/k6-job.yaml"
}
# The Job's environment that has a value of its own (not one from a Secret): one NAME=value a line.
k6_job_env() {
    k6_job_json | jq -r '.spec.template.spec.containers[0].env[] | select(has("value")) | "\(.name)=\(.value)"'
}
# The environment k6-front-door.sh gives the same script: the Job's, without the Job's own STEADY_VUS, so the front door's
# steady load gets the VUs its bound needs (last-copy.js) and the Job keeps its 200 (the owner, 2026-12-23).
k6_front_door_env() {
    k6_job_env | grep -v '^STEADY_VUS='
}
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
# Whether the Job k6 blocks kind-smoke on a runner in this cloud: everywhere but AWS, where the pod network between the
# gateway and the Job's pod stalls in the burst (#261; ADR 0036). An empty or unknown cloud blocks: the rule fails closed.
job_blocks() { # <cloud>
    [ "${1:-}" != AWS ]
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
# The CPU models on which compose-smoke's load test only warns about its latency (the owner, 2026-12-23; ADR 0036, "The
# slowest runner warns"): the steady and the burst's p99 and the drops are printed against their bounds, and correctness
# still gates. One model a line, exactly as runner_cpu_model prints it; add or remove one only with runs that show it.
#   AMD EPYC 7763: in run 51418408615 attempt 4 the stack completed about 165 to 205 buys a second of the 300 offered,
#   steady p99 5.10 s and 605 arrivals dropped, while every copy sold right; the same code passed on five other runners.
slow_cpu_models() {
    cat <<'MODELS'
AMD EPYC 7763 64-Core Processor
MODELS
}
# The LATENCY_BOUNDS compose-smoke runs last-copy.js with on a runner of this CPU model: report on a model of
# slow_cpu_models, on everywhere else. An empty model (lscpu unreadable) gets on: the rule fails closed, as job_blocks does.
compose_latency_bounds() { # <CPU model>
    if [ -n "${1:-}" ] && slow_cpu_models | grep -qxF -- "$1"; then echo report; else echo on; fi
}
# Prints, from k6's summary export, each latency of last-copy.js that does not gate this run next to its bound: kind's
# burst everywhere (LATENCY_BOUNDS=steady) and all three on a slow CPU model's compose-smoke (LATENCY_BOUNDS=report;
# ADR 0036). Then one GitHub Actions warning that names the runner and every value at or over its bound, and one for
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
# How long since the load started, for the log: "+37 s".
since_load() { echo "+$((SECONDS - load_started)) s"; }

# The autoscalers of newstore that are not at their minimum (ADR 0035): an HPA (KEDA's among them) that wants more
# copies than its minimum, or whose Deployment has a different number ready. One line each,
# "<hpa> wants=<n> ready=<n> min=<n>"; nothing when every autoscaler is at its minimum.
autoscalers_off_minimum() {
    { k -n newstore get hpa -o json; k -n newstore get deploy -o json; } | jq -rs '
        (.[1].items | map({(.metadata.name): (.status.readyReplicas // 0)}) | add // {}) as $ready
        | .[0].items[] | .spec.minReplicas as $min | .spec.scaleTargetRef.name as $target
        | select(.status.desiredReplicas != $min or ($ready[$target] // 0) != $min)
        | "\(.metadata.name) wants=\(.status.desiredReplicas) ready=\($ready[$target] // 0) min=\($min)"'
}
# Waits up to <seconds> for every autoscaler of newstore to be at its minimum; returns 1, with the ones that are not,
# when the time runs out. An HPA removes a copy only after its highest wish of the last 300 s has fallen (the default
# stabilization window, https://kubernetes.io/docs/tasks/run-application/horizontal-pod-autoscale/#default-behavior),
# so a wait after a load takes about 5 minutes.
wait_for_autoscalers_at_minimum() { # <seconds>
    local started=$SECONDS off
    while :; do
        off="$(autoscalers_off_minimum)" || off="the HPAs of newstore could not be read"
        [ -z "$off" ] && break
        if (( SECONDS - started >= $1 )); then
            echo "not every autoscaler of newstore is at its minimum after $1 s:" >&2
            echo "$off" >&2
            return 1
        fi
        sleep 10
    done
    echo "every autoscaler of newstore is at its minimum ($((SECONDS - started)) s waited)"
}

# Applies the manifest on stdin, as `k apply -f -` does, and tries again while a namespace's quota refuses it
# ("exceeded quota"), every quota_retry_interval seconds, for up to <seconds> (360 by default: a little over an HPA's
# 300 s scale-down window, in which a copy it added for a service's start holds the quota's headroom). Each try it waits
# for says why on stderr. Any other error fails at once, and so does a refusal after the bound. For the check pods of
# check-data.sh and kind-smoke's gateway-fence step, which start one pod at a time (ADR 0035).
quota_retry_interval=10
apply_within_quota() { # [<seconds>] < manifest
    local bound="${1:-360}" started=$SECONDS manifest out
    manifest="$(cat)"
    while :; do
        if out="$(k apply -f - <<< "$manifest" 2>&1)"; then
            echo "$out"
            return 0
        fi
        if ! grep -q "exceeded quota" <<< "$out"; then
            echo "$out" >&2
            return 1
        fi
        if (( SECONDS - started >= bound )); then
            echo "$out" >&2
            echo "the quota still refuses it after $((SECONDS - started)) s; the autoscalers' extra copies hold its headroom" >&2
            return 1
        fi
        echo "the quota refuses it for now, $((SECONDS - started)) s waited: $(grep -o 'exceeded quota.*' <<< "$out" | head -n 1)" >&2
        sleep "$quota_retry_interval"
    done
}

# KEDA's HPA for delivery as JSON on stdin: prints the copies its kafka metric alone asks for, by the HPA's own rule,
# desiredReplicas = ceil[currentReplicas * (currentMetricValue / desiredMetricValue)]
# (https://kubernetes.io/docs/tasks/run-application/horizontal-pod-autoscale/#algorithm-details), capped at its
# maximum. The values are Kubernetes quantities ("25", "500m"). 0 while KEDA has no lag reading yet. Whatever CPU asks.
lag_wants() {
    jq -r '
        def number: capture("^(?<n>[0-9.]+)(?<u>[mkMG]?)$") | (.n | tonumber) * ({"": 1, m: 0.001, k: 1000, M: 1000000, G: 1000000000}[.u]);
        ([.status.currentMetrics[]? | select(.type == "External") | .external.current.averageValue | number] | first // 0) as $now
        | ([.spec.metrics[] | select(.type == "External") | .external.target.averageValue | number] | first) as $target
        | ((.status.currentReplicas // 0) * $now / $target | ceil) as $wants
        | [$wants, .spec.maxReplicas] | min'
}
# Waits up to <seconds> until Delivery's lag alone asks for <copies> (lag_wants, read every lag_poll_interval seconds
# from keda-hpa-delivery); fails when it never does, even if CPU has already brought the copies. The autoscalers' proof
# judges the lag trigger with it, so the order in which the two triggers move does not matter (ADR 0035).
lag_poll_interval=5
wait_for_lag_to_want() { # <copies> <seconds>
    local copies="$1" bound="$2" started=$SECONDS hpa wants most=0
    while :; do
        hpa="$(k -n newstore get hpa keda-hpa-delivery -o json)"
        wants="$(lag_wants <<< "$hpa")"
        (( wants > most )) && most=$wants
        if (( wants >= copies )); then
            echo "the lag asks for $copies copies after $((SECONDS - started)) s ($(jq -r '[.status.currentMetrics[]? | select(.type == "External") | .external.current.averageValue] | first' <<< "$hpa") a copy with $(jq -r '.status.currentReplicas' <<< "$hpa") copies)"
            return 0
        fi
        if (( SECONDS - started >= bound )); then
            echo "the lag never asked for $copies copies within $bound s (at most $most), whatever CPU did" >&2
            return 1
        fi
        sleep "$lag_poll_interval"
    done
}

# Tempo's GOMEMLIMIT, as check_the_api_server_memory checks the API server's: the value deploy/helm/addons/tempo.yaml
# gives, in the running pod's spec and in its Go runtime (go_gc_gomemlimit_bytes on its /metrics, through a
# port-forward). Fails when any of the three differs.
check_tempo_memory() {
    local want got runtime="" pf
    want="$(awk '/name: GOMEMLIMIT/ { getline; print $2 }' "$repo_root/deploy/helm/addons/tempo.yaml")"
    got="$(k -n observability get pod tempo-0 -o jsonpath='{.spec.containers[?(@.name=="tempo")].env[?(@.name=="GOMEMLIMIT")].value}')"
    k -n observability port-forward pod/tempo-0 13200:3200 > /dev/null 2>&1 &
    pf=$!
    for _ in $(seq 1 30); do
        runtime="$(curl -fsS http://127.0.0.1:13200/metrics 2> /dev/null | awk '$1 == "go_gc_gomemlimit_bytes" { printf "%d", $2 }')" \
            && [ -n "$runtime" ] && break
        sleep 1
    done
    kill "$pf" 2> /dev/null || true
    echo "tempo: GOMEMLIMIT '$got' in its pod, ${runtime:-no} bytes in its runtime; tempo.yaml says '$want'"
    if [ -z "$want" ] || [ "$got" != "$want" ] || [ "$runtime" != "$(( ${want%MiB} * 1024 * 1024 ))" ]; then
        echo "Tempo does not run with the GOMEMLIMIT of $want" >&2
        return 1
    fi
}

# Compose and the cluster use the same ports and the same memory, so they never run together (AGENTS.md, "Cluster").
# compose.yaml names its project newstore, so this finds the stack whichever checkout started it. An image that
# Compose built carries the project label too, and a container run from it with plain `docker run` inherits it, so
# only a container Compose itself created counts: those also carry com.docker.compose.container-number.
refuse_beside_compose() {
    if [ -n "$(docker ps -q --filter label=com.docker.compose.project=newstore \
        --filter label=com.docker.compose.container-number)" ]; then
        echo "The Compose stack is running. Stop it first: docker compose down" >&2
        exit 1
    fi
}
