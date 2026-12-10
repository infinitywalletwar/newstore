#!/usr/bin/env bash
# Lints, renders and validates every chart under deploy/helm/, and runs each chart's assertions.
#
# Usage: deploy/helm/tests/check-charts.sh        (needs helm, jq, ruby and docker; no cluster)
#
# For every chart, with the kind values and a stand-in image tag:
#   1. helm lint --strict;
#   2. helm template, piped to kubeconform in its container (-strict), with Kubernetes' schemas and the custom
#      resources' schemas of KUBECONFORM_CRD_SCHEMAS. A kind without a schema is listed, not skipped silently;
#   3. for a chart with an assertion file (tests/<chart>.assert.jq), each of its lines against render.sh's output.
# An assertion line is one jq expression that must be true, then " # " and the message it prints. It can read $changed,
# the same chart rendered with one more config value for the chart's workload, to see what a config change does.
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
helm_dir="$(dirname "$here")"
repo="$(cd "$helm_dir/../.." && pwd)"
# shellcheck source=deploy/kind/versions.env
source "$repo/deploy/kind/versions.env"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

kind_values=(-f "$helm_dir/env/kind.yaml" --set image.tag=check)
failures=0
fail() {
  echo "FAIL: $*" >&2
  failures=$((failures + 1))
}

# Every assertion file needs its chart: a file whose chart is gone would otherwise pass by checking nothing.
for assertions in "$here"/*.assert.jq; do
  [[ -e "$assertions" ]] || continue
  name="$(basename "$assertions" .assert.jq)"
  if [[ ! -f "$helm_dir/services/$name/Chart.yaml" ]]; then
    fail "chart deploy/helm/services/$name not found (for $(basename "$assertions"))"
  fi
done

validate() { # <rendered.yaml>: kubeconform, then the kinds it could not check
  docker run --rm -i "$KUBECONFORM_IMAGE" -strict -summary -output json -ignore-missing-schemas \
    -schema-location default -schema-location "$KUBECONFORM_CRD_SCHEMAS" < "$1" > "$work/kubeconform.json" || true
  # kubeconform exits 1 on an invalid object; a missing summary means it did not run at all (no image, no network).
  jq -e -r '.summary | "  kubeconform: \(.valid) valid, \(.invalid) invalid, \(.errors) errors, \(.skipped) skipped"' \
    "$work/kubeconform.json" || { echo "INVALID: kubeconform gave no report"; return 1; }
  jq -r '.resources[]? | select(.status != "statusValid") | "\(.status) \(.kind)/\(.name): \(.msg)"' \
    "$work/kubeconform.json" | while read -r line; do
    case "$line" in
      statusSkipped*) echo "  not validated, no schema: ${line#statusSkipped }" ;;
      *) echo "INVALID: $line" ;;
    esac
  done | tee "$work/validation.txt"
  ! grep -q '^INVALID' "$work/validation.txt"
}

assert() { # <chart-dir> <assertion file>
  local chart="$1" assertions="$2" workload
  workload="$(basename "$chart")"
  "$here/render.sh" "$chart" "${kind_values[@]}" > "$work/rendered.json"
  "$here/render.sh" "$chart" "${kind_values[@]}" \
    --set-string "workloads.$workload.config.ChecksumCheck=changed" > "$work/changed.json"
  while IFS= read -r line; do
    [[ -z "${line// /}" || "$line" == \#* ]] && continue
    local expression="${line% \# *}" message="${line##* \# }"
    if jq -e --slurpfile changed "$work/changed.json" "$expression" "$work/rendered.json" > /dev/null 2>&1; then
      echo "  ok: $message"
    else
      fail "$(basename "$chart"): $message"
    fi
  done < "$assertions"
}

while IFS= read -r chart_file; do
  chart="$(dirname "$chart_file")"
  relative="${chart#"$repo"/}"
  echo "== $relative"
  helm dependency update --skip-refresh "$chart" > /dev/null
  if grep -q '^type: library' "$chart_file"; then
    # A library chart renders nothing by itself; its templates are checked through the charts that include them.
    helm lint --strict "$chart" > "$work/lint.txt" || { cat "$work/lint.txt"; fail "$relative: helm lint"; }
    continue
  fi
  helm lint --strict "$chart" "${kind_values[@]}" > "$work/lint.txt" || { cat "$work/lint.txt"; fail "$relative: helm lint"; }
  if helm template "$(basename "$chart")" "$chart" --namespace newstore "${kind_values[@]}" > "$work/rendered.yaml"; then
    validate "$work/rendered.yaml" || fail "$relative: kubeconform"
  else
    fail "$relative: helm template"
  fi
  assertions="$here/$(basename "$chart").assert.jq"
  if [[ -f "$assertions" ]]; then
    assert "$chart" "$assertions"
  fi
done < <(find "$helm_dir" -name Chart.yaml -not -path '*/charts/*' | sort)

if [[ $failures -gt 0 ]]; then
  echo "$failures check(s) failed" >&2
  exit 1
fi
echo "every chart passed"
