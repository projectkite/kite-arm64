#!/usr/bin/env bash
# CI supplies the Node version pinned in package.json.
set -euo pipefail
[[ $1 =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ && $(uname -sm) == 'Linux aarch64' ]]
export APP_VERSION=${1#v} CI=true
unset MAI_WORKER_FILE CPR_ACCOUNT_LABELS_FILE
out=$(realpath "$2")
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
manager=$(jq -r .packageManager package.json)
[[ $manager =~ ^pnpm@[0-9]+\.[0-9]+\.[0-9]+(\+sha[0-9]+\.[a-f0-9]+)?$ ]]
(cd "$tmp" && npm install --no-audit --no-fund --no-save "${manager%%+*}")
export PATH="$tmp/node_modules/.bin:$PWD/node_modules/.bin:$PATH"
pnpm --filter 't3...' --filter './scripts...' --filter './oxlint-plugin-t3code' --filter '@t3tools/monorepo' install --frozen-lockfile --ignore-scripts --reporter=default
(cd apps/server && vp test run src/speech/{mai,SpeechService,model,http,stream}.test.ts src/usage/{UsageLimitSources,cprPeerQuota}.test.ts src/cloud/{pinnedRuntime,selfUpdate}.test.ts)
# Include only upstream's public pairing configuration.
for name in T3CODE_CLERK_PUBLISHABLE_KEY T3CODE_CLERK_JWT_TEMPLATE T3CODE_CLERK_CLI_OAUTH_CLIENT_ID T3CODE_RELAY_URL; do
  value=$(sed -n "s/^$name=//p" .env.example)
  [[ -n $value ]] || { echo "Missing public setting $name" >&2; exit 1; }
  export "$name=$value"
done
node apps/server/scripts/cli.ts build-exe
stem=t3-$APP_VERSION-linux-arm64
root="$tmp/$stem"
mkdir -p "$root" "$out"
cp apps/server/dist-exe/t3 LICENSE "$root/"
jq -n --arg version "$APP_VERSION" --arg fork "$(git rev-parse HEAD)" '{version:$version,fork:$fork}' > "$root/kite.json"
patchelf --page-size 65536 --set-rpath '$ORIGIN/lib' "$root/t3"
node --input-type=module - "$root/t3" <<'JS'
import { readFileSync } from 'node:fs';
import { assertLinuxArm64PageCompatibility } from './scripts/lib/linux-arm64-sea.ts';
assertLinuxArm64PageCompatibility(readFileSync(process.argv[2]));
JS
tar -C "$tmp" -czf "$out/$stem.tar.gz" "$stem"
(cd "$out" && sha256sum "$stem.tar.gz" > SHA256SUMS)
# Test the packaged executable with exactly the resources the native updater downloads.
base=https://github.com/pingdotgg/t3code/releases/download/$1
(cd "$tmp"
 curl --retry 3 -fsSLO "$base/$stem.tar.gz"
 curl --retry 3 -fsSL "$base/SHA256SUMS" | awk -v f="$stem.tar.gz" '$2==f || $2=="*"f' | sha256sum -c -
 tar -tf "$stem.tar.gz" | cut -d/ -f2 | sed '/^$/d' | sort -u > entries
 diff -u <(printf '%s\n' client lib node_modules resource-monitor t3) entries
 tar -xf "$stem.tar.gz" -C "$root" --strip-components=1 --wildcards --no-wildcards-match-slash '*/'{client,lib,node_modules,resource-monitor})
test -f "$root/node_modules/transcribe-cpp/dist/index.js"
test -f "$root/client/index.html"
ldd "$root/t3" | grep -F "$root/lib/libatomic.so.1"
[[ $("$root/t3" --version) == "t3 $1" ]]
"$root/t3" service install --help >/dev/null
