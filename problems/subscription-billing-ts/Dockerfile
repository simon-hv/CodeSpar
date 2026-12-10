# Build context: workspace/ (never the problem folder, so hidden/ can't leak into the image).
FROM node:24-bookworm-slim

# Dependencies live in /node_modules, outside /workspace: the session bind-mounts the
# candidate's workspace over /workspace, and Node resolves packages up the directory tree.
WORKDIR /
COPY package.json package-lock.json /
RUN npm ci --no-audit --no-fund && npm cache clean --force
ENV PATH=/node_modules/.bin:$PATH \
    NPM_CONFIG_UPDATE_NOTIFIER=false

WORKDIR /workspace
