# shellcheck shell=bash disable=SC2034 # the variables are for the scripts that source this file
# Shared by the scripts in deploy/kind/. Source it; it does nothing on its own.
# Written for bash 3.2 (the Mac's /bin/bash) as well as CI's bash 5: no associative arrays, no mapfile.

kind_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo_root="$(cd "$kind_dir/../.." && pwd)"
# What CI's load-test steps share on Compose and on kind (the runner's cloud and CPU model, the slow models, the report).
# shellcheck source=../../tests/load/lib.sh
. "$repo_root/tests/load/lib.sh"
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

# Each node's share of the VM's memory for pods, in MiB (Global Constraints of the Phase 5 plan; .claude/rules/cluster.md, "The fence").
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
#   start_load <directory> [<rate> <duration>]   writes k6's output to <directory>/k6.txt and its summary export to
#                                                <directory>/out/summary.json, and sets load_pid and load_started
#                                                ($SECONDS); e.g. start_load "$work" 200 330s
#   finish_load              waits for k6, prints its summary and returns its exit code (99: a threshold failed)
#   stop_load                stops k6 if it still runs; each script's EXIT trap calls it
# load_dropped_arrivals, set before start_load, is rollout.js's DROPPED_ARRIVALS: gate (the default: a dropped arrival
# fails k6) or report (k6 cannot fail on one, and judge_load warns instead). dropped_arrivals_for picks it.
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
load_dropped_arrivals=gate
# rollout.js's DROPPED_ARRIVALS for a proof: report only for the drain (rollout-proof.sh --drain; the owner, 2026-12-30,
# #258), gate for everything else. Anything but "true" is not the drain: the rule fails closed.
dropped_arrivals_for() { # <with_drain: true or false>
    if [ "${1:-}" = true ]; then echo report; else echo gate; fi
}
start_load() {
    load_dir="$1"
    local rate="${2:-50}" duration="${3:-120s}"
    front_door_ca "$load_dir"
    # Where k6 writes its summary export: the image's user (k6, uid 12345) must be able to write there.
    mkdir -p "$load_dir/out"
    chmod 777 "$load_dir/out"
    # Pulled first, so the load starts when load_started says, not after a download.
    docker pull --quiet "$K6_IMAGE" > /dev/null
    docker rm -f "$load_container" > /dev/null 2>&1 || true
    docker run --rm --name "$load_container" --network host \
        -v "$repo_root/tests/load:/scripts:ro" -v "$load_dir:/ca:ro" -v "$load_dir/out:/out" \
        -e SSL_CERT_FILE=/ca/ca.crt "$K6_IMAGE" run --quiet --no-color '--summary-trend-stats=med,p(95),p(99),max' \
        --summary-export=/out/summary.json \
        -e "RATE=$rate" -e "DURATION=$duration" -e "DROPPED_ARRIVALS=$load_dropped_arrivals" /scripts/rollout.js \
        > "$load_dir/k6.txt" 2>&1 &
    load_pid=$!
    load_started=$SECONDS
    echo "k6 runs rollout.js ($K6_IMAGE): $rate requests a second for $duration to https://localhost:8443/api/videos" \
        "(dropped arrivals: $load_dropped_arrivals)"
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
# Judges a run of rollout.js from k6's exit code and its summary export, and prints its counts on every run, 0 dropped
# included, so a log shows the trend:
#   k6's result: <n> requests, <n> failed, <n> with a 5xx; <n> of <n> arrivals dropped; the slowest request <ms> ms
# It fails (returns 1 and says why) when k6 exited with any code but 0, the summary cannot be read, or a request failed
# or was a 5xx. A dropped arrival fails it too with gate. With report (the drain; the owner, 2026-12-30, #258) it is a
# GitHub Actions warning instead, which names the runner (its cloud and CPU model), the count and the slowest request.
# The summary is k6's --summary-export, as grafana/k6:2.4.0 writes it (measured against a stand-in server): counts under
# .metrics[<name>].count, times in milliseconds, and http_req_failed's failed requests as .passes (the samples that were
# true). The arrivals are the iterations k6 started and the ones it dropped. Each count must be there, or the run is not
# judged. k6 writes its built-in metrics (http_reqs, http_req_failed, iterations, http_req_duration) once a request has
# run; dropped_iterations and server_errors appear at 0 only because rollout.js gives each a threshold.
judge_load() { # <k6 exit code> <summary export> <gate or report> <runner, as runner_named prints it>
    local code="$1" summary="$2" drops="$3" runner="$4" counts requests failed errors dropped iterations slowest bad=0
    case "$drops" in
        gate | report) ;;
        *) echo "judge_load: dropped arrivals are gate or report, not '$drops'" >&2; return 2 ;;
    esac
    if ! counts="$(jq -er '.metrics
            | [.http_reqs.count, .http_req_failed.passes, .server_errors.count, .dropped_iterations.count,
               .iterations.count, .http_req_duration.max]
            | if all(type == "number") then "\(.[0]) \(.[1]) \(.[2]) \(.[3]) \(.[4]) \(.[5] * 10 | floor / 10)" else empty end' \
            "$summary" 2> /dev/null)"; then
        echo "k6's summary export ($summary) cannot be read, so the run cannot be judged"
        return 1
    fi
    read -r requests failed errors dropped iterations slowest <<< "$counts"
    echo "k6's result: $requests requests, $failed failed, $errors with a 5xx; $dropped of $((iterations + dropped)) arrivals dropped; the slowest request $slowest ms"
    if [ "$code" != 0 ]; then
        echo "k6 exited with $code: a threshold it gates on failed, or k6 did not finish (its summary is above)"
        bad=1
    fi
    if [ "$failed" != 0 ] || [ "$errors" != 0 ]; then
        echo "$failed request(s) failed, $errors with a 5xx: a failed request fails the run"
        bad=1
    fi
    if [ "$dropped" != 0 ] && [ "$drops" = gate ]; then
        echo "$dropped arrival(s) dropped: here a dropped arrival fails the run"
        bad=1
    fi
    if [ "$bad" = 0 ] && [ "$dropped" != 0 ]; then
        echo "::warning title=The drain proof dropped arrivals (#258)::$runner: $dropped of $((iterations + dropped)) arrivals dropped, the slowest request $slowest ms. No request failed and none was a 5xx; in the drain proof a dropped arrival warns and does not fail, the rolling restart's in the same run too, since one load covers both (the owner, 2026-12-30)."
    fi
    return "$bad"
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
# Whether the Job k6 blocks kind-smoke on a runner in this cloud: everywhere but AWS, where the pod network between the
# gateway and the Job's pod stalls in the burst (#261; ADR 0036). An empty or unknown cloud blocks: the rule fails closed.
job_blocks() { # <cloud>
    [ "${1:-}" != AWS ]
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

# The nodes' memory, for CI's record (ADR 0039's note of 2027-01-02): each node's and every pod's memory in use
# (metrics-server), and each node's "Allocated resources", the requests and limits the scheduler has placed there against
# its allocatable share (the fence, ADR 0028). It prints what it can and never fails.
show_nodes_memory() {
    k top nodes || true
    k top pods -A --sort-by=memory || true
    k describe nodes | awk '/^Name:/ { print } /^Allocated resources:/ { shown = 1 }
        shown && /^[^ ]/ && !/^Allocated resources:/ { shown = 0 } shown { print }' || true
}

# PostgreSQL's client connections now, counted by role (pg_stat_activity's usename), read in the instance pod as
# check-data.sh reads max_connections: no credential leaves the cluster. Under its heading it prints one line per role,
# or what went wrong, in the same stream; it never fails.
show_connections_by_role() {
    local primary rows
    echo "Postgres client connections by role (pg_stat_activity):"
    if ! primary="$(k -n data get cluster postgres -o jsonpath='{.status.currentPrimary}' 2>&1)" || [ -z "$primary" ]; then
        echo "  could not read the Postgres primary's name: ${primary:-(empty)}"
        return 0
    fi
    if rows="$(k -n data exec "$primary" -c postgres -- psql -At -F ' ' -c "SELECT usename, count(*) FROM pg_stat_activity
        WHERE backend_type = 'client backend' GROUP BY usename ORDER BY usename" 2>&1)"; then
        echo "${rows:-  no client connection}"
    else
        echo "  psql in $primary failed: $rows"
    fi
}

# Compose and the cluster use the same ports and the same memory, so they never run together (AGENTS.md, "On the Mac").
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
