#!/usr/bin/env bash
# CodeSpar container entrypoint (`docker compose up`, SPEC §4 "Running in Docker").
#
# 1. Switch to the owner of the mounted data dir (`as-data-owner`), so files in data/ stay
#    owned by the host user.
# 2. Start the API server (container loopback) and the web server (0.0.0.0 inside the
#    container; compose publishes it on the host's loopback), forward SIGTERM/SIGINT so the
#    server ends every live session and removes its containers before exiting.
set -euo pipefail

if [ -z "${CODESPAR_ENTRYPOINT_USER:-}" ]; then
  mkdir -p "$MOCK_CODING_DATA_DIR"
  export CODESPAR_ENTRYPOINT_USER=1
  exec as-data-owner "$0" "$@"
fi

log() { echo "codespar: $*" >&2; }

SOCKET="${DOCKER_HOST:-unix:///var/run/docker.sock}"
SOCKET="${SOCKET#unix://}"
if [ ! -S "$SOCKET" ]; then
  log "no Docker socket at $SOCKET: mount the host's socket (see compose.yaml); sessions will fail"
fi

# TMPDIR (image env) is on the data mount: the server bind-mounts scratch dirs from it into
# validation/lockfile containers, which needs host paths. Emptied at each start.
rm -rf "$TMPDIR"
mkdir -p "$TMPDIR" "$CLAUDE_CONFIG_DIR"
chmod 700 "$CLAUDE_CONFIG_DIR" 2>/dev/null || true
[ -w "${HOME:-/nonexistent}" ] || export HOME=/tmp

log "running as uid $(id -u), data in $MOCK_CODING_DATA_DIR"

cd /app/apps/server
node --import tsx src/index.ts &
server=$!
cd /app/apps/web
node node_modules/vite/bin/vite.js &
web=$!

stop() { kill -TERM "$server" "$web" 2>/dev/null || true; }
trap stop TERM INT

set +e
wait -n "$server" "$web"
status=$?
# One process ended (or a signal arrived): stop the other, then wait for the server to finish
# ending its sessions.
stop
wait "$server"
wait "$web"
exit "$status"
