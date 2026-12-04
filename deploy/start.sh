#!/bin/bash
# Started by the systemd user unit from the "current" release directory.
# Runs the server in the foreground with this project's own Node runtime.
set -euo pipefail

APP_ROOT=/data00/home/zhaochengxin/apps/arizona-christmas
NODE="$APP_ROOT/runtime/node/bin/node"

export PATH="$APP_ROOT/runtime/node/bin:/usr/bin:/bin"
# "current" is a symlink; the real directory name is the release id reported by /health.
RELEASE="$(basename "$(pwd -P)")"
export RELEASE

exec "$NODE" server.mjs
