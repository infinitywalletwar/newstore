#!/usr/bin/env bash
# What the seed left behind: the sample video and its edition in Catalog, the sample at 720p in the bucket, the playback URL that
# answers anonymously, and the private original.
#
# Usage: tests/smoke/seed.sh <api-base> <s3-url> [ca-file]
#        <api-base> is where Catalog's routes start: http://localhost:8101 on Compose, https://localhost:8443/api on kind.
#        <s3-url> is the bucket's store, http://localhost:4566. ca-file is the certificate to trust for https. Needs curl and jq.
# SMOKE_RETRIES (default 15) is how often the edition is looked for, 2 s apart.
set -Eeuo pipefail

api="${1:?usage: seed.sh <api-base> <s3-url> [ca-file]}"
s3="${2:?usage: seed.sh <api-base> <s3-url> [ca-file]}"
ca_args=()
if [ -n "${3:-}" ]; then
  ca_args=(--cacert "$3")
fi
attempts="${SMOKE_RETRIES:-15}"
video="00000000-0000-7000-8001-000000000011"
step="start"
trap 'echo "seed.sh: FAILED at: $step" >&2' ERR

step="Catalog finds the seeded video"
found="$(curl --fail --silent --show-error ${ca_args[@]+"${ca_args[@]}"} "$api/videos?q=sourdough")"
grep -q '"total":1' <<<"$found"

step="Catalog lists the seeded edition of a sample video"
# The snapshot travels Inventory, Kafka, Catalog: retry for up to 30 s. The load test also creates Digital editions of this video
# (10 copies each), so the check looks for what only the seeded edition has: 1000 copies.
for attempt in $(seq 1 "$attempts"); do
  editions="$(curl --fail --silent --show-error ${ca_args[@]+"${ca_args[@]}"} "$api/videos/$video/editions" || true)"
  if grep -q '"copiesTotal":1000' <<<"$editions"; then
    break
  fi
  if [ "$attempt" = "$attempts" ]; then
    echo "The sample video has no seeded edition (1000 copies) after $attempts attempts" >&2
    false
  fi
  sleep 2
done

step="the seeded sample plays at 720p"
master="$(curl --fail --silent --show-error ${ca_args[@]+"${ca_args[@]}"} "$s3/newstore-media/hls/sample/master.m3u8")"
grep -q 'RESOLUTION=1280x720' <<<"$master"

step="the seeded video's playback URL answers anonymously"
# Catalog builds playbackUrl from the video's HLS path; the player fetches exactly this address.
detail="$(curl --fail --silent --show-error ${ca_args[@]+"${ca_args[@]}"} "$api/videos/$video")"
url="$(jq -er '.playbackUrl' <<<"$detail")"
echo "playbackUrl: $url"
test "$(curl -s -o /dev/null -w '%{http_code}' ${ca_args[@]+"${ca_args[@]}"} "$url")" = 200

step="the sample's original is private"
test "$(curl -s -o /dev/null -w '%{http_code}' ${ca_args[@]+"${ca_args[@]}"} "$s3/newstore-media/originals/sample.mp4")" = 403

echo "seed.sh: all checks passed"
