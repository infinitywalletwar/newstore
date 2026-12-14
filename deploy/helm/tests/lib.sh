# shellcheck shell=bash
# Shared by the chart checks in this directory. Source it; it does nothing on its own.
# Written for bash 3.2 (the Mac's /bin/bash) as well as CI's bash 5, like deploy/kind/lib.sh.

tests_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
helm_dir="$(dirname "$tests_dir")"
# The pins, and charts(), addons(), observability_addons(), addon_pins and chart_args for the upstream charts.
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

# The same, with each ConfigMap's files that hold YAML (a collector's relay, Grafana's datasources.yaml) also parsed,
# under .parsed.<key>, so an assertion can compare a configuration and not its text. A value that is not a YAML
# mapping (a dashboard's JSON is one, an INI file is not) is left out of .parsed.
yaml_to_json_parsing_configmaps() {
    # shellcheck disable=SC2016 # the Ruby code is not the shell's
    ruby -ryaml -rjson -e '
        docs = YAML.load_stream($stdin.read).compact
        docs.each do |doc|
            next unless doc["kind"] == "ConfigMap" && doc["data"]
            parsed = {}
            doc["data"].each do |key, text|
                value = (YAML.safe_load(text) rescue nil)
                parsed[key] = value if value.is_a?(Hash)
            end
            doc["parsed"] = parsed
        end
        puts JSON.generate(docs)'
}

# The namespace a service chart is installed into: its line in deploy/kind/services.txt, the file up.sh installs from, so
# the checks render a chart where it runs (fakepay is the one outside newstore). A chart with no line fails: up.sh would
# never install it.
service_namespace() { # <chart dir>
    local relative namespace
    relative="deploy/helm/services/$(basename "$1")"
    namespace="$(awk -v chart="$relative" '$1 !~ /^#/ && $3 == chart { print $2 }' "$kind_dir/services.txt")"
    if [[ -z "$namespace" ]]; then
        echo "$relative has no line in deploy/kind/services.txt, so up.sh would never install it" >&2
        return 1
    fi
    echo "$namespace"
}

# Every install of a chart of ours, as up.sh makes it, one per line: <chart dir> <release> <namespace> <values file>.
# A service chart gets the kind values (and a stand-in image tag, see render_ours); the platform chart one release per
# profile.
our_installs() {
    local chart profile namespace release
    for chart in "$helm_dir"/services/*/; do
        chart="${chart%/}"
        namespace="$(service_namespace "$chart")" || return 1
        echo "$chart $(basename "$chart") $namespace $helm_dir/env/kind.yaml"
    done
    for profile in "$helm_dir"/platform/profiles/*.yaml; do
        # main.yaml is the release platform; the others are platform-<profile> (Contracts, "The platform chart").
        release="platform-$(basename "$profile" .yaml)"
        [[ "$release" == platform-main ]] && release=platform
        echo "$helm_dir/platform $release default $profile"
    done
}

# The parts of the platform chart that have an assertion file (tests/platform-<part>.assert.jq), one per line. A profile
# turns a part on only later, so checks that read rendered objects render these parts too: <part> is "--set <part>.enabled=true".
platform_parts() {
    local file name
    for file in "$tests_dir"/platform-*.assert.jq; do
        [[ -e "$file" ]] || continue
        name="$(basename "$file" .assert.jq)"
        echo "${name#platform-}"
    done
}

# Renders one install of ours as YAML: <chart dir> <release> <namespace> <values file> [more helm options …].
# A service chart takes the library as a file:// dependency, which helm copies into its charts/ directory; git ignores
# that copy, so it is made again here.
template_ours() {
    local chart="$1" release="$2" namespace="$3" values="$4" pins=""
    shift 4
    [[ "$chart" == "$helm_dir/platform" ]] && pins="$(platform_pins) --set floci.visitorCidr=192.0.2.1/32"
    helm dependency update --skip-refresh "$chart" > /dev/null
    # The platform chart names no image or version: up.sh passes each from versions.env (platform_pins), and so do
    # these checks, with a stand-in for the address up.sh reads from Docker (TEST-NET-1). The options a caller gives
    # come last and win.
    # shellcheck disable=SC2086 # pins is several options
    helm template "$release" "$chart" --namespace "$namespace" --kube-version "$kube_version" -f "$values" \
        --set image.tag=check $pins "$@"
}

# The same as JSON, with each object's namespace filled in where the template leaves it to the release.
render_ours() {
    local namespace="$3"
    template_ours "$@" | yaml_to_json | jq --arg ns "$namespace" '[.[] | .metadata.namespace //= $ns]'
}

# Renders one add-on at its pin with its values file and its image tags (addon_pins), as JSON with its ConfigMaps'
# YAML files parsed: <release> <namespace> <version variable>. An OCI chart's download prints "Pulled:" and "Digest:" on stderr; only
# those two lines are dropped.
render_addon() {
    local release="$1" namespace="$2" var="$3"
    # shellcheck disable=SC2046 # chart_args and addon_pins are several arguments
    helm template "$release" $(chart_args "$var") --namespace "$namespace" --kube-version "$kube_version" \
        -f "$helm_dir/addons/$release.yaml" $(addon_pins "$release") 2> >(grep -v '^Pulled: \|^Digest: ' >&2) \
        | yaml_to_json_parsing_configmaps | jq --arg ns "$namespace" '[.[] | .metadata.namespace //= $ns]'
}
