#!/usr/bin/env bash
# The front door's own answers: health, the app and an app route, X-Trace-Id and the 413 problem (ADR 0024).
#
# Usage: tests/smoke/front-door.sh <origin> <ca-file>
#        (for example https://localhost:8443 and the certificate Nginx made; needs curl and jq)
# SMOKE_RETRIES (default 30) is how often the first request is retried, 2 s apart, while the stack is still coming up.
set -Eeuo pipefail

origin="${1:?usage: front-door.sh <origin> <ca-file>}"
ca="${2:?usage: front-door.sh <origin> <ca-file>}"
retries="${SMOKE_RETRIES:-30}"
step="start"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
trap 'echo "front-door.sh: FAILED at: $step" >&2' ERR

step="the front door is healthy"
curl --fail --silent --show-error --retry "$retries" --retry-delay 2 --retry-all-errors --cacert "$ca" "$origin/healthz"

step="the front door serves the app and an app route"
# An app route is not a file: Nginx falls back to index.html, and the app's router (React Router) takes it from there.
for path in / /orders/x; do
  page="$(curl --fail --silent --show-error --cacert "$ca" "$origin$path")"
  grep -q '<app-root' <<<"$page"
done

step="the front door's search has X-Trace-Id"
# Nginx starts the trace and returns its id: 32 lower-case hex characters.
headers="$(curl --fail --silent --show-error --cacert "$ca" -D - -o /dev/null "$origin/api/videos?q=sourdough")"
tr -d '\r' <<<"$headers" | grep -Eq '^[Xx]-[Tt]race-[Ii]d: [0-9a-f]{32}$'

step="the front door answers 413 as a problem"
# 2 MB against client_max_body_size 1m: Nginx refuses it before the gateway sees a byte.
status="$(head -c 2000000 /dev/zero | curl -s -o "$work/body.json" -w '%{http_code}' --cacert "$ca" -X POST --data-binary @- "$origin/api/orders")"
echo "status: $status"
test "$status" = 413
jq -e '.type == "urn:newstore:problem:too-large"' "$work/body.json"
# The edge's own problems name their trace as the services' do (traceId, W3C traceparent's form): the 413 never reaches
# a service, and on the cluster it has no X-Trace-Id header (ADR 0032).
jq -e '.traceId | test("^00-[0-9a-f]{32}-[0-9a-f]{16}-01$")' "$work/body.json"

echo "front-door.sh: all checks passed"
