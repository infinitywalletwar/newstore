#!/usr/bin/env bash
# Deletes the cluster. The registry container stays, so the next up.sh finds the images already pushed.
#
# Usage: deploy/kind/down.sh [--registry]   (--registry also removes the registry container and its images)
set -euo pipefail

# shellcheck source=lib.sh
. "$(dirname "$0")/lib.sh"

case "${1:-}" in "" | --registry) ;; *) echo "unknown argument: $1" >&2; exit 2 ;; esac

kind delete cluster --name "$cluster_name"
if [ "${1:-}" = --registry ] && docker inspect "$registry_name" > /dev/null 2>&1; then
    docker rm -f "$registry_name" > /dev/null
    echo "removed the registry container $registry_name"
fi
