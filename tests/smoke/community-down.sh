#!/usr/bin/env bash
# With Community stopped, watching and buying still answer (Phase 8a; the plan's decision 12: the gateway does not wait for
# Community, and only its routes fail). Through the front door:
#   1. Catalog's list, the seeded video's page (with the likes Catalog last received) and its editions answer 200;
#   2. front-door.sh and routing.sh pass;
#   3. a Community route, the anonymous view call, answers a 5xx within 5 s, not a hang.
#
# Usage: tests/smoke/community-down.sh <origin> <ca-file>
#        Run it while Community is stopped (docker compose stop community). <origin> is the front door, such as
#        https://localhost:8443; ca-file is the certificate to trust, which front-door.sh and routing.sh need. Needs curl and
#        jq. LIKES, when set, is the video's likes read before the stop: its page must still show exactly that many.
set -Eeuo pipefail

origin="${1:?usage: community-down.sh <origin> <ca-file>}"
ca="${2:?usage: community-down.sh <origin> <ca-file>}"
here="$(cd "$(dirname "$0")" && pwd)"
video="00000000-0000-7000-8001-000000000011"
step="start"
# With -E the trap also runs inside $(...); only the main shell (BASH_SUBSHELL 0) reports, so a failure prints once.
trap '[ "$BASH_SUBSHELL" -gt 0 ] || echo "community-down.sh: FAILED at: $step" >&2' ERR

# The status of a request through the front door; 000 when none came (curl's --write-out), such as after --max-time.
status() {
  curl --silent --output /dev/null --write-out '%{http_code}' --cacert "$ca" "$@" || true
}

step="GET /api/videos answers 200"
test "$(status "$origin/api/videos")" = 200

step="GET /api/videos/$video answers 200 with its likes"
likes="$(curl --fail --silent --show-error --cacert "$ca" "$origin/api/videos/$video" | jq -er '.likes | numbers')"
echo "the video's page shows $likes likes${LIKES:+ (before the stop: $LIKES)}"
if [ -n "${LIKES:-}" ]; then
  test "$likes" -eq "$LIKES"
fi

step="GET /api/videos/$video/editions answers 200"
test "$(status "$origin/api/videos/$video/editions")" = 200

step="front-door.sh passes"
"$here/front-door.sh" "$origin" "$ca"

step="routing.sh passes"
"$here/routing.sh" "$origin" "$ca"

step="Community's view route answers a 5xx within 5 s"
started=$SECONDS
code="$(status --max-time 5 -X POST "$origin/api/videos/$video/views")"
echo "POST /api/videos/$video/views: $code after about $((SECONDS - started)) s"
[[ "$code" =~ ^5[0-9][0-9]$ ]]

echo "community-down.sh: all checks passed"
