#!/usr/bin/env bash
# Fails when a secret value is in git: in a values file, in a ConfigMap a chart of ours renders, or as a Secret with
# data that a chart of ours renders (every install of lib.sh's our_installs) (.claude/rules/cluster.md, "Secrets": a chart names the Secret it reads and never holds a value).
#
# Usage: deploy/helm/tests/check-secrets.sh [values file …]   (needs helm, jq and ruby; no cluster)
#        With arguments it checks those values files only, e.g. a copy with a planted password.
#
# What looks like a credential:
#   - a value with "password=", "pwd=" or "psw=" in it, in any case (a connection string with its password; Npgsql
#     reads PSW and PWD as Password, NpgsqlConnectionStringBuilder);
#   - a private key ("-----BEGIN … PRIVATE KEY-----");
#   - a non-empty literal under a key with a word password, passwd, secret, token, key, apikey or credentials in it,
#     split at camelCase, "_", "-", "." and "__" (so Auth__ClientSecret is one and keycloakUrl is not). In an entry of
#     a workload's `secrets` list only `secret` and `key` are exempt: they name a Secret and its key, not a value.
#   - in a ConfigMap value that is JSON (the realm file), the same rules apply to every key and value inside it, and a
#     credentials[].value is a credential. A "${NAME}" placeholder is not a literal: Keycloak fills it from its environment.
# A known exception is a line of secrets-allowed.txt: the location this script prints, then "#" and the reason.
set -euo pipefail
shopt -s nullglob

# shellcheck source-path=SCRIPTDIR source=lib.sh
. "$(dirname "$0")/lib.sh"
# Read the installs first: a failure inside a process substitution would end the loop quietly, with the rest unchecked.
installs="$(our_installs)" || exit 1
here="$tests_dir"
repo="$repo_root"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT


# Emits "<location>\t<why>" for each finding in a JSON array of documents; $prefix starts the location.
findings() {
  jq -r --arg prefix "$1" '
    def words: [splits("__|[_.\\-]") | gsub("(?<a>[a-z0-9])(?<b>[A-Z])"; "\(.a) \(.b)") | splits(" ")]
      | map(ascii_downcase);
    def named_like_a_credential:
      type == "string" and (words | any(. == "password" or . == "passwd" or . == "secret" or . == "token"
        or . == "key" or . == "apikey" or . == "credentials"));
    def placeholder: type == "string" and test("^\\$\\{[A-Za-z0-9_]+\\}$");
    def a_credential_value($path): ($path | length) >= 2 and $path[-1] == "value" and $path[-3] == "credentials";
    def check($path; $value):
      ($path | map(tostring) | join(".")) as $where
      | ($value | tostring) as $text
      | if ($value | placeholder) then empty
        elif a_credential_value($path) and $text != "" then "\($prefix)\($where)\tis the literal value of a credential"
        elif ($text | test("(password|pwd|psw)\\s*="; "i")) then "\($prefix)\($where)\tholds a password="
        elif ($text | test("-----BEGIN [A-Z ]*PRIVATE KEY-----")) then "\($prefix)\($where)\tholds a private key"
        elif ($path[-1] | named_like_a_credential) and ($value | type) != "boolean" and $text != "" and $text != "true" and $text != "false"
          and (($path | length) >= 3 and $path[-3] == "secrets" and ($path[-2] | type) == "number"
            and ($path[-1] == "secret" or $path[-1] == "key") | not)
          then "\($prefix)\($where)\tis a literal under a key named like a credential"
        else empty end;
    .[] | . as $doc | paths(scalars) as $p | check($p; $doc | getpath($p))'
}

# Rendered objects: a ConfigMap is checked like a values file; a Secret with data is a value in git.
rendered_findings() { # <chart location> <rendered.json>
  jq -r --arg chart "$1" '
    .[] | select(.kind == "Secret" and (((.data // {}) | length) + ((.stringData // {}) | length)) > 0)
    | "\($chart):Secret/\(.metadata.name)\trenders a Secret with data"' "$2"
  # A value that is a JSON object or array (the realm file) is read as JSON, so its keys and values are checked too.
  jq -c '[.[] | select(.kind == "ConfigMap") | {(.metadata.name): ((.data // {}) | map_values(
      (try fromjson catch .) as $parsed | if ($parsed | type) == "object" or ($parsed | type) == "array" then $parsed else . end))}]' "$2" \
    | findings "$1:ConfigMap/"
}

if [[ $# -gt 0 ]]; then
  values_files=("$@")
else
  values_files=()
  while IFS= read -r file; do values_files+=("$file"); done < <(
    find "$helm_dir" -name '*.yaml' -not -path '*/templates/*' -not -path '*/charts/*' -not -name Chart.yaml | sort)
fi

: > "$work/findings.txt"
for file in "${values_files[@]}"; do
  yaml_to_json < "$file" | findings "${file#"$repo"/}:" >> "$work/findings.txt"
done
if [[ $# -eq 0 ]]; then
  while read -r chart release namespace values; do
    render_ours "$chart" "$release" "$namespace" "$values" > "$work/rendered.json"
    rendered_findings "${chart#"$repo"/}" "$work/rendered.json" >> "$work/findings.txt"
  done <<< "$installs"
  # A part of the platform chart that no profile turns on yet (check-charts.sh renders it the same way).
  while read -r part; do
    [[ -n "$part" ]] || continue
    render_ours "$helm_dir/platform" "platform-$part" default /dev/null --set "$part.enabled=true" > "$work/rendered.json"
    rendered_findings "deploy/helm/platform" "$work/rendered.json" >> "$work/findings.txt"
  done < <(platform_parts)
fi

# Every allowed location needs its reason.
allowed="$here/secrets-allowed.txt"
if grep -v '^[[:space:]]*#' "$allowed" | grep -v '^[[:space:]]*$' | grep -v '[^[:space:]][[:space:]]*#.*[^[:space:]]' > "$work/no-reason.txt"; then
  sed 's/^/FAIL secrets-allowed.txt has a line without a reason: /' "$work/no-reason.txt" >&2
  exit 1
fi
sed -e 's/#.*//' -e 's/[[:space:]]//g' -e '/^$/d' "$allowed" > "$work/allowed.txt"

status=0
while IFS=$'\t' read -r location why; do
  if grep -qxF "$location" "$work/allowed.txt"; then
    echo "allowed: $location ($why)"
  else
    echo "FAIL $location $why" >&2
    status=1
  fi
done < "$work/findings.txt"

if [[ $status -eq 0 ]]; then
  echo "no secret value found"
fi
exit "$status"
