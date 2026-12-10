#!/usr/bin/env bash
# Prints a chart's rendered objects as one JSON array, so a check can ask jq about them.
#
# Usage: deploy/helm/tests/render.sh <chart-dir> [helm template options …]
#        e.g. render.sh deploy/helm/services/catalog -f deploy/helm/env/kind.yaml --set image.tag=check
#
# The release is named after the chart's directory and rendered into the namespace newstore, as up.sh installs it.
# Hooks are included: the migration Job is part of what a chart writes. The Mac has no yq, so Ruby's YAML and JSON
# libraries turn helm's YAML stream into JSON (`YAML.load_stream`); empty documents are dropped.
set -euo pipefail

if [[ $# -lt 1 ]]; then
  echo "usage: $0 <chart-dir> [helm template options …]" >&2
  exit 2
fi
chart="$1"
shift

# A service chart takes the library from ../../newstore-service (a file:// dependency), which helm copies into the
# chart's charts/ directory; git ignores that copy, so it is made again here.
helm dependency update --skip-refresh "$chart" > /dev/null
# shellcheck disable=SC2016 # $stdin is Ruby's, not the shell's
helm template "$(basename "$chart")" "$chart" --namespace newstore "$@" \
  | ruby -ryaml -rjson -e 'puts JSON.generate(YAML.load_stream($stdin.read).compact)'
