#!/bin/bash
# Builds and ships a new release to the dev box. Run on the Mac from the repository root:
#
#   deploy/release.sh
#
# Every release gets its own directory; a release that is live is never modified. The new one
# is verified, unpacked and smoke-tested on the server before "current" is switched to it.
# shared/ (configuration, database, photos) is never touched.
set -euo pipefail

TASK_HOST=devbox-zhaochengxin
TASK_APP=arizona-christmas
TASK_REMOTE_ROOT="/data00/home/zhaochengxin/apps/$TASK_APP"
TASK_STAMP=$(TZ=Asia/Shanghai date +%Y%m%d-%H%M%S)

cd "$(dirname "$0")/.."

if [ -n "$(git status --porcelain)" ]; then
  echo "Uncommitted changes: commit first so the release can be traced to a commit." >&2
  exit 1
fi

echo "== check, test, build =="
npm run check
npm test
npm run build
node -e "const m=require('./dist/release.json'); if (m.dirty || !m.commit) { console.error('release manifest is not clean'); process.exit(1); }"

echo "== package =="
TASK_PACKAGE=$(mktemp -d /tmp/arizona-christmas-deploy.XXXXXX)
# Plain archive: no macOS extended attributes or resource forks.
COPYFILE_DISABLE=1 tar --no-xattrs --no-mac-metadata -czf "$TASK_PACKAGE/release.tar.gz" -C dist .
(cd "$TASK_PACKAGE" && shasum -a 256 release.tar.gz > release.sha256)
cat "$TASK_PACKAGE/release.sha256"

echo "== upload $TASK_STAMP =="
ssh "$TASK_HOST" "bash -s -- '$TASK_APP' '$TASK_STAMP'" <<'REMOTE'
set -euo pipefail
umask 077
TASK_APP="$1"
TASK_STAMP="$2"
[[ "$TASK_APP" =~ ^[a-z][a-z0-9-]*$ ]]
[[ "$TASK_STAMP" =~ ^[0-9]{8}-[0-9]{6}$ ]]
TASK_ROOT="/data00/home/zhaochengxin/apps/$TASK_APP"
test -x "$TASK_ROOT/runtime/node/bin/node"
test -f "$TASK_ROOT/shared/app.env"
# No -p: an existing release directory must fail rather than be reused.
mkdir "$TASK_ROOT/releases/$TASK_STAMP"
REMOTE
scp -q "$TASK_PACKAGE/release.tar.gz" "$TASK_PACKAGE/release.sha256" "$TASK_HOST:$TASK_REMOTE_ROOT/releases/$TASK_STAMP/"

echo "== verify, unpack, smoke test, switch =="
ssh "$TASK_HOST" "bash -s -- '$TASK_APP' '$TASK_STAMP'" <<'REMOTE'
set -euo pipefail
umask 077
TASK_APP="$1"
TASK_STAMP="$2"
TASK_ROOT="/data00/home/zhaochengxin/apps/$TASK_APP"
TASK_RELEASE="$TASK_ROOT/releases/$TASK_STAMP"
TASK_NODE="$TASK_ROOT/runtime/node/bin/node"
cd "$TASK_RELEASE"

sha256sum -c release.sha256
# Only relative paths that stay inside the release directory, and no links.
if tar -tzf release.tar.gz | grep -Eq '^/|(^|/)\.\.(/|$)'; then
  echo 'package contains an absolute or escaping path' >&2
  exit 1
fi
if tar -tvzf release.tar.gz | grep -Eq '^[lh]'; then
  echo 'package contains links' >&2
  exit 1
fi
tar -xzf release.tar.gz
test -f server.mjs && test -f start.sh && test -f web/index.html && test -f release.json

# Smoke test: a throwaway instance of exactly this release, on a spare loopback port with its own
# temporary data. The live service and its data are not involved.
TASK_SMOKE=$(mktemp -d /tmp/arizona-christmas-smoke.XXXXXX)
TASK_SMOKE_PORT=$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1])')
NODE_ENV=development DEV_LOGIN=1 HOST=127.0.0.1 PORT="$TASK_SMOKE_PORT" DATA_DIR="$TASK_SMOKE" \
  PUBLIC_BASE_URL="http://127.0.0.1:$TASK_SMOKE_PORT" ADMIN_IDS='dev:主持人' \
  "$TASK_NODE" server.mjs > "$TASK_SMOKE/server.log" 2>&1 &
TASK_SMOKE_PID=$!
cleanup() {
  kill "$TASK_SMOKE_PID" 2>/dev/null || true
  wait "$TASK_SMOKE_PID" 2>/dev/null || true
  case "$TASK_SMOKE" in /tmp/arizona-christmas-smoke.*) rm -rf "$TASK_SMOKE" ;; esac
}
trap cleanup EXIT
for TASK_ATTEMPT in $(seq 1 20); do
  curl --fail --silent --max-time 2 "http://127.0.0.1:$TASK_SMOKE_PORT/health" >/dev/null && break
  sleep 0.5
done
"$TASK_NODE" tools/smoke.mjs "http://127.0.0.1:$TASK_SMOKE_PORT"
cleanup
trap - EXIT

# Switch. Remember what was live so this release can be rolled back.
TASK_PREVIOUS=''
if [ -L "$TASK_ROOT/current" ]; then
  TASK_PREVIOUS=$(readlink -f "$TASK_ROOT/current")
  test -d "$TASK_PREVIOUS"
  case "$TASK_PREVIOUS" in
    "$TASK_ROOT"/releases/*) ;;
    *) echo 'current points outside this project; stopping' >&2; exit 1 ;;
  esac
elif [ -e "$TASK_ROOT/current" ]; then
  echo 'current exists but is not a symlink; stopping' >&2
  exit 1
fi
(set -o noclobber; printf '%s\n' "$TASK_PREVIOUS" > "$TASK_RELEASE/previous-release.txt")
ln -s "$TASK_RELEASE" "$TASK_ROOT/current-next-$TASK_STAMP"
mv -Tf "$TASK_ROOT/current-next-$TASK_STAMP" "$TASK_ROOT/current"
systemctl --user daemon-reload
systemctl --user enable arizona-christmas.service >/dev/null 2>&1
systemctl --user restart arizona-christmas.service

# The service must come up reporting this very release.
TASK_PORT=$(sed -n 's/^PORT=//p' "$TASK_ROOT/shared/app.env")
TASK_ORIGIN="http://127.0.0.1:$TASK_PORT"
TASK_RESOLVE=()
if grep -q '^TLS_CERT_FILE=' "$TASK_ROOT/shared/app.env"; then
  # Ask for the public name but connect over loopback, so the certificate is still fully verified.
  TASK_ORIGIN=$(sed -n 's/^PUBLIC_BASE_URL=//p' "$TASK_ROOT/shared/app.env")
  TASK_NAME=${TASK_ORIGIN#https://}
  TASK_RESOLVE=(--resolve "${TASK_NAME%%:*}:$TASK_PORT:127.0.0.1")
fi
TASK_READY=0
for TASK_ATTEMPT in $(seq 1 20); do
  TASK_HEALTH=$(curl --fail --silent --max-time 3 "${TASK_RESOLVE[@]}" "$TASK_ORIGIN/health" || true)
  if printf '%s' "$TASK_HEALTH" | grep -q "\"release\":\"$TASK_STAMP\"" && printf '%s' "$TASK_HEALTH" | grep -q '"ok":true'; then
    TASK_READY=1
    break
  fi
  sleep 1
done
if [ "$TASK_READY" != 1 ]; then
  echo "release $TASK_STAMP did not become healthy; previous release: ${TASK_PREVIOUS:-none}" >&2
  systemctl --user status arizona-christmas.service --no-pager | head -12 >&2 || true
  exit 1
fi
systemctl --user is-active arizona-christmas.service
printf '%s\n' "$TASK_HEALTH"
REMOTE

rm -rf "$TASK_PACKAGE"
echo "released $TASK_STAMP"
