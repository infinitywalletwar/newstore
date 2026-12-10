#!/usr/bin/env bash
# Stops the three node containers, which frees their memory and keeps the cluster: start.sh brings it back as it was.
# The registry keeps running; it is small.
#
# Usage: deploy/kind/stop.sh
set -euo pipefail

# shellcheck source=lib.sh
. "$(dirname "$0")/lib.sh"

nodes="$(kind get nodes --name "$cluster_name")"
if [ -z "$nodes" ]; then
    echo "no cluster $cluster_name to stop" >&2
    exit 1
fi
# shellcheck disable=SC2086 # one argument per node
docker stop $nodes > /dev/null
echo "stopped: ${nodes//$'\n'/ }"
