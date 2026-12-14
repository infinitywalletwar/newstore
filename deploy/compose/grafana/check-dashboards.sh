#!/usr/bin/env bash
# Checks that Grafana loaded newstore's dashboards and that every metric their panels query exists in Prometheus, so an empty
# panel means a quiet system and not a misspelt name.
#
# Usage: deploy/compose/grafana/check-dashboards.sh [grafana-url] [prometheus-url] [dashboards-dir]
#        (defaults http://localhost:3000 and http://localhost:9090; needs jq and curl). A third argument adds every JSON
#        file of another directory to the two of dashboards/ here: the cluster's own, deploy/helm/addons/dashboards.
#
# Run it after a purchase: Prometheus knows a metric only once a service has recorded it. A metric that can stay absent after
# one (a retry that needs a dependency down) is listed, with its reason, in metrics-may-be-absent.txt next to this script.
set -euo pipefail

grafana="${1:-http://localhost:3000}"
prometheus="${2:-http://localhost:9090}"
here="$(cd "$(dirname "$0")" && pwd)"
dashboards=("$here/dashboards/checkout.json" "$here/dashboards/kafka.json")
if [[ -n "${3:-}" ]]; then
    for file in "$3"/*.json; do
        [[ -e "$file" ]] && dashboards+=("$file")
    done
fi
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

# 1. Grafana provisioned every dashboard (anonymous access, so no sign-in).
curl --fail --silent --show-error "$grafana/api/search?type=dash-db" > "$work/search.json"
for file in "${dashboards[@]}"; do
    uid="$(jq -r '.uid' "$file")"
    if ! jq -e --arg uid "$uid" 'any(.[]; .uid == $uid)' "$work/search.json" > /dev/null; then
        echo "no dashboard $uid in Grafana ($grafana); was $(basename "$file") provisioned? Restart grafana after a change." >&2
        exit 1
    fi
done

# 2. The names Prometheus has, and the names allowed to be missing (the text before a '#', trimmed).
curl --fail --silent --show-error "$prometheus/api/v1/label/__name__/values" | jq -r '.data[]' > "$work/known.txt"
sed -e 's/#.*//' -e 's/[[:space:]]//g' -e '/^$/d' "$here/metrics-may-be-absent.txt" >> "$work/known.txt"

# 3. Every expr of every panel (rows nest panels, so walk the whole document), as "file<TAB>panel<TAB>expr". A panel without a
#    title is "(untitled)": an empty field would vanish when `read` splits on the tab, and the panel's names would go unchecked.
for file in "${dashboards[@]}"; do
    jq -r --arg file "$(basename "$file")" \
        '.. | objects | select(has("targets")) | (.title // "" | if . == "" then "(untitled)" else . end) as $panel
         | .targets[] | select(.expr? // "" | length > 0)
         | [$file, $panel, (.expr | gsub("[\\n\\t]"; " "))] | @tsv' "$file"
done > "$work/exprs.tsv"

# 4. A metric name is an identifier that ends in _total, _bucket, _count or _sum, or starts with kafka_, kube_ (kube-state-metrics)
#    or container_ (the kubelet's cAdvisor). Quoted strings (label values such as a route) are removed first, so a word inside
#    one is never taken for a metric.
failures=0
checked=0
while IFS=$'\t' read -r file panel expr; do
    names="$(printf '%s\n' "$expr" | sed -E 's/"([^"\\]|\\.)*"//g' | grep -oE '[a-zA-Z_:][a-zA-Z0-9_:]*' \
        | grep -E '(_total|_bucket|_count|_sum)$|^(kafka|kube|container)_' | sort -u || true)"
    for name in $names; do
        checked=$((checked + 1))
        if ! grep -Fxq "$name" "$work/known.txt"; then
            echo "$file, panel \"$panel\": Prometheus has no metric $name (and metrics-may-be-absent.txt does not list it)" >&2
            failures=$((failures + 1))
        fi
    done
done < "$work/exprs.tsv"

if [ "$failures" -gt 0 ]; then
    exit 1
fi
echo "ok: all ${#dashboards[@]} dashboards are in Grafana, and $checked metric names in $(wc -l < "$work/exprs.tsv" | tr -d ' ') queries are known"
