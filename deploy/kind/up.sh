#!/usr/bin/env bash
# Creates the cluster and installs everything on it, in order. Safe to run again: a step creates what is missing and
# upgrades what is there.
#
# Usage: deploy/kind/up.sh [--values load|e2e] [--from <step>] [--only <step>]
#   --values  adds each chart's values-load.yaml or values-e2e.yaml where one exists (a CI job picks one, at install)
#   --from    starts at a step and runs the rest; --only runs one step
# Steps, in order: cluster, addons, stubs, platform, observability, services
set -euo pipefail

# shellcheck source=lib.sh
. "$(dirname "$0")/lib.sh"

steps=(cluster addons stubs platform observability services)
values=""
from=""
only=""
while [ $# -gt 0 ]; do
    case "$1" in
        --values) values="${2:-}"; shift 2 ;;
        --from) from="${2:-}"; shift 2 ;;
        --only) only="${2:-}"; shift 2 ;;
        *) echo "unknown argument: $1" >&2; exit 2 ;;
    esac
done
case "$values" in "" | load | e2e) ;; *) echo "--values takes load or e2e, not '$values'" >&2; exit 2 ;; esac
for step in "$from" "$only"; do
    if [ -n "$step" ] && [[ " ${steps[*]} " != *" $step "* ]]; then
        echo "no step '$step'; the steps are: ${steps[*]}" >&2
        exit 2
    fi
done

refuse_beside_compose

# kind's kubelet configuration sets evictionHard for disk only, and the kubelet then sets every other hard threshold,
# memory.available among them, to zero ("Node-pressure Eviction" in the Kubernetes docs). So allocatable is capacity
# minus the reservation, and up.sh checks that after creating the cluster.
memory_eviction_threshold=0

step_cluster() {
    start_registry
    if kind get clusters 2>/dev/null | grep -qx "$cluster_name"; then
        echo "the cluster $cluster_name exists; keeping it"
    else
        create_cluster
    fi
    use_registry_on_every_node
    install_platform_base
    check_the_fence
    check_the_api_server_memory
    # The control plane node bind-mounts kubeadm's patches from the checkout that created it (cluster.yaml). kubeadm
    # reads them only when it makes the node, but the bind stays: on OrbStack a container whose bind source was deleted
    # started again and Docker made the path anew, empty (measured; other Docker engines may refuse to start it). So
    # the cluster belongs to that checkout; to move it, recreate it from the checkout you keep (ADR 0028).
    echo "the control plane node binds $(docker inspect "$cluster_name-control-plane" \
        --format '{{range .Mounts}}{{if eq .Destination "/kind/kubeadm-patches"}}{{.Source}}{{end}}{{end}}'):" \
        "keep that checkout while this cluster lives"
}

start_registry() {
    if [ "$(docker inspect -f '{{.State.Running}}' "$registry_name" 2>/dev/null || true)" = true ]; then
        return
    fi
    if docker inspect "$registry_name" > /dev/null 2>&1; then
        docker start "$registry_name" > /dev/null
    else
        # Published on 127.0.0.1 only, like every port of ours; kind's guide does the same.
        docker run -d -p "127.0.0.1:$registry_port:5000" --network bridge --name "$registry_name" "$REGISTRY_IMAGE" > /dev/null
    fi
    echo "the registry $registry_name answers on localhost:$registry_port"
}

create_cluster() {
    local vm_mib config
    vm_mib=$(( $(docker info --format '{{.MemTotal}}') / 1024 / 1024 ))
    config="$(mktemp)"
    sed -e "s|@NODE_IMAGE@|$KIND_NODE_IMAGE|" \
        -e "s|@CONTROL_PLANE_RESERVED@|$(( vm_mib - control_plane_share - memory_eviction_threshold ))|" \
        -e "s|@WORKER_RESERVED@|$(( vm_mib - worker_share - memory_eviction_threshold ))|" \
        -e "s|@KUBEADM_PATCHES@|$kind_dir/kubeadm-patches|" \
        "$kind_dir/cluster.yaml" > "$config"
    echo "the VM has $vm_mib MiB; each node reserves all of it but its share"
    kind create cluster --config "$config" --wait 3m
    rm -f "$config"
    k wait --for=condition=Ready node --all --timeout=3m
}

# kind's local registry guide: containerd in a node resolves localhost:5001 to the registry container, because
# localhost inside a node is the node itself. The node image already reads /etc/containerd/certs.d (kind v0.27.0 on).
use_registry_on_every_node() {
    local node dir="/etc/containerd/certs.d/localhost:$registry_port"
    for node in $(kind get nodes --name "$cluster_name"); do
        docker exec "$node" mkdir -p "$dir"
        printf '[host."http://%s:5000"]\n' "$registry_name" | docker exec -i "$node" cp /dev/stdin "$dir/hosts.toml"
    done
    if [ "$(docker inspect -f '{{json .NetworkSettings.Networks.kind}}' "$registry_name")" = null ]; then
        docker network connect kind "$registry_name"
    fi
    # The documented way to tell tools in the cluster where the local registry is (KEP 1755, linked by kind's guide).
    k apply -f - > /dev/null <<EOF
apiVersion: v1
kind: ConfigMap
metadata:
  name: local-registry-hosting
  namespace: kube-public
data:
  localRegistryHosting.v1: |
    host: "localhost:$registry_port"
    help: "https://kind.sigs.k8s.io/docs/user/local-registry/"
EOF
}

# The release platform-base: every namespace, with its quota, LimitRange, pod security level and default-deny policy.
# Release records live in default (Contracts, "The platform chart").
install_platform_base() {
    h upgrade --install platform-base "$repo_root/deploy/helm/platform" --namespace default \
        -f "$repo_root/deploy/helm/platform/profiles/base.yaml" --wait --timeout 2m > /dev/null
    echo "platform-base: the namespaces, quotas, limit ranges and default-deny policies are in place"
}

# The operators and add-ons, each from its pinned chart with its values file, waiting until each is ready.
step_addons() {
    local release namespace var values_file
    while read -r release namespace var; do
        values_file="$repo_root/deploy/helm/addons/$release.yaml"
        if [ "$release" = gateway-crds ]; then
            # Rendered and applied server-side, as Envoy Gateway's Helm guide does "due to a known Helm limitation
            # related to large CRDs in the templates/ directory" (helm/helm#12277).
            # shellcheck disable=SC2046 # chart_args is several arguments
            h template "$release" $(chart_args "$var") -f "$values_file" | k apply --server-side -f - > /dev/null
            k wait --for=condition=Established crd --all --timeout=1m > /dev/null
            echo "$release: applied"
            continue
        fi
        # shellcheck disable=SC2046 # chart_args is several arguments
        h upgrade --install "$release" $(chart_args "$var") --namespace "$namespace" -f "$values_file" \
            --wait --timeout 5m > /dev/null
        echo "$release: ${!var}"
    done < <(addons)
}

# The release platform-stubs: Floci, then the seed Job that creates every missing key of the secret store (a Helm
# post-install hook, so it runs after Floci is ready). Floci has no setting for its own access key: Secrets Manager
# accepts any, and S3 with its checks on accepts only its built-in test/test (or one made through its IAM). So the
# key is that fixed one, test data that ADR 0031 names, made here as the Secret the seed Job and the store read.
step_stubs() {
    k -n stubs create secret generic floci-credentials --dry-run=client -o yaml \
        --from-literal=access-key-id=test --from-literal=secret-access-key=test | k apply -f - > /dev/null
    # The Mac's (or the CI runner's) requests to 127.0.0.1:4566 reach Floci from the kind network's gateway; Floci's
    # policy admits that one address, so no pod gets in through the node port (ADR 0031). The node's own default route
    # names it: Docker's network metadata may list no IPv4 gateway (CI's did not).
    local gateway
    gateway="$(docker exec "$cluster_name-worker" ip -4 route show default | awk '$1 == "default" { print $3; exit }')"
    if [[ ! "$gateway" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
        echo "no IPv4 default gateway on $cluster_name-worker ('$gateway'); Floci's policy needs it (ADR 0031)" >&2
        docker exec "$cluster_name-worker" ip -4 route >&2 || true
        exit 1
    fi
    echo "Floci's node port admits $gateway, the kind network's gateway"
    # shellcheck disable=SC2046 # platform_pins is several options
    h upgrade --install platform-stubs "$repo_root/deploy/helm/platform" --namespace default \
        -f "$repo_root/deploy/helm/platform/profiles/stubs.yaml" $(platform_pins) --set "floci.visitorCidr=$gateway/32" \
        --wait --timeout 5m > /dev/null
    k -n stubs logs job/secret-seed | tail -n 1
}

# The release platform: the secret store with its ExternalSecrets, and the data layer. Helm's --wait does not know
# when an operator has finished, so each custom resource is waited for by its own condition.
step_platform() {
    # --values load turns on the load test's part (Keycloak's admin for the Job k6, deploy/kind/k6.sh).
    local load_test=false
    [ "$values" = load ] && load_test=true
    # shellcheck disable=SC2046 # platform_pins is several options
    h upgrade --install platform "$repo_root/deploy/helm/platform" --namespace default \
        -f "$repo_root/deploy/helm/platform/profiles/main.yaml" $(platform_pins) --set "loadTest.enabled=$load_test" \
        --wait --timeout 10m > /dev/null
    k wait --for=condition=Ready clustersecretstore/newstore --timeout=2m > /dev/null
    k wait --for=condition=Ready externalsecret --all -A --timeout=2m > /dev/null
    echo "platform: the store is valid and every ExternalSecret is synced"
    k wait --for=condition=Ready cluster/postgres -n data --timeout=5m > /dev/null
    k wait --for=condition=Ready kafka/kafka -n data --timeout=5m > /dev/null
    echo "platform: Postgres and Kafka are ready"
}

# The telemetry add-ons (ADR 0027): Prometheus with Grafana, Loki, Tempo and the two collectors, each from its pinned
# chart with its values file and the image tags of versions.env (lib.sh, observability_addons and addon_pins).
# Grafana's dashboards are the JSON files themselves (Compose's two and the cluster's own), in one ConfigMap that its
# pod mounts, so it is made first; applied server-side, because a client-side apply would also copy the whole JSON
# into an annotation, whose size is limited. A changed file reaches Grafana without a restart (measured: 71 s): the
# kubelet updates a mounted ConfigMap, and Grafana reads its dashboard files again.
step_observability() {
    local release namespace var
    apply_prometheus_crds
    k -n observability create configmap newstore-dashboards --dry-run=client -o yaml \
        --from-file="$repo_root/deploy/compose/grafana/dashboards/checkout.json" \
        --from-file="$repo_root/deploy/compose/grafana/dashboards/kafka.json" \
        --from-file="$repo_root/deploy/helm/addons/dashboards/cluster.json" \
        | k apply --server-side -f - > /dev/null
    echo "newstore-dashboards: $(k -n observability get configmap newstore-dashboards -o json | jq -r '.data | keys | join(", ")')"
    while read -r release namespace var; do
        # shellcheck disable=SC2046 # chart_args and addon_pins are several arguments
        h upgrade --install "$release" $(chart_args "$var") --namespace "$namespace" \
            -f "$repo_root/deploy/helm/addons/$release.yaml" $(addon_pins "$release") --wait --timeout 5m > /dev/null
        echo "$release: ${!var}"
    done < <(observability_addons)
}

# kube-prometheus-stack's CRDs that this cluster uses, from the pinned chart (helm show crds), applied one at a time
# server-side; the chart's own crds part is off (deploy/helm/addons/kube-prometheus-stack.yaml). The chart's ten came
# to 4.6 MB of YAML, and installing all ten took the control plane node's pods to their 1,536 MiB fence and the API
# server was killed (measured, ADR 0028's note of 2026-12-13). The operator starts a controller only for a CRD that is
# installed (prometheus-operator#6351), so Alertmanager, AlertmanagerConfig, ThanosRuler, PrometheusAgent and
# ScrapeConfig, which nothing here uses and which are 3.5 MB of the 4.6, are left out.
prometheus_crds=(prometheuses servicemonitors podmonitors probes prometheusrules)
apply_prometheus_crds() {
    local crds name
    # shellcheck disable=SC2046 # chart_args is several arguments
    crds="$(helm show crds $(chart_args KUBE_PROMETHEUS_STACK_VERSION))"
    for name in "${prometheus_crds[@]}"; do
        # The document whose metadata.name is the CRD's (a line "  name: <plural>.monitoring.coreos.com").
        awk -v want="$name.monitoring.coreos.com" '
            /^---/ { if (hit) printf "%s", doc; doc = ""; hit = 0; next }
            { doc = doc $0 "\n" }
            $1 == "name:" && $2 == want { hit = 1 }
            END { if (hit) printf "%s", doc }' <<<"$crds" | k apply --server-side -f - > /dev/null
        # Not kubectl wait: right after the apply a new CRD can have no conditions yet, and kubectl wait then fails at
        # once ("<nil> is of the type <nil>", measured on a new cluster) instead of waiting. The jsonpath fails the same
        # way until the conditions exist, so its error is dropped and the loop asks again.
        for _ in $(seq 60); do
            [ "$(k get crd "$name.monitoring.coreos.com" \
                -o jsonpath='{.status.conditions[?(@.type=="Established")].status}' 2> /dev/null)" = True ] && break
            sleep 1
        done
        [ "$(k get crd "$name.monitoring.coreos.com" \
            -o jsonpath='{.status.conditions[?(@.type=="Established")].status}')" = True ] \
            || { echo "the CRD $name.monitoring.coreos.com is not Established after 60 s" >&2; exit 1; }
    done
    echo "kube-prometheus-stack's CRDs: ${prometheus_crds[*]}"
}

# newstore's own services, one release each in the order of services.txt (ADR 0029). The images are built and pushed
# first; their tag (set with --set-string: a short SHA of digits only, such as 5313632, is a number to --set and an invalid image name) is images.sh's last line. A release's migration hook runs before its pods are replaced, and
# --rollback-on-failure puts the last good revision back if the hook or the rollout fails.
step_services() {
    local tag release namespace chart extra
    tag="$("$kind_dir/images.sh" | tail -n 1)"
    while read -r release namespace chart; do
        extra=()
        if [ -n "$values" ] && [ -f "$repo_root/$chart/values-$values.yaml" ]; then
            extra=(-f "$repo_root/$chart/values-$values.yaml")
        fi
        # The library chart is a file:// dependency; helm copies it into the chart's ignored charts/ directory.
        helm dependency update --skip-refresh "$repo_root/$chart" > /dev/null
        # --timeout covers the migration Job, whose own deadline (300 s) comes first.
        h upgrade --install "$release" "$repo_root/$chart" --namespace "$namespace" \
            -f "$repo_root/deploy/helm/env/kind.yaml" --set-string image.tag="$tag" ${extra[@]+"${extra[@]}"} \
            --rollback-on-failure --wait --timeout 6m > /dev/null
        echo "$release: $tag"
    done < <(grep -v -e '^#' -e '^[[:space:]]*$' "$kind_dir/services.txt")
    wait_for_autoscaled_copies
}

# An autoscaled Deployment names no replicas (ADR 0035), so a first install starts it with one copy, and helm's --wait
# waits for that one. Its autoscaler raises it to its minimum on a later pass, so this waits until every autoscaled
# Deployment of newstore has its minimum ready: the steps after up.sh find two copies, as before the autoscalers.
wait_for_autoscaled_copies() {
    local short=""
    for _ in $(seq 1 90); do
        short="$({ k -n newstore get hpa -o json; k -n newstore get scaledobject -o json; k -n newstore get deploy -o json; } \
            | jq -rs '(.[2].items | map({(.metadata.name): (.status.readyReplicas // 0)}) | add // {}) as $ready
                | [.[0].items[] | {name: .spec.scaleTargetRef.name, min: .spec.minReplicas}]
                  + [.[1].items[] | {name: .spec.scaleTargetRef.name, min: .spec.minReplicaCount}]
                | unique_by(.name)[] | select(($ready[.name] // 0) < .min) | "\(.name) \($ready[.name] // 0)/\(.min)"')"
        [ -z "$short" ] && { echo "every autoscaled Deployment has its minimum of ready copies"; return 0; }
        sleep 2
    done
    echo "not at their autoscaler's minimum after 180 s (ready/min): $short" >&2
    return 1
}

started=false
report=""
for step in "${steps[@]}"; do
    if [ -n "$only" ] && [ "$step" != "$only" ]; then continue; fi
    if [ -n "$from" ] && [ "$step" = "$from" ]; then started=true; fi
    if [ -n "$from" ] && [ "$started" = false ]; then continue; fi
    echo "== $step"
    begin=$(date +%s)
    "step_$step"
    seconds=$(( $(date +%s) - begin ))
    report+="$(printf '%-14s %d min %02d s' "$step" $(( seconds / 60 )) $(( seconds % 60 )))"$'\n'
done
printf '== time per step\n%s' "$report"
