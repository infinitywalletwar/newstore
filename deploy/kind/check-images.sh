#!/usr/bin/env bash
# Checks every pin in versions.env before anything is built on it: each image has linux/arm64 (the Mac) and linux/amd64
# (CI), and each chart exists at its version. Then it renders each add-on at its pin with its values file and its image
# tags (lib.sh, addon_pins) and checks every image the chart names the same way, operators' images included. Then the images ours are built from: every FROM
# of each Dockerfile that Compose builds for the cluster (the profile kind). Fails with the name of every pin that does
# not. An image may be a Docker Hub short name (nginx:1.31.0-alpine) or a digest only (busybox@sha256:...).
#
# Usage: deploy/kind/check-images.sh [Dockerfile …]   (needs Docker with buildx and Compose, Helm and jq; reads
#        registries, changes nothing). A Dockerfile given as an argument is checked too: the planted one proves the check
#        sees short names and digests, so this must fail and name both of its images:
#          deploy/kind/check-images.sh deploy/kind/check-images.planted.Dockerfile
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
    # shellcheck disable=SC2046 # chart_args and addon_pins are several arguments
    if ! rendered="$(helm template "$release" $(chart_args "$var") --namespace "$namespace" \
        -f "$repo_root/deploy/helm/addons/$release.yaml" $(addon_pins "$release") 2> /dev/null)"; then
        failures+=("$release: helm template failed at ${!var}")
        continue
    fi
    # The pattern, plus each image: field whatever its form: a short name or a digest has no domain for the pattern.
    images="$( { grep -oE "$image_pattern" <<<"$rendered" || true
        sed -nE 's/^[[:space:]-]*image:[[:space:]]*"?([^"[:space:]]+)"?[[:space:]]*$/\1/p' <<<"$rendered"; } | sort -u)"
    while read -r image; do
        [ -n "$image" ] && check_image "$release" "$image"
    done <<<"$images"
done < <(addons; observability_addons)

# The images a Dockerfile's FROM lines name, leaving out a stage of the same file (FROM build). A FROM with a variable
# cannot be checked without building, so it fails instead of being skipped.
base_images() { # <Dockerfile>
    awk '
        toupper($1) == "FROM" {
            i = 2
            while ($i ~ /^--/) i++
            image = $i
            if (!(tolower(image) in stages)) print image
            if (toupper($(i + 1)) == "AS") stages[tolower($(i + 2))] = 1
        }' "$1"
}

# One line per image: <image> <the first Dockerfile that names it>, so an image several services share is checked once.
dockerfiles="$(docker compose -f "$repo_root/compose.yaml" --profile kind config --format json \
    | jq -r '[.services[] | select(.build) | "\(.build.context)/\(.build.dockerfile // "Dockerfile")"] | unique[]')"
while read -r image dockerfile; do
    if [[ "$image" == *'$'* ]]; then
        failures+=("$dockerfile: FROM $image names a variable; pin the image itself")
    else
        check_image "$dockerfile" "$image"
    fi
done < <(
    printf '%s\n' "$dockerfiles" "$@" | while read -r dockerfile; do
        [ -n "$dockerfile" ] || continue
        base_images "$dockerfile" | sed "s|\$| ${dockerfile#"$repo_root"/}|"
    done | sort -u -k1,1
)

if [ "${#failures[@]}" -gt 0 ]; then
    printf 'FAIL %s\n' "${failures[@]}" >&2
    exit 1
fi
echo "every pin exists, and all $checked images, the add-ons' own and our images' bases included, have linux/arm64 and linux/amd64"
