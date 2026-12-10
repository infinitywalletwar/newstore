#!/usr/bin/env bash
# Builds every image of newstore with Compose (one build definition for both stacks), tags each
# localhost:5001/newstore/<name>:<tag> and pushes it to the local registry. Prints the tag on its last line.
#
# Usage: deploy/kind/images.sh   (the registry must be up: deploy/kind/up.sh --only cluster)
#
# The tag is the commit's short SHA, so a rollout always has a new pod template and a tag never changes meaning
# (ADR 0028). A tree with uncommitted changes gets -dirty-<8 hex of the changes' hash>, so two different dirty trees
# never share a tag.
set -euo pipefail

# shellcheck source=lib.sh
. "$(dirname "$0")/lib.sh"
cd "$repo_root"

tag="$(git rev-parse --short HEAD)"
if [ -n "$(git status --porcelain)" ]; then
    # The diff of tracked files plus each untracked file's own hash: what the build context differs by.
    changes="$( { git diff HEAD --binary; git ls-files --others --exclude-standard -z | xargs -0 shasum -a 256; } | shasum -a 256)"
    tag="$tag-dirty-${changes:0:8}"
fi

if ! curl --fail --silent "http://localhost:$registry_port/v2/" > /dev/null; then
    echo "no registry on localhost:$registry_port; start it with deploy/kind/up.sh --only cluster" >&2
    exit 1
fi

# The profile kind adds the images only the cluster uses.
docker compose --profile kind build --quiet

# Each image Compose builds is newstore/<name>:local; several services share one image.
images="$(docker compose --profile kind config --format json \
    | jq -r '.services[] | select(.build) | .image' | sort -u)"
for image in $images; do
    name="${image#newstore/}"
    name="${name%:local}"
    docker tag "$image" "localhost:$registry_port/newstore/$name:$tag"
    docker push --quiet "localhost:$registry_port/newstore/$name:$tag" > /dev/null
    echo "pushed localhost:$registry_port/newstore/$name:$tag"
done
echo "$tag"
