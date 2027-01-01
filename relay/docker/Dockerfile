# MeshVault Self-Hosted Relay — Minimal Node 22 Alpine Image
# Build context must be the "relay/" directory:
#   docker build -f relay/docker/Dockerfile -t meshvault-relay relay/

FROM node:22-alpine

WORKDIR /app

# Install the single runtime dependency (ws)
COPY node/package.json ./package.json
RUN npm install --omit=dev && npm cache clean --force

# Copy the shared relay core and Node.js SQLite runner
COPY worker.js ./worker.js
COPY node/server.mjs ./server.mjs

# Create persistent SQLite data directory owned by non-root user
RUN mkdir -p /data && chown -R node:node /app /data

USER node

ENV NODE_ENV=production \
    PORT=8787 \
    HOST=0.0.0.0 \
    DATA_DIR=/data \
    WORKER_PATH=/app/worker.js \
    TRUST_PROXY=true \
    MAILBOX_SHARDS=4

EXPOSE 8787

VOLUME ["/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1:8787/v1/info >/dev/null 2>&1 || exit 1

CMD ["node", "server.mjs"]
