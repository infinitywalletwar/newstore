#!/usr/bin/env bash
# An anonymous viewer is the gateway's key, made from the address the trusted proxy reported and the User-Agent, never from a
# header the client sends (Phase 8a, A11; the design's "not proven" row 3). Through the public API only: five view calls of the
# seeded video, from two viewers, must raise its views by exactly 2.
#   1, 2. one User-Agent made for this run, twice: one viewer, counted once in 30 minutes.
#   3.    another User-Agent: another viewer.
#   4.    the first User-Agent with a forged X-Viewer-Key: the gateway replaces the key, so the first viewer again.
#   5.    the first User-Agent with a forged X-Forwarded-For: the front door writes that header itself, so the first viewer again.
# The count reaches Catalog through Community's flush (5 s), its stats publisher and Kafka, so it is polled.
#
# Usage: tests/smoke/views.sh <origin> [ca-file]
#        <origin> is the front door, such as https://localhost:8443. ca-file is the certificate to trust for https. Needs curl
#        and jq. VIEWS_WAIT (default 60) is how many seconds to wait for the count to rise; VIEWS_SETTLE (default 15) how many
#        more it must then stay, so that a view a later flush would add is seen.
set -Eeuo pipefail

origin="${1:?usage: views.sh <origin> [ca-file]}"
ca_args=()
if [ -n "${2:-}" ]; then
  ca_args=(--cacert "$2")
fi
wait_seconds="${VIEWS_WAIT:-60}"
settle_seconds="${VIEWS_SETTLE:-15}"
video="00000000-0000-7000-8001-000000000011"
step="start"
trap 'echo "views.sh: FAILED at: $step" >&2' ERR

# New for every run, so a second run within a viewer's 30 minutes makes new viewers too.
run="$(date +%s)-$$"
agent="newstore-views-smoke/$run"
other_agent="newstore-views-smoke-other/$run"
forged_key="$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n')"
forged_address="198.51.100.$((RANDOM % 254 + 1))"

# The seeded video's views, as Catalog's card shows them.
views() {
  curl --fail --silent --show-error ${ca_args[@]+"${ca_args[@]}"} "$origin/api/videos?ids=$video" |
    jq -er --arg id "$video" '.items[] | select(.id == $id) | .views'
}

# One view call as a browser makes it, signed out, with User-Agent $1 and any further curl arguments. Community answers 202.
view() {
  local agent="$1"
  shift
  local status
  status="$(curl --silent --output /dev/null --write-out '%{http_code}' ${ca_args[@]+"${ca_args[@]}"} -X POST \
    --user-agent "$agent" "$@" "$origin/api/videos/$video/views")"
  echo "  POST /api/videos/$video/views: $status"
  test "$status" = 202
}

step="Catalog shows the seeded video's views"
before="$(views)"
echo "views before: $before"

step="the first viewer's first view is accepted"
view "$agent"
step="the first viewer's second view is accepted"
view "$agent"
step="another User-Agent's view is accepted"
view "$other_agent"
step="a view with a forged X-Viewer-Key is accepted"
view "$agent" --header "X-Viewer-Key: $forged_key"
step="a view with a forged X-Forwarded-For is accepted"
view "$agent" --header "X-Forwarded-For: $forged_address"

step="the views rise by 2 within ${wait_seconds} s"
expected=$((before + 2))
started=$SECONDS
now="$before"
while [ "$now" -lt "$expected" ] && [ $((SECONDS - started)) -lt "$wait_seconds" ]; do
  sleep 2
  now="$(views)"
done
echo "views after $((SECONDS - started)) s: $now (expected $expected)"
test "$now" -eq "$expected"

step="the views stay at $expected for ${settle_seconds} s"
settled=$SECONDS
while [ $((SECONDS - settled)) -lt "$settle_seconds" ]; do
  sleep 2
  now="$(views)"
  if [ "$now" -ne "$expected" ]; then
    echo "views changed to $now, expected $expected: another viewer was counted (a forged header, or a view not from this script)" >&2
    false
  fi
done

echo "views.sh: all checks passed (views $before -> $now)"
