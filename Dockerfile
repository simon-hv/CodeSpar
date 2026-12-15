# CodeSpar in one container: `docker compose up` (see compose.yaml and README "Install and run").
#
# Runs the same dev servers as `pnpm dev` (CodeSpar has no production build): Vite on :31411
# (the only published port) proxying /api and /ws to the Fastify server on 127.0.0.1:31412.
# Sessions are sibling containers started through the host's Docker socket.
#
# Official Debian-based node image only: jemalloc-based images crash on 16 KB-page arm64 kernels
# (Raspberry Pi 5). Multi-arch (amd64, arm64).
FROM node:24-bookworm-slim

ARG PNPM_VERSION=9.15.2
ENV DEBIAN_FRONTEND=noninteractive

# git: `git apply` in validation and the generator. docker CLI + buildx: the problem image
# build/validation (`docker build`, `docker run`), from Docker's official apt repository.
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates curl git \
  && install -m 0755 -d /etc/apt/keyrings \
  && curl -fsSL https://download.docker.com/linux/debian/gpg -o /etc/apt/keyrings/docker.asc \
  && echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/debian bookworm stable" \
    > /etc/apt/sources.list.d/docker.list \
  && apt-get update \
  && apt-get install -y --no-install-recommends docker-ce-cli docker-buildx-plugin \
  && apt-get purge -y curl && apt-get autoremove -y \
  && rm -rf /var/lib/apt/lists/* \
  && npm install -g "pnpm@${PNPM_VERSION}" \
  && npm cache clean --force

WORKDIR /app

# Dependencies first (cached layer while only sources change).
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY packages/shared/package.json packages/shared/
# pnpm installs every platform's optional binaries for glibc AND musl: drop the musl ones (this
# image is glibc; the Agent SDK prefers its glibc Claude Code binary there). That binary is the
# `claude` CLI of the subscription provider (Settings checks `claude --version` / `claude auth
# status`): linked under /usr/local/lib/codespar, and the `claude` on the PATH is a wrapper
# (docker/claude). Vite writes its dep cache and bundled config next to node_modules, and the
# servers run as the host user's uid, which owns nothing in /app: those two dirs are
# world-writable (sticky).
RUN pnpm install --frozen-lockfile \
  && rm -rf /root/.local/share/pnpm /root/.cache \
  && rm -rf node_modules/.pnpm/*-musl@* \
  && arch="$(node -p process.arch)" \
  && mkdir -p /usr/local/lib/codespar \
  && ln -s "$(echo /app/node_modules/.pnpm/@anthropic-ai+claude-agent-sdk-linux-${arch}@*/node_modules/@anthropic-ai/claude-agent-sdk-linux-${arch}/claude)" /usr/local/lib/codespar/claude \
  && /usr/local/lib/codespar/claude --version \
  && mkdir -p apps/web/node_modules/.vite apps/web/node_modules/.vite-temp \
  && chmod 1777 apps/web/node_modules/.vite apps/web/node_modules/.vite-temp

COPY . .
RUN install -m 0755 docker/as-data-owner docker/claude /usr/local/bin/ \
  && chmod 0755 docker/entrypoint.sh

# Inside the container the web server listens on all interfaces; compose publishes it on the
# host's loopback only (127.0.0.1:31411). The API server stays on the container's loopback.
# TMPDIR: scratch dirs the server bind-mounts into sibling containers must be on the data mount.
# CLAUDE_CONFIG_DIR: the Claude subscription login, persisted with the rest of data/.
# IS_SANDBOX: the server stays root when data/ is root-owned (Docker Desktop, rootless Docker),
# and Claude Code refuses bypassPermissions as root unless it runs in a declared sandbox. Its
# built-in tools are disabled anyway (llm/sdkIsolation.ts); only CodeSpar's own tools run.
ENV CODESPAR_IN_DOCKER=1 \
    IS_SANDBOX=1 \
    WEB_HOST=0.0.0.0 \
    WEB_PORT=31411 \
    SERVER_HOST=127.0.0.1 \
    SERVER_PORT=31412 \
    MOCK_CODING_DATA_DIR=/app/data \
    TMPDIR=/app/data/tmp \
    CLAUDE_CONFIG_DIR=/app/data/claude

EXPOSE 31411
ENTRYPOINT ["/app/docker/entrypoint.sh"]
