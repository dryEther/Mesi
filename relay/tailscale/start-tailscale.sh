#!/usr/bin/env bash
set -euo pipefail

MODE="${1:-private}"
PORT="${PORT:-8787}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
NODE_DIR="$(cd "$SCRIPT_DIR/../node" && pwd)"

if [[ "$MODE" != "private" && "$MODE" != "public" ]]; then
  echo "Usage: ./start-tailscale.sh [private|public]"
  echo "  private -> Tailnet-only HTTPS (uses 'tailscale serve')"
  echo "  public  -> Free public internet HTTPS (uses 'tailscale funnel')"
  exit 1
fi

if ! command -v node >/dev/null 2>&1; then
  echo "Node.js 22+ is required. Download it from https://nodejs.org"
  exit 1
fi

if ! command -v tailscale >/dev/null 2>&1; then
  echo "Tailscale CLI is required. Install it from https://tailscale.com/download"
  exit 1
fi

if [[ ! -d "$NODE_DIR/node_modules" ]]; then
  echo "Installing relay dependency (ws)..."
  (cd "$NODE_DIR" && npm install)
fi

if [[ "$MODE" == "public" ]]; then
  echo "Configuring free public HTTPS via Tailscale Funnel on port $PORT..."
  tailscale funnel --bg "$PORT"
else
  echo "Configuring private Tailnet-only HTTPS via Tailscale Serve on port $PORT..."
  tailscale serve --bg "$PORT"
fi

echo ""
echo "Active Tailscale HTTPS status:"
tailscale serve status || true
echo ""
echo "Starting MeshVault Relay on 127.0.0.1:$PORT..."
echo "(Press Ctrl+C to stop the relay.)"
echo ""

cd "$NODE_DIR"
HOST=127.0.0.1 PORT="$PORT" TRUST_PROXY=true exec node server.mjs
