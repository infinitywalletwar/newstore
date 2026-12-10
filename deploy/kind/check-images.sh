#!/usr/bin/env bash
# Checks every pin in versions.env before anything is built on it: each image has linux/arm64 (the Mac) and linux/amd64
# (CI), and each chart exists at its version. Then it renders each add-on at its pin with its values file and checks
# every image the chart names the same way, operators' images included. Fails with the name of every pin that does not.
#
# Usage: deploy/kind/check-images.sh   (needs Docker with buildx, Helm and jq; reads registries, changes nothing)
set -euo pipefail

# shellcheck source=lib.sh
. "$(dirname "$0")/lib.sh"

failures=()
checked=0

# An image passes when its index lists both platforms. A single-platform manifest has no index, so it fails too.
check_image() {
    local name="$1" image="$2" raw platforms
    checked=$(( checked + 1 ))
    # < /dev/null: the callers read their lists from stdin, which docker must not take.
    if ! raw="$(docker buildx imagetools inspect --raw "$image" 2>&1 < /dev/null)"; then
        failures+=("$name ($image): not found: ${raw##*$'\n'}")
        return
    fi
    platforms="$(jq -r '[.manifests[]?.platform | "\(.os)/\(.architecture)"] | join(" ")' <<<"$raw")"
    for platform in linux/arm64 linux/amd64; do
        if [[ " $platforms " != *" $platform "* ]]; then
            failures+=("$name ($image): no $platform (has: ${platforms:-a single-platform manifest})")
        fi
    done
}

for name in $(grep -oE '^[A-Z0-9_]+_IMAGE=' "$kind_dir/versions.env" | tr -d '='); do
    check_image "$name" "${!name}"
done

while read -r var _; do
    # shellcheck disable=SC2046 # chart_args is several arguments
    if ! helm show chart $(chart_args "$var") > /dev/null 2>&1; then
        failures+=("$var: chart $(chart_args "$var") not found")
    fi
done < <(charts)

# An image reference anywhere in the rendered chart: in an image: field, an argument such as cert-manager's solver
# image, or an operator's environment such as Strimzi's Kafka images (4.3.2=quay.io/strimzi/kafka:...).
image_pattern='[a-z0-9.-]+\.[a-z]{2,}(:[0-9]+)?/[a-z0-9._/-]+:[A-Za-z0-9._-]+(@sha256:[a-f0-9]{64})?'
while read -r release namespace var; do
    [ "$release" = gateway-crds ] && continue # CRDs only, no image
    # shellcheck disable=SC2046 # chart_args is several arguments
    if ! rendered="$(helm template "$release" $(chart_args "$var") --namespace "$namespace" \
        -f "$repo_root/deploy/helm/addons/$release.yaml" 2> /dev/null)"; then
        failures+=("$release: helm template failed at ${!var}")
        continue
    fi
    while read -r image; do
        check_image "$release" "$image"
    done < <(grep -oE "$image_pattern" <<<"$rendered" | sort -u)
done < <(addons)

if [ "${#failures[@]}" -gt 0 ]; then
    printf 'FAIL %s\n' "${failures[@]}" >&2
    exit 1
fi
echo "every pin exists, and all $checked images, the add-ons' own included, have linux/arm64 and linux/amd64"
