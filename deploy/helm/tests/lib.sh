# shellcheck shell=bash
# Shared by the chart checks in this directory. Source it; it does nothing on its own.
# Written for bash 3.2 (the Mac's /bin/bash) as well as CI's bash 5, like deploy/kind/lib.sh.

tests_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
helm_dir="$(dirname "$tests_dir")"
# The pins, and charts(), addons() and chart_args for the upstream charts.
# shellcheck source-path=SCRIPTDIR source=../../kind/lib.sh
. "$helm_dir/../kind/lib.sh"

# The cluster's Kubernetes version, from the node image: kindest/node:v1.34.11@sha256:… gives v1.34.11.
kube_version="${KIND_NODE_IMAGE#*:}"
kube_version="${kube_version%%@*}"

# helm template's YAML stream to one JSON array. The Mac has no yq, so Ruby's YAML and JSON libraries do it
# (YAML.load_stream); empty documents are dropped.
yaml_to_json() {
    # shellcheck disable=SC2016 # $stdin is Ruby's, not the shell's
    ruby -ryaml -rjson -e 'puts JSON.generate(YAML.load_stream($stdin.read).compact)'
}

# Every install of a chart of ours, as up.sh makes it, one per line: <chart dir> <release> <namespace> <values file>.
# A service chart gets the kind values (and a stand-in image tag, see render_ours); the platform chart one release per
# profile.
our_installs() {
    local chart profile release
    for chart in "$helm_dir"/services/*/; do
        chart="${chart%/}"
        echo "$chart $(basename "$chart") newstore $helm_dir/env/kind.yaml"
    done
    for profile in "$helm_dir"/platform/profiles/*.yaml; do
        # main.yaml is the release platform; the others are platform-<profile> (Contracts, "The platform chart").
        release="platform-$(basename "$profile" .yaml)"
        [[ "$release" == platform-main ]] && release=platform
        echo "$helm_dir/platform $release default $profile"
    done
}

# Renders one install of ours as YAML: <chart dir> <release> <namespace> <values file> [more helm options …].
# A service chart takes the library as a file:// dependency, which helm copies into its charts/ directory; git ignores
# that copy, so it is made again here.
template_ours() {
    local chart="$1" release="$2" namespace="$3" values="$4" pins=""
    shift 4
    # The platform chart gets its versions from versions.env, as up.sh passes them.
    # and a stand-in for the address up.sh reads from Docker (TEST-NET-1).
    [[ "$chart" == "$helm_dir/platform" ]] && pins="$(platform_pins) --set floci.visitorCidr=192.0.2.1/32"
    helm dependency update --skip-refresh "$chart" > /dev/null
    # shellcheck disable=SC2086 # pins is several options
    helm template "$release" "$chart" --namespace "$namespace" --kube-version "$kube_version" -f "$values" \
        --set image.tag=check $pins "$@"
}

# The same as JSON, with each object's namespace filled in where the template leaves it to the release.
render_ours() {
    local namespace="$3"
    template_ours "$@" | yaml_to_json | jq --arg ns "$namespace" '[.[] | .metadata.namespace //= $ns]'
}

# Renders one add-on at its pin with its values file, as JSON: <release> <namespace> <version variable>.
# An OCI chart's download prints "Pulled:" and "Digest:" on stderr; only those two lines are dropped.
render_addon() {
    local release="$1" namespace="$2" var="$3"
    # shellcheck disable=SC2046 # chart_args is several arguments
    helm template "$release" $(chart_args "$var") --namespace "$namespace" --kube-version "$kube_version" \
        -f "$helm_dir/addons/$release.yaml" 2> >(grep -v '^Pulled: \|^Digest: ' >&2) \
        | yaml_to_json | jq --arg ns "$namespace" '[.[] | .metadata.namespace //= $ns]'
}
