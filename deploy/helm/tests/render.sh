#!/usr/bin/env bash
# Prints a service chart's rendered objects as one JSON array, so a check can ask jq about them.
#
# Usage: deploy/helm/tests/render.sh <chart-dir> [helm template options …]
#        e.g. render.sh deploy/helm/services/catalog --set workloads.catalog.replicas=3
#
# The chart is rendered as up.sh installs it: the release named after the chart's directory, in its namespace from
# deploy/kind/services.txt, with deploy/helm/env/kind.yaml and a stand-in image tag (check). Hooks are included: the migration Job is
# part of what a chart writes.
set -euo pipefail

if [[ $# -lt 1 ]]; then
  echo "usage: $0 <chart-dir> [helm template options …]" >&2
  exit 2
fi
# shellcheck source-path=SCRIPTDIR source=lib.sh
. "$(dirname "$0")/lib.sh"
chart="${1%/}"
shift

render_ours "$chart" "$(basename "$chart")" "$(service_namespace "$chart")" "$helm_dir/env/kind.yaml" "$@"
