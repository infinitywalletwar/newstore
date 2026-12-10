#!/usr/bin/env bash
# Lints, renders and validates every chart under deploy/helm/, and runs each chart's assertions.
#
# Usage: deploy/helm/tests/check-charts.sh        (needs helm, jq, ruby and docker; no cluster)
#
# For every install of a chart of ours (lib.sh, our_installs: each service chart with the kind values and a stand-in
# image tag, the platform chart once per profile):
#   1. helm lint --strict;
#   2. helm template, piped to kubeconform in its container (-strict, against the cluster's Kubernetes version), with
#      Kubernetes' schemas and the custom resources' schemas of KUBECONFORM_CRD_SCHEMAS. A kind without a schema is
#      listed, not skipped silently;
#   3. for a service chart with an assertion file (tests/<chart>.assert.jq), each of its lines against render.sh;
#   4. for a service chart with a refusal file (tests/<chart>.refusals), each line's helm options must make helm
#      template fail with the line's sentence: the library refuses a wrong value, and says which.
# Then the platform chart's assertions (tests/platform.assert.jq) run once against its three releases rendered
# together, as up.sh installs them, so a line can follow a value from the seed Job to the ExternalSecret that reads it.
# A library chart is linted only: it renders nothing by itself. A chart that no install covers fails.
# An assertion line is one jq expression that must be true, then " # " and the message it prints. It can read $changed,
# the same chart rendered with one more config value for the chart's workload, to see what a config change does.
set -euo pipefail

# shellcheck source-path=SCRIPTDIR source=lib.sh
. "$(dirname "$0")/lib.sh"
here="$tests_dir"
repo="$repo_root"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

failures=0
fail() {
  echo "FAIL: $*" >&2
  failures=$((failures + 1))
}

# Every assertion file needs its chart: a file whose chart is gone would otherwise pass by checking nothing.
for assertions in "$here"/*.assert.jq; do
  [[ -e "$assertions" ]] || continue
  name="$(basename "$assertions" .assert.jq)"
  if [[ ! -f "$helm_dir/services/$name/Chart.yaml" && ! -f "$helm_dir/$name/Chart.yaml" ]]; then
    fail "chart deploy/helm/services/$name not found (for $(basename "$assertions"))"
  fi
done

validate() { # <rendered.yaml>: kubeconform, then the kinds it could not check
  docker run --rm -i "$KUBECONFORM_IMAGE" -strict -summary -output json -ignore-missing-schemas \
    -kubernetes-version "${kube_version#v}" -schema-location default -schema-location "$KUBECONFORM_CRD_SCHEMAS" < "$1" > "$work/kubeconform.json" || true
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

check_lines() { # <name> <assertion file> <rendered.json> [jq options …]: each line's expression must be true
  local name="$1" assertions="$2" rendered="$3" line
  shift 3
  while IFS= read -r line; do
    [[ -z "${line// /}" || "$line" == \#* ]] && continue
    local expression="${line% \# *}" message="${line##* \# }"
    if jq -e "$@" "$expression" "$rendered" > /dev/null 2>&1; then
      echo "  ok: $message"
    else
      fail "$name: $message"
    fi
  done < "$assertions"
}

assert() { # <chart-dir> <assertion file>
  local chart="$1" assertions="$2" workload
  workload="$(basename "$chart")"
  "$here/render.sh" "$chart" > "$work/rendered.json"
  "$here/render.sh" "$chart" \
    --set-string "workloads.$workload.config.ChecksumCheck=changed" > "$work/changed.json"
  check_lines "$workload" "$assertions" "$work/rendered.json" --slurpfile changed "$work/changed.json"
}

refuse() { # <chart-dir> <release> <namespace> <values> <refusal file>
  local chart="$1" release="$2" namespace="$3" values="$4" refusals="$5" line options message option_words
  while IFS= read -r line; do
    [[ -z "${line// /}" || "$line" == \#* ]] && continue
    options="${line% \# *}" message="${line##* \# }"
    read -r -a option_words <<< "$options"
    if template_ours "$chart" "$release" "$namespace" "$values" "${option_words[@]}" > /dev/null 2> "$work/refusal.txt"; then
      fail "$(basename "$chart"): rendered although it should refuse: $options"
    elif grep -qF -- "$message" "$work/refusal.txt"; then
      echo "  refused: $message"
    else
      fail "$(basename "$chart"): $options was refused, but not with: $message ($(head -n 1 "$work/refusal.txt"))"
    fi
  done < "$refusals"
}

covered="$work/covered.txt"
: > "$covered"
while read -r chart release namespace values; do
  relative="${chart#"$repo"/}"
  echo "== $relative ($release, ${values#"$repo"/})"
  echo "$chart" >> "$covered"
  helm dependency update --skip-refresh "$chart" > /dev/null
  pins=""
  [[ "$chart" == "$helm_dir/platform" ]] && pins="$(platform_pins) --set floci.visitorCidr=192.0.2.1/32"
  # shellcheck disable=SC2086 # pins is several options
  helm lint --strict "$chart" --kube-version "$kube_version" -f "$values" --set image.tag=check $pins > "$work/lint.txt" \
    || { cat "$work/lint.txt"; fail "$relative: helm lint"; }
  if template_ours "$chart" "$release" "$namespace" "$values" > "$work/rendered.yaml"; then
    validate "$work/rendered.yaml" || fail "$relative: kubeconform"
  else
    fail "$relative: helm template"
  fi
  assertions="$here/$(basename "$chart").assert.jq"
  if [[ "$chart" == "$helm_dir"/services/* && -f "$assertions" ]]; then
    assert "$chart" "$assertions"
  fi
  refusals="$here/$(basename "$chart").refusals"
  if [[ "$chart" == "$helm_dir"/services/* && -f "$refusals" ]]; then
    refuse "$chart" "$release" "$namespace" "$values" "$refusals"
  fi
done < <(our_installs)

# The platform chart's three releases, rendered together, against its assertions.
if [[ -f "$here/platform.assert.jq" ]]; then
  echo "== deploy/helm/platform (every release, platform.assert.jq)"
  while read -r chart release namespace values; do
    [[ "$chart" == "$helm_dir/platform" ]] && render_ours "$chart" "$release" "$namespace" "$values"
  done < <(our_installs) | jq -s 'add' > "$work/platform.json"
  check_lines platform "$here/platform.assert.jq" "$work/platform.json" \
    --arg floci_image "$FLOCI_IMAGE" --arg aws_cli_image "$AWS_CLI_IMAGE" --arg postgres_image "$POSTGRES_IMAGE" \
    --arg redis_image "$REDIS_IMAGE" --arg kafka_version "$KAFKA_VERSION"
fi

while IFS= read -r chart_file; do
  chart="$(dirname "$chart_file")"
  relative="${chart#"$repo"/}"
  if grep -q '^type: library' "$chart_file"; then
    echo "== $relative (library)"
    helm lint --strict "$chart" > "$work/lint.txt" || { cat "$work/lint.txt"; fail "$relative: helm lint"; }
  elif ! grep -qxF "$chart" "$covered"; then
    fail "$relative is a chart that no install in tests/lib.sh (our_installs) renders"
  fi
done < <(find "$helm_dir" -name Chart.yaml -not -path '*/charts/*' | sort)

if [[ $failures -gt 0 ]]; then
  echo "$failures check(s) failed" >&2
  exit 1
fi
echo "every chart passed"
