#!/usr/bin/env bash
# That the gateway refuses a flood: 400 anonymous searches, 100 at a time, from one address. Each gateway pod has a token bucket
# (60 tokens, 20 back a second, ADR 0025). With two pods the front door's requests are split between them, so the 400 are about
# 200 each; a pod lets 60 plus its refill through while the flood lasts, so at least 60 answers are 200 (even if one pod
# took every request) and, at 2 x (60 + 20 x seconds) well under 400 for any flood of a few seconds, some are 429.
#
# Usage: tests/smoke/flood.sh <origin> <ca-file>
#        (for example https://localhost:8443 and the certificate Nginx made; needs curl)
# [1-400] is curl's URL globbing: it makes 400 transfers, and #1 in the output name is the number of each.
set -Eeuo pipefail

origin="${1:?usage: flood.sh <origin> <ca-file>}"
ca="${2:?usage: flood.sh <origin> <ca-file>}"
step="the gateway refuses a flood"
flood="$(mktemp -d)"
trap 'rm -rf "$flood"' EXIT
trap 'echo "flood.sh: FAILED at: $step" >&2' ERR

curl --silent --show-error --cacert "$ca" --parallel --parallel-max 100 \
  --output "$flood/#1.json" --write-out '%{http_code} %{filename_effective} %header{retry-after}\n' \
  "$origin/api/videos?n=[1-400]" > "$flood/answers.txt"
cut -d' ' -f1 "$flood/answers.txt" | sort | uniq -c
ok="$(grep -c '^200 ' "$flood/answers.txt" || true)"
refused=0
while read -r status file retry_after; do
  if [ "$status" = 429 ] && [ -n "$retry_after" ] && grep -q 'urn:newstore:problem:too-many-requests' "$file"; then
    refused=$((refused + 1))
  fi
done < "$flood/answers.txt"
echo "200: $ok; 429 problems with Retry-After: $refused"
step="at least 60 answers of 200"
test "$ok" -ge 60
step="at least one 429 problem with Retry-After"
test "$refused" -ge 1

echo "flood.sh: all checks passed"
