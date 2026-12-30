#!/usr/bin/env bash
# Installs Ubuntu's ffmpeg package on a GitHub-hosted Ubuntu 24.04 runner: the same package as the worker image's
# (ADR 0020).
#
# Usage: .github/scripts/install-ffmpeg.sh        (ci.yml's build-test and nightly.yml's large-upload run it)
#
# Four times from 2026-12-21 to 12-30 a mirror that sent at 80 to 154 kB/s from start to end cost build-test its 15
# minutes (#220). apt's own timeout ends a connection that sends nothing, never one that is only slow, so the download
# is bounded here: up to 3 attempts of 90 s each, 10 s apart. An attempt only downloads (apt-get --download-only), so
# cutting one never leaves dpkg half done; dpkg installs once, from apt's cache, after an attempt has finished.
#
# The runner reads Ubuntu's archive through a list of mirrors: its sources name mirror+file:/etc/apt/apt-mirrors.txt,
# whose first mirror is its cloud's (azure.archive.ubuntu.com on Azure), then archive.ubuntu.com, then
# security.ubuntu.com (runner-images, configure-apt-sources.sh). apt leaves a mirror when a file fails, never when it is
# slow. So once an attempt has run out of time, the next ones read the same sources through a copy of that list without
# its first mirror. An attempt that apt itself failed is tried again on the same mirror. Either way apt checks the
# archive's signature with the keyring the sources name (Signed-By), so every mirror serves the same package.
# When the attempt that worked was not the first, a warning annotation says which one it was and which mirrors each
# attempt asked. The workflow step's timeout-minutes bounds the whole.
set -euo pipefail

attempts=3
seconds=90 # one attempt: apt-get update and the download, which took 6 to 20 s in 17 green runs
pause=10   # seconds between two attempts
mirrors=/etc/apt/apt-mirrors.txt
sources=/etc/apt/sources.list.d/ubuntu.sources

apt_options=() # none: the runner's sources; after a cut attempt, a copy of them without the first mirror
without=""     # the mirror the attempts left, for the log and the annotation

# Points apt_options at a copy of the runner's sources whose mirror list lacks its first mirror, or says why it cannot.
leave_the_first_mirror() {
  local first copy
  first="$(awk 'NF && $1 !~ /^#/ { print $1; exit }' "$mirrors" 2> /dev/null || true)"
  if [[ -z "$first" ]] || ! grep -qF "mirror+file:$mirrors" "$sources" 2> /dev/null; then
    echo "The sources read no mirror list ($mirrors), so the next attempt uses the same mirror"
    return 0
  fi
  copy="$(mktemp -d)"
  chmod 755 "$copy" # apt reads the mirror list as its user _apt
  grep -vF "$first" "$mirrors" > "$copy/apt-mirrors.txt" || true
  if ! grep -q '[^[:space:]]' "$copy/apt-mirrors.txt"; then
    echo "$mirrors names no mirror after $first, so the next attempt uses the same mirror"
    return 0
  fi
  mkdir "$copy/sources.list.d"
  sed "s|mirror+file:$mirrors|mirror+file:$copy/apt-mirrors.txt|" "$sources" > "$copy/sources.list.d/ubuntu.sources"
  apt_options=(-o "Dir::Etc::SourceParts=$copy/sources.list.d")
  without="${first#*://}"
  without="${without%%/*}"
  echo "The next attempts read Ubuntu's archive without $without, from:" \
    "$(awk '{ print $1 }' "$copy/apt-mirrors.txt" | paste -sd ' ' -)"
}

# The hosts of apt's "Get:" lines in an attempt's output, with how many each got: "requests to archive.ubuntu.com
# (98)". apt prints "Get:" when it asks for a file, so a file it then asks of the next mirror counts for both.
served() { # <output>
  local hosts
  hosts="$(sed -nE 's|^Get:[0-9]+ [a-z+]+://([^/ ]+).*|\1|p' "$1" | sort | uniq -c |
    awk '{ printf "%s%s (%s)", sep, $2, $1; sep = ", " }')"
  if [[ -n "$hosts" ]]; then echo "requests to $hosts"; else echo "no request"; fi
}

earlier=""
output="$(mktemp)"
for attempt in $(seq "$attempts"); do
  where="${without:+, without $without}"
  echo "Download attempt $attempt of $attempts (up to $seconds s$where)"
  status=0
  sudo timeout "$seconds" \
    sh -c 'apt-get "$@" update && apt-get "$@" install -y --download-only --no-install-recommends ffmpeg' \
    sh "${apt_options[@]}" 2>&1 | tee "$output" || status=$?
  if [[ $status -eq 0 ]]; then
    earlier="$earlier; attempt $attempt$where: $(served "$output")"
    break
  fi
  reason="exit $status"
  [[ $status -ne 124 ]] || reason="not done after $seconds s" # 124: timeout ended the attempt
  earlier="$earlier; attempt $attempt$where: $reason, $(served "$output")"
  if [[ $attempt -eq $attempts ]]; then
    echo "::error title=FFmpeg's packages were not downloaded (#220)::${earlier#; }"
    exit 1
  fi
  echo "Download attempt $attempt of $attempts: $reason; again in $pause s"
  if [[ $status -eq 124 && -z "$without" ]]; then
    leave_the_first_mirror
  fi
  sleep "$pause"
done
if [[ $attempt -gt 1 ]]; then
  echo "::warning title=FFmpeg's packages were downloaded on attempt $attempt of $attempts (#220)::${earlier#; }"
fi

# From apt's cache, read through the sources of the attempt that worked, so nothing is left to download.
sudo apt-get "${apt_options[@]}" install -y --no-install-recommends ffmpeg
# sed reads to the end: head would close the pipe while ffmpeg may still write, and pipefail would fail on its SIGPIPE.
ffmpeg -version | sed -n 1p
