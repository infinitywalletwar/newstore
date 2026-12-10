#!/usr/bin/env bash
# That Keycloak issues a token to a service (the client credentials grant, ADR 0012).
#
# Usage: tests/smoke/service-token.sh <keycloak-url> <client-id> <secret>
#        (for example http://localhost:8180 orders <secret>; needs curl and jq)
# SMOKE_RETRIES (default 10) is how often the request is retried, 3 s apart, while Keycloak is still coming up.
set -Eeuo pipefail

keycloak="${1:?usage: service-token.sh <keycloak-url> <client-id> <secret>}"
client="${2:?usage: service-token.sh <keycloak-url> <client-id> <secret>}"
secret="${3:?usage: service-token.sh <keycloak-url> <client-id> <secret>}"
retries="${SMOKE_RETRIES:-10}"
step="Keycloak issues a service token"
trap 'echo "service-token.sh: FAILED at: $step" >&2' ERR

token="$(curl --fail --silent --show-error --retry "$retries" --retry-delay 3 --retry-all-errors \
  --data grant_type=client_credentials --data-urlencode "client_id=$client" --data-urlencode "client_secret=$secret" \
  "$keycloak/realms/newstore/protocol/openid-connect/token")"
jq -e '.access_token | length > 0' <<<"$token" > /dev/null

echo "service-token.sh: all checks passed"
