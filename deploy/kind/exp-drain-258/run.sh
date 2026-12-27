#!/usr/bin/env bash
# Experiment 1 of issue #258, on the branch exp/drain-258 only (never merged, never a pull request).
#
# On a fresh cluster up with --values load, one steady load of rollout.js's searches (50 a second through
# https://localhost:8443, tests/load/exp-drain-258.js) for $duration seconds, and during it one eviction at a time, each
# waited to its replacement being ready, at least 45 s apart:
#   1 Redis; 2 the collector; 3 the Envoy Gateway controller's copy on newstore-worker2; 4 the Envoy proxy on
#   newstore-worker2; 5 one gateway pod; 6 one catalog pod (5 and 6 on newstore-worker2 when one is there); 7 Keycloak;
#   8 kubectl drain newstore-worker2 (it cordons, then evicts every other pod at once, as rollout-proof.sh drains), then
#   uncordon.
# Each single eviction goes through the Eviction API, as kubectl drain's do, so a budget is respected.
#
# Everything is recorded on the runner's clock (the kind nodes are containers on the same kernel) into <out>, which
# the workflow keeps as an artifact:
#   k6/requests.log      one line per request: t0 and t1 (ms), the phases, the status and the X-Trace-Id
#   k6/k6.json.gz        every sample k6 emits (--out json), each dropped arrival among them; k6/k6.txt its summary
#   logs/                every line of every container in envoy-gateway-system (both proxies, both controllers), of
#                        gateway and catalog, and of kube-proxy and kindnet, with the container runtime's timestamps
#   watch/pods.jsonl     every change of every pod, with the time it reached the runner; watch/events.jsonl the same
#                        for events
#   pressure.jsonl       once a second: the runner's /proc/pressure and CPU, each node's cgroups (sampler.py)
#   pg/activity.txt      once a second: pg_stat_activity for the role catalog
#   steps/               what each step evicted and when (steps.jsonl, timeline.txt), and the drain's output
#   final/               the events, pods, autoscalers and nodes at the end
# Nothing here changes a chart. The one runtime setting it switches on is request logging for gateway and catalog,
# with kubectl set env: JSON console logs with scopes (the trace id) and Microsoft.AspNetCore.Hosting at Information.
#
# Experiment 2 (EXP_ARM set): steps 1 to 7 are dropped; a 45 s baseline, then step 8 by arm, for a 420 s load:
#   control  the drain as above, unchanged;
#   held     the replacements kept from starting: newstore-worker (the kept worker) is cordoned first, so nothing
#            evicted can be scheduled (the control plane node keeps its taint); the drain evicts what the budgets allow
#            and retries the rest until its 90 s timeout; both workers stay cordoned until 90 s after the drain began,
#            then both are uncordoned and every replacement starts at once;
#   pool     the drain as in control, with Catalog's PostgreSQL pool at $pool_size instead of 5 for the run: a copy of
#            its connection string with that Maximum Pool Size, in a Secret of its own that the Deployment is pointed at.
# It also records, in every arm, the side on which the gateway's wait for Catalog is spent: packet captures of every
# node's pod traffic to port 8080 (SYN, FIN, RST and each request's and response's first packet) and of DNS, from the
# workers' network namespaces (net/), and in Catalog the categories Microsoft.EntityFrameworkCore.Database.Connection
# (Debug: each wait for a pooled connection) and Microsoft.AspNetCore.Server.Kestrel.Connections (Debug: each accepted
# connection).
#
# Usage: deploy/kind/exp-drain-258/run.sh <out>          (EXP_ARM=control|held|pool for experiment 2)
#   and, started by itself: run.sh record-pods|record-events|follow-logs|record-pg <out>
set -uo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=../lib.sh
. "$here/../lib.sh"

mode=main
case "${1:-}" in
    record-pods | record-events | follow-logs | record-pg) mode="$1"; shift ;;
esac
out="${1:?usage: run.sh <out>}"
drained=newstore-worker2
kept=newstore-worker
arm="${EXP_ARM:-}"
case "$arm" in
    "" | control | held | pool) ;;
    *) echo "EXP_ARM must be control, held or pool, not '$arm'" >&2; exit 2 ;;
esac
duration=720
[[ -n "$arm" ]] && duration=420
rate=50
# Catalog's pool in the arm pool: the largest that fits Postgres's max_connections by check-budget.sh's count at the
# 3 Catalog pods the drain reached in experiment 1 (experiment-2.md has the arithmetic).
pool_size=8
# The arm held: how long both workers stay cordoned after the drain begins.
hold=90

now() { date -u +%s.%3N; }
# Each line of stdin with the time it arrived.
stamp() { while IFS= read -r line; do printf '%s %s\n' "$(now)" "$line"; done; }
mark() { printf '%s +%ss %s\n' "$(now)" "$((SECONDS - ${load_started:-$SECONDS}))" "$*" | tee -a "$out/steps/timeline.txt"; }

# --- The recorders. Each runs in a session of its own (setsid), so stopping its group stops its children too.

record_pods() {
    while [[ ! -e "$out/stop" ]]; do
        k get pods -A --watch --output-watch-events -o json 2>> "$out/watch/pods.err" | jq -c --unbuffered '
            {t: now, type, ns: .object.metadata.namespace, pod: .object.metadata.name, uid: .object.metadata.uid,
             hash: .object.metadata.annotations["kubernetes.io/config.hash"],
             node: .object.spec.nodeName, ip: .object.status.podIP, phase: .object.status.phase,
             owner: ((.object.metadata.ownerReferences // [])[0] | if . == null then null else "\(.kind)/\(.name)" end),
             created: .object.metadata.creationTimestamp, deleting: .object.metadata.deletionTimestamp,
             ready: ([.object.status.conditions[]? | select(.type == "Ready") | .status] | first),
             conditions: [.object.status.conditions[]? | {type, status, at: .lastTransitionTime}],
             containers: [.object.status.containerStatuses[]? | {name, ready, restarts: .restartCount,
                 state: (.state | keys[0]), reason: (.state | to_entries[0].value.reason)}]}' >> "$out/watch/pods.jsonl"
        sleep 1
    done
}

record_events() {
    while [[ ! -e "$out/stop" ]]; do
        k get events -A --watch --output-watch-events -o json 2>> "$out/watch/events.err" | jq -c --unbuffered '
            {t: now, type, ns: .object.metadata.namespace, kind: .object.involvedObject.kind,
             name: .object.involvedObject.name, reason: .object.reason, level: .object.type, message: .object.message,
             count: .object.count, first: .object.firstTimestamp, last: .object.lastTimestamp,
             eventTime: .object.eventTime, component: (.object.source.component // .object.reportingComponent),
             host: .object.source.host}' >> "$out/watch/events.jsonl"
        sleep 1
    done
}

# Every container of these pods, followed from its first line. A follower that has ended while its container still
# runs, or whose file has not grown for 20 s although its container writes every request (the kubelet rotates a
# container's log at 10 MiB), is started again from the last time in its file; the analysis drops the repeated lines.
follow_logs() {
    local spec ns selector pod container restarts key file pidfile pid last stale
    local -a args since
    mkdir -p "$out/logs/.pids"
    while [[ ! -e "$out/stop" ]]; do
        for spec in "envoy-gateway-system|" "newstore|app.kubernetes.io/name in (gateway,catalog)" \
            "kube-system|k8s-app=kube-proxy" "kube-system|app=kindnet"; do
            ns="${spec%%|*}" selector="${spec#*|}"
            args=()
            [[ -n "$selector" ]] && args=(-l "$selector")
            while read -r pod container restarts; do
                key="$ns.$pod.$container.$restarts"
                file="$out/logs/$key.log"
                pidfile="$out/logs/.pids/$key"
                pid="$(cat "$pidfile" 2> /dev/null || true)"
                stale=false
                if [[ -n "$pid" ]] && kill -0 "$pid" 2> /dev/null; then
                    case "$container" in
                        envoy | gateway | catalog)
                            [[ -s "$file" ]] && (( $(date +%s) - $(stat -c %Y "$file") > 20 )) && stale=true ;;
                    esac
                    [[ "$stale" == true ]] || continue
                    kill "$pid" 2> /dev/null || true
                fi
                since=()
                last=""
                if [[ -s "$file" ]]; then
                    last="$(tac "$file" | grep -a -m 1 '^20' | cut -d' ' -f1)"
                    [[ -n "$last" ]] && since=(--since-time="$last")
                    echo "--- follower restarted at $(date -u +%FT%T.%NZ) (stale: $stale) from ${last:-the start}" >> "$file"
                fi
                k -n "$ns" logs --follow --timestamps "${since[@]}" "$pod" -c "$container" >> "$file" 2>&1 &
                echo "$!" > "$pidfile"
            done < <(k -n "$ns" get pods "${args[@]}" -o json 2> /dev/null | jq -r '.items[] | .metadata.name as $pod
                | .status.containerStatuses[]? | select(.state.running) | "\($pod) \(.name) \(.restartCount)"')
        done
        sleep 2
    done
}

# pg_stat_activity of Catalog's role once a second, from the primary's own psql (as `kubectl cnpg psql` does), one
# line a second: time|backends|active|idle|idle in transaction|each backend as client/pid/state/wait/ms in its query|
# every backend of every role (against max_connections).
record_pg() {
    local primary query
    query="$(cat <<'SQL'
select to_char(clock_timestamp() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
       count(*),
       count(*) filter (where state = 'active'),
       count(*) filter (where state = 'idle'),
       count(*) filter (where state like 'idle in transaction%'),
       coalesce(string_agg(concat_ws('/', coalesce(host(client_addr), 'local'), pid, state,
                coalesce(wait_event_type || ':' || wait_event, '-'),
                round(extract(epoch from clock_timestamp() - query_start) * 1000)), ' '), ''),
       (select count(*) from pg_stat_activity)
from pg_stat_activity
where usename = 'catalog'
SQL
)"
    while [[ ! -e "$out/stop" ]]; do
        primary="$(k -n data get pods -l cnpg.io/cluster=postgres -o jsonpath='{.items[0].metadata.name}')"
        # The query is bash's $1 in the pod, so no quoting reaches it.
        # shellcheck disable=SC2016
        k -n data exec "$primary" -c postgres -- bash -c \
            'while :; do psql -X -A -t -F "|" -c "$1" 2>&1; sleep 1; done' _ "$query" >> "$out/pg/activity.txt" 2>&1
        echo "$(now) the exec in $primary ended; again in 2 s" >> "$out/pg/activity.txt"
        sleep 2
    done
}

case "$mode" in
    record-pods) record_pods; exit 0 ;;
    record-events) record_events; exit 0 ;;
    follow-logs) follow_logs; exit 0 ;;
    record-pg) record_pg; exit 0 ;;
esac

# --- The experiment.

mkdir -p "$out"/{steps,watch,logs,pg,k6,ca,final,recorders,net}
recorders=()
captures=()
k6_container=exp-drain-258-k6
k6_pid=""
cordoned=false
kept_cordoned=false
stop_recorders() {
    local pid
    touch "$out/stop"
    for pid in "${recorders[@]}"; do
        kill -TERM -- "-$pid" 2> /dev/null || kill -TERM "$pid" 2> /dev/null || true
    done
    recorders=()
}
# Each capture runs as `sudo nsenter … tcpdump`: its CPU time from /proc (utime and stime, in clock ticks), then SIGINT,
# on which tcpdump writes out what it holds and exits.
stop_captures() {
    local entry node sudo_pid child ticks
    for entry in "${captures[@]}"; do
        node="${entry%%:*}" sudo_pid="${entry#*:}"
        child="$(pgrep -P "$sudo_pid" | head -n 1)"
        if [[ -n "$child" ]]; then
            ticks="$(awk '{ print $14 + $15 }' "/proc/$child/stat" 2> /dev/null || echo 0)"
            echo "$node: tcpdump used $(awk -v t="$ticks" -v hz="$(getconf CLK_TCK)" 'BEGIN { printf "%.2f", t / hz }') CPU seconds" \
                | tee -a "$out/net/cost.txt"
            sudo -n kill -INT "$child" 2> /dev/null || true
        fi
    done
    sleep 2
    captures=()
}
cleanup() {
    [[ "$cordoned" == true ]] && k uncordon "$drained" > /dev/null 2>&1
    [[ "$kept_cordoned" == true ]] && k uncordon "$kept" > /dev/null 2>&1
    [[ -n "$k6_pid" ]] && docker rm -f "$k6_container" > /dev/null 2>&1
    stop_captures
    stop_recorders
}
trap cleanup EXIT
# Pod traffic to port 8080 and DNS in a node's network namespace (the pods' veths and the node's eth0 are there), as
# pcap on stdout: SYN, FIN and RST, and the first packet of each request ("GET ") and response ("HTTP"), whole, so the
# request's traceparent header is in it; and every DNS packet. LINUX_SLL2 keeps the interface of each packet.
start_capture() { # <node>
    local pid filter
    pid="$(docker inspect -f '{{.State.Pid}}' "$1")"
    filter='(tcp port 8080 and ((tcp[tcpflags] & (tcp-syn|tcp-fin|tcp-rst) != 0) or (tcp[((tcp[12:1] & 0xf0) >> 2):4] = 0x47455420) or (tcp[((tcp[12:1] & 0xf0) >> 2):4] = 0x48545450))) or udp port 53'
    sudo -n nsenter -t "$pid" -n tcpdump -i any -y LINUX_SLL2 -s 0 -B 32768 -U -n -w - "$filter" \
        > "$out/net/$1.pcap" 2> "$out/net/$1.err" &
    captures+=("$1:$!")
}
# The node's interfaces and routes (which veth leads to which pod address), for reading the captures.
node_network() { # <node>
    local pid
    pid="$(docker inspect -f '{{.State.Pid}}' "$1")"
    { sudo -n nsenter -t "$pid" -n ip -o link; echo "--- routes"; sudo -n nsenter -t "$pid" -n ip -4 route; } \
        > "$out/net/$1-links.txt" 2>&1
}
start_recorder() { # <mode>
    setsid "$here/run.sh" "$1" "$out" > "$out/recorders/$1.txt" 2>&1 &
    recorders+=("$!")
}
# A node's container cgroup on the runner: docker-<id>.scope with the systemd driver, <id> with cgroupfs.
node_cgroup() { # <node>
    local id
    id="$(docker inspect -f '{{.Id}}' "$1")"
    find /sys/fs/cgroup -maxdepth 4 -type d \( -name "docker-$id.scope" -o -name "$id" \) -print -quit 2> /dev/null
}
# The workload's selector, as k=v,k=v.
selector_of() { # <namespace> <kind/name>
    k -n "$1" get "$2" -o json | jq -r '.spec.selector.matchLabels | to_entries | map("\(.key)=\(.value)") | join(",")'
}
# "pod uid node" of a running pod of the selector that is not terminating, on <node> when one is there.
pick_pod() { # <namespace> <selector> <preferred node>
    k -n "$1" get pods -l "$2" -o json | jq -r --arg node "$3" '
        [.items[] | select(.metadata.deletionTimestamp == null and .status.phase == "Running")]
        | (map(select(.spec.nodeName == $node)) + .) | first // empty
        | "\(.metadata.name) \(.metadata.uid) \(.spec.nodeName)"'
}
# One eviction through the Eviction API (https://kubernetes.io/docs/concepts/scheduling-eviction/api-eviction/): a 429
# is a budget's refusal, tried again every 5 s for up to 120 s, as kubectl drain retries.
evict() { # <namespace> <pod>
    local started=$SECONDS answer
    while :; do
        if answer="$(printf '{"apiVersion":"policy/v1","kind":"Eviction","metadata":{"name":"%s","namespace":"%s"}}' "$2" "$1" \
            | k create --raw "/api/v1/namespaces/$1/pods/$2/eviction" -f - 2>&1)"; then
            return 0
        fi
        mark "  the eviction of $1/$2 was refused: $answer"
        (( SECONDS - started >= 120 )) && return 1
        sleep 5
    done
}
# Waits up to 300 s until the evicted pod is gone (no pod of that name and UID) and a pod of the selector made after
# the eviction is Ready. Prints "<gone at> <ready at> <new pod> <its node>", "never" for what did not happen.
wait_replaced() { # <namespace> <selector> <old pod> <old uid> <evicted at, epoch seconds>
    local started=$SECONDS gone="" ready="" line
    while (( SECONDS - started < 300 )); do
        if [[ -z "$gone" && "$(k -n "$1" get pod "$3" -o jsonpath='{.metadata.uid}' 2> /dev/null)" != "$4" ]]; then
            gone="$(now)"
        fi
        if [[ -z "$ready" ]]; then
            line="$(k -n "$1" get pods -l "$2" -o json | jq -r --arg old "$4" --argjson since "${5%.*}" '
                [.items[] | select(.metadata.uid != $old and .metadata.deletionTimestamp == null
                    and (.metadata.creationTimestamp | fromdateiso8601) >= $since - 1
                    and any(.status.conditions[]?; .type == "Ready" and .status == "True"))]
                | first // empty | "\(.metadata.name) \(.spec.nodeName)"')"
            [[ -n "$line" ]] && ready="$(now) $line"
        fi
        [[ -n "$gone" && -n "$ready" ]] && break
        sleep 1
    done
    echo "${gone:-never} ${ready:-never - -}"
}
wait_until() { # <$SECONDS value>
    (( $1 > SECONDS )) && sleep $(( $1 - SECONDS ))
    return 0
}
# One step: evict one pod of the workload, wait for its replacement, and write the step's line to steps.jsonl.
run_step() { # <n> <name> <namespace> <kind/name> [<preferred node>]
    local n="$1" name="$2" ns="$3" workload="$4" prefer="${5:-}" selector pod="" uid="" node="" at allowed outcome
    local gone ready_at new_pod new_node
    selector="$(selector_of "$ns" "$workload")"
    # An empty selector would match every pod of the namespace.
    [[ -n "$selector" ]] && read -r pod uid node <<< "$(pick_pod "$ns" "$selector" "$prefer")"
    if [[ -z "$pod" ]]; then
        mark "step $n ($name): no running pod of $ns/$workload ($selector); skipped"
        jq -nc --argjson n "$n" --arg name "$name" '{step: $n, name: $name, outcome: "no pod"}' >> "$out/steps/steps.jsonl"
        return
    fi
    at="$(now)"
    mark "step $n ($name): evicting $ns/$pod on $node"
    if evict "$ns" "$pod"; then
        allowed="$(now)"
        read -r gone ready_at new_pod new_node <<< "$(wait_replaced "$ns" "$selector" "$pod" "$uid" "$at")"
        outcome=evicted
        mark "step $n ($name): $pod gone at $gone; replacement $new_pod on $new_node ready at $ready_at"
    else
        allowed=never gone=never ready_at=never new_pod=- new_node=- outcome=refused
        mark "step $n ($name): every eviction of $pod was refused for 120 s; skipped"
    fi
    jq -nc --argjson n "$n" --arg name "$name" --arg ns "$ns" --arg workload "$workload" --arg pod "$pod" --arg uid "$uid" \
        --arg node "$node" --arg at "$at" --arg allowed "$allowed" --arg gone "$gone" --arg ready "$ready_at" \
        --arg new_pod "$new_pod" --arg new_node "$new_node" --arg outcome "$outcome" \
        '{step: $n, name: $name, ns: $ns, workload: $workload, pod: $pod, uid: $uid, node: $node, evict_at: $at,
          allowed_at: $allowed, gone_at: $gone, ready_at: $ready, new_pod: $new_pod, new_node: $new_node,
          outcome: $outcome}' >> "$out/steps/steps.jsonl"
}

echo "== The runner"
{
    echo "commit: ${GITHUB_SHA:-unknown}, run: ${GITHUB_RUN_ID:-local}/${GITHUB_RUN_ATTEMPT:-1}, cluster: ${EXP_CLUSTER:-1}"
    echo "cloud: $(runner_cloud), CPU model: $(runner_cpu_model), CPUs: $(nproc)"
    echo "kernel: $(uname -r)"
    free -m
    echo "k6: $K6_IMAGE; kubectl: $(kubectl version --client -o json | jq -r .clientVersion.gitVersion)"
} | tee "$out/runner.txt"

if [[ "$arm" == pool ]]; then
    echo "== Catalog's pool at $pool_size for the run: a copy of its connection string in catalog-db-exp"
    # The value never reaches the log: jq rewrites the string inside the Secret, and only the pool size is printed.
    k -n newstore get secret catalog-db -o json | jq --arg n "$pool_size" '
        {apiVersion, kind, type, metadata: {name: "catalog-db-exp", namespace: "newstore"},
         data: {"connection-string": (.data["connection-string"] | @base64d
            | sub("Maximum Pool Size=[0-9]+"; "Maximum Pool Size=\($n)") | @base64)}}' | k apply -f -
    echo "catalog-db-exp: Maximum Pool Size=$(k -n newstore get secret catalog-db-exp -o json \
        | jq -r '.data["connection-string"] | @base64d | capture("Maximum Pool Size=(?<n>[0-9]+)").n')"
    index="$(k -n newstore get deploy catalog -o json \
        | jq '.spec.template.spec.containers[0].env | map(.name) | index("ConnectionStrings__Catalog")')"
    # A wrong arm is worse than a failed job: without the variable the arm would run with the pool of 5.
    [[ "$index" =~ ^[0-9]+$ ]] || { echo "catalog's container has no ConnectionStrings__Catalog" >&2; exit 1; }
    k -n newstore patch deploy catalog --type=json -p "[{\"op\": \"replace\",
        \"path\": \"/spec/template/spec/containers/0/env/$index/valueFrom/secretKeyRef/name\", \"value\": \"catalog-db-exp\"}]"
fi

echo "== Request logging on for gateway and catalog (kubectl set env; no chart changes)"
for deployment in gateway catalog; do
    k -n newstore set env "deployment/$deployment" \
        Logging__Console__FormatterName=json \
        Logging__Console__FormatterOptions__IncludeScopes=true \
        Logging__Console__FormatterOptions__UseUtcTimestamp=true \
        "Logging__Console__FormatterOptions__TimestampFormat=yyyy-MM-dd'T'HH:mm:ss.ffffff'Z'" \
        Logging__LogLevel__Microsoft.AspNetCore.Hosting=Information
done
if [[ -n "$arm" ]]; then
    # Catalog's side of the gateway's wait: each accepted connection, and each wait for a pooled connection (EF Core
    # logs "Opening connection" and "Opened connection" around it).
    k -n newstore set env deployment/catalog \
        Logging__LogLevel__Microsoft.AspNetCore.Server.Kestrel.Connections=Debug \
        Logging__LogLevel__Microsoft.EntityFrameworkCore.Database.Connection=Debug
fi
for deployment in gateway catalog; do
    k -n newstore rollout status "deployment/$deployment" --timeout=300s
done
k wait --for=condition=Available deployment --all -A --timeout=300s > /dev/null
echo "every Deployment is Available"
if [[ -n "$arm" ]]; then
    # The Deployment's own selector: app.kubernetes.io/name=catalog alone also matches the migrate Job's pod.
    secrets="$(k -n newstore get pods -l "$(selector_of newstore deployment/catalog)" -o json \
        | jq -r '[.items[] | select(.metadata.deletionTimestamp == null and .status.phase == "Running")
            | .spec.containers[0].env[]
            | select(.name == "ConnectionStrings__Catalog") | .valueFrom.secretKeyRef.name] | unique | join(", ")')"
    echo "Catalog's pods read ConnectionStrings__Catalog from: $secrets"
    if [[ "$arm" == pool && "$secrets" != catalog-db-exp ]]; then
        echo "the arm pool needs every Catalog pod on catalog-db-exp" >&2
        exit 1
    fi
fi

echo "== The targets"
proxy="$(k -n envoy-gateway-system get deploy -o json | jq -r '.items[]
    | select(.spec.template.metadata.labels["app.kubernetes.io/component"] == "proxy") | "deployment/\(.metadata.name)"' | head -n 1)"
controller="$(k -n envoy-gateway-system get deploy -o json | jq -r '.items[]
    | select(.spec.template.metadata.labels["control-plane"] == "envoy-gateway") | "deployment/\(.metadata.name)"' | head -n 1)"
targets=(
    "1|redis|data|deployment/redis|"
    "2|collector|observability|deployment/collector|"
    "3|controller|envoy-gateway-system|${controller:-deployment/envoy-gateway}|$drained"
    "4|proxy|envoy-gateway-system|${proxy:-deployment/none}|$drained"
    "5|gateway|newstore|deployment/gateway|$drained"
    "6|catalog|newstore|deployment/catalog|$drained"
    "7|keycloak|identity|statefulset/keycloak|"
)
for target in "${targets[@]}"; do
    IFS='|' read -r n name ns workload prefer <<< "$target"
    selector="$(selector_of "$ns" "$workload" 2> /dev/null || true)"
    echo "step $n ($name): $ns/$workload, selector '${selector:-NOT FOUND}', pod now: $(pick_pod "$ns" "${selector:-none=none}" "$prefer" 2> /dev/null || true)"
done
k get pods -A -o wide > "$out/final/pods-before.txt"
k get hpa -A > "$out/final/hpa-before.txt"
k get pdb -A -o wide > "$out/final/pdb-before.txt"
# Experiment 2 drops steps 1 to 7: a baseline, then the drain.
[[ -n "$arm" ]] && targets=()

echo "== The recorders"
node_args=()
for node in newstore-control-plane newstore-worker "$drained"; do
    node_args+=("$node=$(node_cgroup "$node")")
done
echo "the nodes' cgroups: ${node_args[*]}"
python3 "$here/sampler.py" "$out/pressure.jsonl" "${node_args[@]}" > "$out/recorders/sampler.txt" 2>&1 &
recorders+=("$!")
start_recorder record-pods
start_recorder record-events
start_recorder follow-logs
start_recorder record-pg
if [[ -n "$arm" ]]; then
    for node in "$kept" "$drained"; do
        start_capture "$node"
    done
fi
sleep 10

echo "== The load: $rate searches a second for $duration s ($K6_IMAGE, tests/load/exp-drain-258.js)"
front_door_ca "$out/ca"
chmod 777 "$out/k6"
docker pull --quiet "$K6_IMAGE" > /dev/null
docker rm -f "$k6_container" > /dev/null 2>&1 || true
load_epoch="$(now)"
load_started=$SECONDS
docker run --rm --name "$k6_container" --network host \
    -v "$repo_root/tests/load:/scripts:ro" -v "$out/ca:/ca:ro" -v "$out/k6:/out" -e SSL_CERT_FILE=/ca/ca.crt \
    "$K6_IMAGE" run --quiet --no-color --log-format json --log-ns-timestamps \
    --console-output /out/requests.log --out json=/out/k6.json.gz --summary-export /out/summary.json \
    '--summary-trend-stats=med,p(95),p(99),max' -e "RATE=$rate" -e "DURATION=${duration}s" /scripts/exp-drain-258.js \
    > "$out/k6/k6.txt" 2>&1 &
k6_pid=$!
mark "k6 started"
sleep 2
# Which docker scope in pressure.jsonl is which container (k6, the nodes, the registry).
docker ps --no-trunc --format '{{.ID}} {{.Names}}' > "$out/containers.txt"

# 30 s of a still cluster first, so each step has a baseline to compare with; 45 s before experiment 2's drain.
next_step=$(( load_started + 30 ))
[[ -n "$arm" ]] && next_step=$(( load_started + 45 ))
for target in "${targets[@]}"; do
    IFS='|' read -r n name ns workload prefer <<< "$target"
    wait_until "$next_step"
    # Leave the drain (step 8) at least 4 minutes of load.
    if (( SECONDS - load_started > duration - 240 )); then
        mark "step $n ($name): skipped, the load has under 4 minutes left"
        jq -nc --argjson n "$n" --arg name "$name" '{step: $n, name: $name, outcome: "no time"}' >> "$out/steps/steps.jsonl"
        continue
    fi
    started=$SECONDS
    run_step "$n" "$name" "$ns" "$workload" "$prefer"
    next_step=$(( started + 45 > SECONDS + 5 ? started + 45 : SECONDS + 5 ))
done

wait_until "$next_step"
k get pods -A -o wide --field-selector "spec.nodeName=$drained" > "$out/steps/drained-pods-before.txt"
k get pdb -A -o wide > "$out/steps/budgets-before.txt"
drain_timeout=240s
if [[ "$arm" == held ]]; then
    # The replacements kept from starting: with the kept worker cordoned too, an evicted pod's replacement has no
    # node (the control plane node's taint stays). A budget then refuses the second copy of a workload for ever, so
    # the drain ends at its timeout, and both workers are uncordoned $hold s after it began.
    k cordon "$kept"
    kept_cordoned=true
    mark "step 8 (drain): $kept cordoned first, so no replacement can start"
    drain_timeout="${hold}s"
fi
drain_at="$(now)"
drain_started=$SECONDS
cordoned=true
mark "step 8 (drain): kubectl drain $drained starts (arm ${arm:-experiment 1})"
k drain "$drained" --ignore-daemonsets --delete-emptydir-data "--timeout=$drain_timeout" 2>&1 | stamp > "$out/steps/drain.txt"
drain_status=${PIPESTATUS[0]}
drain_done="$(now)"
mark "step 8 (drain): kubectl drain exited with $drain_status"
pending_at_uncordon=""
if [[ "$arm" == held ]]; then
    wait_until $(( drain_started + hold ))
    k get pods -A --field-selector=status.phase=Pending -o wide > "$out/steps/pending-at-uncordon.txt" 2>&1
    pending_at_uncordon="$(( $(wc -l < "$out/steps/pending-at-uncordon.txt") - 1 ))"
    mark "step 8 (drain): $pending_at_uncordon pods Pending; uncordoning both workers"
    k uncordon "$kept"
    kept_cordoned=false
fi
k uncordon "$drained"
cordoned=false
uncordon_at="$(now)"
mark "step 8 (drain): uncordoned"
if k wait --for=condition=Available deployment --all -A --timeout=300s > /dev/null 2>&1; then
    available="$(now)"
    mark "step 8 (drain): every Deployment is Available"
else
    available=never
    mark "step 8 (drain): not every Deployment is Available after 300 s"
fi
jq -nc --arg at "$drain_at" --arg done "$drain_done" --arg status "$drain_status" --arg uncordon "$uncordon_at" \
    --arg available "$available" --arg arm "$arm" --arg pending "$pending_at_uncordon" \
    '{step: 8, name: "drain", node: "newstore-worker2", evict_at: $at, drain_done_at: $done, drain_status: $status,
      uncordon_at: $uncordon, available_at: $available, arm: $arm, pending_at_uncordon: $pending, outcome: "drained"}' \
    >> "$out/steps/steps.jsonl"

echo "== Waiting for k6 ($(( duration - (SECONDS - load_started) )) s of load left)"
k6_code=0
wait "$k6_pid" || k6_code=$?
k6_pid=""
mark "k6 exited with $k6_code"
sleep 5
stop_recorders
if [[ -n "$arm" ]]; then
    stop_captures
    for node in "$kept" "$drained"; do
        node_network "$node"
    done
    # The captures as one line per packet (netcap.py), then the raw pcap compressed.
    python3 "$here/netcap.py" "$out/net" > "$out/net/netcap.txt" 2>&1 || echo "netcap.py failed (net/netcap.txt)"
    gzip -f "$out"/net/*.pcap
fi

echo "== The cluster at the end"
k get events -A -o json > "$out/final/events.json"
k get pods -A -o json > "$out/final/pods.json"
k get pods -A -o wide > "$out/final/pods.txt"
k get hpa -A -o wide > "$out/final/hpa.txt"
k get pdb -A > "$out/final/pdb.txt"
k describe nodes > "$out/final/nodes.txt"
jq -n --arg load "$load_epoch" --argjson duration "$duration" --argjson rate "$rate" --argjson k6 "$k6_code" \
    --arg commit "${GITHUB_SHA:-unknown}" --arg run "${GITHUB_RUN_ID:-local}" --arg cluster "${EXP_CLUSTER:-1}" \
    --arg arm "$arm" --argjson pool "$([[ "$arm" == pool ]] && echo "$pool_size" || echo 5)" \
    '{load_start: ($load | tonumber), duration: $duration, rate: $rate, k6_exit: $k6, commit: $commit, run: $run,
      cluster: $cluster, arm: $arm, catalog_pool: $pool}' > "$out/meta.json"
echo "--- k6's summary (exit code $k6_code; 99 is a failed threshold):"
grep -v '^{' "$out/k6/k6.txt" || true
grep '^{' "$out/k6/k6.txt" | jq -r 'select(.level != "info") | "\(.time) \(.level) \(.msg)"' 2> /dev/null || true
echo "--- the timeline:"
cat "$out/steps/timeline.txt"
du -sh "$out" "$out"/*
