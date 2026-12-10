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
