#!/bin/sh
# Makes a self-signed certificate for localhost on the first start, and again when it has under 30 days left.
set -eu
dir=/etc/nginx/certs
crt="$dir/localhost.crt"
key="$dir/localhost.key"
if [ -s "$crt" ] && [ -s "$key" ] && openssl x509 -in "$crt" -noout -checkend 2592000 >/dev/null; then
    exit 0
fi
mkdir -p "$dir"
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -noenc -days 365 \
    -subj "/CN=localhost" \
    -addext "subjectAltName=DNS:localhost,IP:127.0.0.1" \
    -addext "basicConstraints=critical,CA:FALSE" \
    -addext "keyUsage=critical,digitalSignature" \
    -addext "extendedKeyUsage=serverAuth" \
    -keyout "$key" -out "$crt"
echo "$0: made a self-signed certificate for localhost"
