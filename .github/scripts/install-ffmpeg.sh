#!/usr/bin/env bash
# Installs Ubuntu's ffmpeg package on a GitHub-hosted Ubuntu 24.04 runner: the same package as the worker image's
# (ADR 0020).
#
# Usage: .github/scripts/install-ffmpeg.sh        (ci.yml's build-test and nightly.yml's large-upload run it)
#
# Four times from 2026-12-21 to 12-30 a mirror that sent at 80 to 154 kB/s from start to end cost build-test its 15
# minutes (#220). apt's own timeout ends a connection that sends nothing, never one that is only slow, so the download
# is bounded here: up to 3 attempts of 90 s each, 10 s apart. An attempt only downloads (apt-get --download-only), so
# cutting one never leaves dpkg half done; dpkg installs once, from apt's cache, after an attempt has finished. When
# that was not the first attempt, a warning annotation says which one it was. The workflow step's timeout-minutes
# bounds the whole.
set -euo pipefail

attempts=3
seconds=90 # one attempt: apt-get update and the download, which took 6 to 20 s in 17 green runs
pause=10   # seconds between two attempts

earlier=""
for attempt in $(seq "$attempts"); do
  echo "Download attempt $attempt of $attempts (up to $seconds s)"
  status=0
  sudo timeout "$seconds" sh -c 'apt-get update && apt-get install -y --download-only --no-install-recommends ffmpeg' ||
    status=$?
  if [[ $status -eq 0 ]]; then
    break
  fi
  reason="exit $status"
  [[ $status -ne 124 ]] || reason="not done after $seconds s" # 124: timeout ended the attempt
  earlier="$earlier; attempt $attempt: $reason"
  if [[ $attempt -eq $attempts ]]; then
    echo "::error title=FFmpeg's packages were not downloaded (#220)::${earlier#; }"
    exit 1
  fi
  echo "Download attempt $attempt of $attempts: $reason; again in $pause s"
  sleep "$pause"
done
if [[ $attempt -gt 1 ]]; then
  echo "::warning title=FFmpeg's packages were downloaded on attempt $attempt of $attempts (#220)::${earlier#; }"
fi

sudo apt-get install -y --no-install-recommends ffmpeg
# sed reads to the end: head would close the pipe while ffmpeg may still write, and pipefail would fail on its SIGPIPE.
ffmpeg -version | sed -n 1p
