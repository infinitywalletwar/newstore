#!/usr/bin/env bash
# What the gateway does with a request that comes through the front door: forward a search, refuse an anonymous upload, forward the
# warehouse, and refuse an anonymous upgrade to the tracking hub (ADR 0024).
#
# Usage: tests/smoke/routing.sh <origin> <ca-file>
#        (for example https://localhost:8443 and the certificate Nginx made; needs curl and jq)
set -Eeuo pipefail

origin="${1:?usage: routing.sh <origin> <ca-file>}"
ca="${2:?usage: routing.sh <origin> <ca-file>}"
step="start"
trap 'echo "routing.sh: FAILED at: $step" >&2' ERR

step="the gateway forwards a search to Catalog"
search="$(curl --fail --silent --show-error --cacert "$ca" "$origin/api/videos?q=sourdough")"
grep -q '"total":1' <<<"$search"

step="the gateway answers 401 to an anonymous upload"
# The gateway checks the session before it proxies, so this needs no Media service behind it.
test "$(curl -s -o /dev/null -w '%{http_code}' --cacert "$ca" -X POST "$origin/api/uploads")" = 401

step="the gateway forwards the warehouse to Delivery"
warehouse="$(curl --fail --silent --show-error --cacert "$ca" "$origin/api/delivery/warehouse")"
jq -e '.name | length > 0' <<<"$warehouse"

step="the gateway answers 401 to an anonymous upgrade to the tracking hub"
# A real WebSocket upgrade through Nginx, Kestrel and YARP: the gateway asks for a session before it forwards anything.
status="$(curl -s -o /dev/null -w '%{http_code}' --cacert "$ca" --http1.1 -H 'Connection: Upgrade' -H 'Upgrade: websocket' \
  -H 'Sec-WebSocket-Version: 13' -H 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==' "$origin/api/hubs/tracking")"
echo "status: $status"
test "$status" = 401

echo "routing.sh: all checks passed"
