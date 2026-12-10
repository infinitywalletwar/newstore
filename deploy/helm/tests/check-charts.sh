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
#   3. for an install with an assertion file (tests/<release>.assert.jq: a service's release is its chart's name, the
#      platform's are platform-base, platform-stubs and platform), each of its lines against that install's render;
#   4. for an install with a refusal file (tests/<release>.refusals), each line's helm options must make helm
#      template fail with the line's sentence: the library refuses a wrong value, and says which.
# A library chart is linted only: it renders nothing by itself. A chart that no install covers fails.
# An assertion line is one jq expression that must be true, then " # " and the message it prints. It can read $changed,
# the same chart rendered with one more config value for the chart's workload, to see what a config change does (for
# the platform, the same render).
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

# Every assertion file needs its install: a file whose chart or profile is gone would otherwise pass by checking nothing.
releases="$(our_installs | awk '{ print $2 }')"
for assertions in "$here"/*.assert.jq; do
  [[ -e "$assertions" ]] || continue
  name="$(basename "$assertions" .assert.jq)"
  if ! grep -qxF "$name" <<<"$releases"; then
    fail "no install of a chart of ours is the release $name (for $(basename "$assertions")): no chart deploy/helm/services/$name, no profile for it in deploy/helm/platform/profiles/"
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

assert() { # <chart-dir> <release> <namespace> <values> <assertion file>
  local chart="$1" release="$2" namespace="$3" values="$4" assertions="$5"
  render_ours "$chart" "$release" "$namespace" "$values" > "$work/rendered.json"
  if [[ "$chart" == "$helm_dir"/services/* ]]; then
    render_ours "$chart" "$release" "$namespace" "$values" \
      --set-string "workloads.$release.config.ChecksumCheck=changed" > "$work/changed.json"
  else
    cp "$work/rendered.json" "$work/changed.json"
  fi
  while IFS= read -r line; do
    [[ -z "${line// /}" || "$line" == \#* ]] && continue
    local expression="${line% \# *}" message="${line##* \# }"
    if jq -e --slurpfile changed "$work/changed.json" "$expression" "$work/rendered.json" > /dev/null 2>&1; then
      echo "  ok: $message"
    else
      fail "$release: $message"
    fi
  done < "$assertions"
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
  helm lint --strict "$chart" --kube-version "$kube_version" -f "$values" --set image.tag=check > "$work/lint.txt" \
    || { cat "$work/lint.txt"; fail "$relative: helm lint"; }
  if template_ours "$chart" "$release" "$namespace" "$values" > "$work/rendered.yaml"; then
    validate "$work/rendered.yaml" || fail "$relative: kubeconform"
  else
    fail "$relative: helm template"
  fi
  assertions="$here/$release.assert.jq"
  if [[ -f "$assertions" ]]; then
    assert "$chart" "$release" "$namespace" "$values" "$assertions"
  fi
  refusals="$here/$release.refusals"
  if [[ -f "$refusals" ]]; then
    refuse "$chart" "$release" "$namespace" "$values" "$refusals"
  fi
done < <(our_installs)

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
