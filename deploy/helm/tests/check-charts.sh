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
#      listed, not skipped silently. The schemas kubeconform downloads stay in one folder for the whole run, so each is
#      downloaded once a run; KUBECONFORM_CACHE names a folder to keep them in between runs (CI's actions/cache). A
#      run of kubeconform that could not fetch a schema, or gave no report, is tried again, three attempts in all (one,
#      once an earlier run has used its three); one that found an invalid object fails at once;
#   3. for a service chart with an assertion file (tests/<chart>.assert.jq), each of its lines against render.sh;
#   4. for a service chart with a refusal file (tests/<chart>.refusals), each line's helm options must make helm
#      template fail with the line's sentence: the library refuses a wrong value, and says which.
#   5. for a part of the platform chart (templates/<part>.yaml) with an assertion file (tests/platform-<part>.assert.jq)
#      or a refusal file (tests/platform-<part>.refusals), the platform chart rendered with no profile and that
#      part switched on (--set <part>.enabled=true; a release's profile turns it on later): kubeconform and each
#      assertion. A refusal line carries its own --set <part>.enabled=true.
# Then the platform chart's assertions (tests/platform.assert.jq) run once against its three releases rendered
# together, as up.sh installs them, so a line can follow a value from the seed Job to the ExternalSecret that reads it.
# Then the telemetry add-ons' assertions (tests/observability.assert.jq) run against the add-ons of up.sh's step
# observability, rendered together at their pins with their values files.
# A library chart is linted only: it renders nothing by itself. A chart that no install covers fails.
# An assertion line is one jq expression that must be true, then " # " and the message it prints. It can read $changed,
# the same chart rendered with one more config value for the chart's workload, to see what a config change does, and
# $load and $e2e, the chart with its values-load.yaml or values-e2e.yaml on top (the plain render when it has none).
set -euo pipefail

# shellcheck source-path=SCRIPTDIR source=lib.sh
. "$(dirname "$0")/lib.sh"
# Read the installs first: a failure inside a process substitution would end the loop quietly, with the rest unchecked.
installs="$(our_installs)" || exit 1
here="$tests_dir"
repo="$repo_root"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

failures=0
fail() {
  echo "FAIL: $*" >&2
  failures=$((failures + 1))
}

# Every assertion file needs its chart (or, for platform-<part>, its template): a file whose chart is gone would otherwise
# pass by checking nothing.
for assertions in "$here"/*.assert.jq "$here"/*.refusals; do
  [[ -e "$assertions" ]] || continue
  name="$(basename "$assertions")"
  name="${name%.assert.jq}"
  name="${name%.refusals}"
  if [[ "$name" == observability ]]; then
    : # the add-ons of up.sh's step observability (deploy/kind/lib.sh, observability_addons), checked below
  elif [[ "$name" == platform-* ]]; then
    if [[ ! -f "$helm_dir/platform/templates/${name#platform-}.yaml" ]]; then
      fail "template deploy/helm/platform/templates/${name#platform-}.yaml not found (for $(basename "$assertions"))"
    fi
  elif [[ ! -f "$helm_dir/services/$name/Chart.yaml" && ! -f "$helm_dir/$name/Chart.yaml" ]]; then
    fail "chart deploy/helm/services/$name not found (for $(basename "$assertions"))"
  fi
done

# kubeconform keeps each schema it downloads with HTTP 200 in this folder, one file per URL (-cache), and reads it from
# there before the network. Without KUBECONFORM_CACHE the folder is this run's and goes with it. kubeconform needs it to
# exist, and runs as the caller's user, so the files it writes belong to the caller on CI's runner too.
schema_cache="${KUBECONFORM_CACHE:-$work/schemas}"
mkdir -p "$schema_cache"

# What kubeconform reports when it could not fetch a schema: a download that failed (its HTTP client gives up after three
# tries), an answer other than 200 and 404, or a body cut off (pkg/loader/http.go, kubeconform v0.8.0). A schema that does
# not exist (404) is not one of these: kubeconform tries the next location, and counts a kind found nowhere as skipped.
fetch_failure='^(failed downloading schema at|error while downloading schema at|failed parsing schema from) '
kubeconform_attempts=3
kubeconform_pause=10 # seconds: longer than a burst of refusals, which kubeconform's own three tries do not outlast
# Once a run of kubeconform has used all its attempts the check has failed, so each later run gets one attempt, enough
# to list what it could not check. An outage then costs one run's pauses, not every run's, and the job ends with its
# list instead of at its time limit.
fetch_failed_for_good=false

could_not_fetch() { # <report.json>: true when kubeconform gave no report, or every problem it reported is a schema it could not fetch
  jq -e '.summary' "$1" > /dev/null 2>&1 || return 0
  jq -e --arg fetch "$fetch_failure" '
    [.resources[]? | select(.status == "statusInvalid" or .status == "statusError")]
    | length > 0 and all(.status == "statusError" and (.msg | test($fetch)))' "$1" > /dev/null
}

validate() { # <rendered.yaml>: kubeconform, again while it cannot fetch a schema; then the kinds it could not check
  local attempt=1 attempts="$kubeconform_attempts"
  [[ "$fetch_failed_for_good" == true ]] && attempts=1
  while true; do
    # -verbose: without it the JSON lists only invalid objects and errors, and a skipped kind is only a number in the
    # summary (pkg/output/json.go).
    docker run --rm -i --user "$(id -u):$(id -g)" -v "$schema_cache:/schemas" "$KUBECONFORM_IMAGE" -cache /schemas \
      -strict -summary -output json -verbose -ignore-missing-schemas -kubernetes-version "${kube_version#v}" \
      -schema-location default -schema-location "$KUBECONFORM_CRD_SCHEMAS" < "$1" > "$work/kubeconform.json" || true
    if [[ $attempt -ge $attempts ]] || ! could_not_fetch "$work/kubeconform.json"; then
      break
    fi
    echo "  kubeconform could not fetch every schema (attempt $attempt of $kubeconform_attempts); again in $kubeconform_pause s:"
    jq -r '.resources[]? | select(.status == "statusError") | "    \(.kind)/\(.name): \(.msg | sub(": .*"; ""))"' \
      "$work/kubeconform.json" 2> /dev/null || echo "    no report"
    sleep "$kubeconform_pause"
    attempt=$((attempt + 1))
  done
  if could_not_fetch "$work/kubeconform.json" && [[ $attempts -eq 1 ]]; then
    echo "  kubeconform could not fetch every schema (one attempt: an earlier run already used all $kubeconform_attempts)"
  elif could_not_fetch "$work/kubeconform.json"; then
    echo "  kubeconform: no attempt of $kubeconform_attempts fetched every schema; later runs get one attempt"
    fetch_failed_for_good=true
  elif [[ $attempt -gt 1 ]]; then
    echo "  kubeconform fetched every schema on attempt $attempt of $kubeconform_attempts"
  fi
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

check_lines() { # <label> <assertion file> <rendered.json> [jq options …]: each line's expression must be true
  local label="$1" assertions="$2" rendered="$3" line expression message
  shift 3
  while IFS= read -r line; do
    [[ -z "${line// /}" || "$line" == \#* ]] && continue
    expression="${line% \# *}" message="${line##* \# }"
    if jq -e "$@" "$expression" "$rendered" > /dev/null 2>&1; then
      echo "  ok: $message"
    else
      fail "$label: $message"
    fi
  done < "$assertions"
}

assert() { # <chart-dir> <assertion file>
  local chart="$1" assertions="$2" workload namespace load_options=() e2e_options=()
  workload="$(basename "$chart")"
  namespace="$(service_namespace "$chart")"
  "$here/render.sh" "$chart" > "$work/rendered.json"
  "$here/render.sh" "$chart" \
    --set-string "workloads.$workload.config.ChecksumCheck=changed" > "$work/changed.json"
  # $load: the chart with its values-load.yaml on top, as up.sh --values load installs it; the plain render when it has none.
  if [[ -f "$chart/values-load.yaml" ]]; then
    load_options=(-f "$chart/values-load.yaml")
  fi
  "$here/render.sh" "$chart" ${load_options[@]+"${load_options[@]}"} > "$work/load.json"
  # $e2e: the same for values-e2e.yaml, as up.sh --values e2e installs it.
  if [[ -f "$chart/values-e2e.yaml" ]]; then
    e2e_options=(-f "$chart/values-e2e.yaml")
  fi
  "$here/render.sh" "$chart" ${e2e_options[@]+"${e2e_options[@]}"} > "$work/e2e.json"
  check_lines "$(basename "$chart") in $namespace" "$assertions" "$work/rendered.json" \
    --slurpfile changed "$work/changed.json" --slurpfile load "$work/load.json" --slurpfile e2e "$work/e2e.json"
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
done <<< "$installs"

# A part of the platform chart that no profile turns on yet is rendered here with its flag set.
for assertions in "$here"/platform-*.assert.jq "$here"/platform-*.refusals; do
  [[ -e "$assertions" ]] || continue
  part="$(basename "$assertions")"
  part="${part#platform-}"
  part="${part%.assert.jq}"
  part="${part%.refusals}"
  options=(--set "$part.enabled=true")
  base=/dev/null   # no profile: the chart renders this one part and nothing else
  case "$assertions" in
    *.assert.jq)
      echo "== deploy/helm/platform, part $part ($(basename "$assertions"))"
      if template_ours "$helm_dir/platform" "platform-$part" default "$base" "${options[@]}" > "$work/part.yaml"; then
        validate "$work/part.yaml" || fail "platform part $part: kubeconform"
        render_ours "$helm_dir/platform" "platform-$part" default "$base" "${options[@]}" > "$work/part.json"
        check_lines "platform part $part" "$assertions" "$work/part.json" \
          --slurpfile changed "$work/part.json" --slurpfile load "$work/part.json" --slurpfile e2e "$work/part.json"
      else
        fail "platform part $part: helm template"
      fi
      ;;
    *.refusals)
      echo "== deploy/helm/platform, part $part ($(basename "$assertions"))"
      refuse "$helm_dir/platform" "platform-$part" default "$base" "$assertions"
      ;;
  esac
done

# The platform chart's three releases, rendered together, against its assertions.
if [[ -f "$here/platform.assert.jq" ]]; then
  echo "== deploy/helm/platform (every release, platform.assert.jq)"
  while read -r chart release namespace values; do
    [[ "$chart" == "$helm_dir/platform" ]] && render_ours "$chart" "$release" "$namespace" "$values"
  done <<< "$installs" | jq -s 'add' > "$work/platform.json"
  check_lines platform "$here/platform.assert.jq" "$work/platform.json" \
    --arg floci_image "$FLOCI_IMAGE" --arg aws_cli_image "$AWS_CLI_IMAGE" --arg postgres_image "$POSTGRES_IMAGE" \
    --arg redis_image "$REDIS_IMAGE" --arg kafka_version "$KAFKA_VERSION"
fi

# The telemetry add-ons (up.sh's step observability), each at its pin with its values file and image tags, rendered
# together against tests/observability.assert.jq. A line can compare them with Compose's files: $compose_collector,
# $compose_datasources and $compose_prometheus are deploy/compose/'s collector, data source and Prometheus files.
if [[ -f "$here/observability.assert.jq" ]]; then
  echo "== the add-ons of the step observability (observability.assert.jq)"
  # A render that fails ends the check here (set -e), instead of leaving every line to fail for the wrong reason.
  while read -r release namespace var; do
    render_addon "$release" "$namespace" "$var" || exit 1
  done < <(observability_addons) | jq -s 'add' > "$work/observability.json"
  compose="$repo/deploy/compose"
  compose_collector="$(yaml_to_json < "$compose/otel-collector/config.yaml" | jq '.[0]')"
  compose_datasources="$(yaml_to_json < "$compose/grafana/provisioning/datasources/datasources.yaml" | jq '.[0]')"
  compose_prometheus="$(yaml_to_json < "$compose/prometheus/prometheus.yml" | jq '.[0]')"
  check_lines observability "$here/observability.assert.jq" "$work/observability.json" \
    --argjson compose_collector "$compose_collector" --argjson compose_datasources "$compose_datasources" \
    --argjson compose_prometheus "$compose_prometheus" \
    --arg grafana_tag "$GRAFANA_IMAGE_TAG" --arg loki_tag "$LOKI_IMAGE_TAG" --arg collector_tag "$OTEL_COLLECTOR_IMAGE_TAG"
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
