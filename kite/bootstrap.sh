#!/usr/bin/env bash
# Assemble a fresh stable runtime without touching any service or user data.
set -euo pipefail
[[ $1 =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ && $(uname -sm) == 'Linux aarch64' ]]
stem=t3-${1#v}-linux-arm64
out=$(realpath -m "$2")
mkdir -m 700 "$out"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
cd "$tmp"
fetch() {
  local base="https://github.com/$1/releases/download/$2"
  curl --retry 3 -fsSL "$base/$stem.tar.gz" -o "$stem.tar.gz"
  curl --retry 3 -fsSL "$base/SHA256SUMS" | awk -v f="$stem.tar.gz" '$2==f || $2=="*"f' | sha256sum -c -
}
fetch projectkite/kite-arm64 "$1"
tar -xf "$stem.tar.gz" --strip-components=1 -C "$out"
test -f "$out/kite.json"
fetch pingdotgg/t3code "$1"
tar -xf "$stem.tar.gz" --strip-components=1 -C "$out" --wildcards --no-wildcards-match-slash '*/'{client,lib,node_modules,resource-monitor}
test -f "$out/node_modules/undici/package.json"
[[ $("$out/t3" --version) == "t3 $1" ]]
"$out/t3" service install --help >/dev/null
echo "Ready in $out. No services were changed."
