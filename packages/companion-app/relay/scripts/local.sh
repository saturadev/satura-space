#!/usr/bin/env bash
set -euo pipefail

RELAY="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
APP="$(cd "$RELAY/../../../apps/orchestrator" && pwd)"
PORT="${PORT:-8790}"
PUBLIC="${SATURA_RELAY_PUBLIC_WEB:-}"
PNPM=(corepack pnpm@10.34.9)

fail() {
  printf '\nsatura relay: %s\n' "$*" >&2
  exit 1
}

command -v node >/dev/null 2>&1 || fail "Node 24 or newer is needed: https://nodejs.org"
NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
[ "$NODE_MAJOR" -ge 24 ] || fail "Node 24 or newer is needed, this is Node $(node -v)"

echo "Installing the relay"
(cd "$RELAY" && CI=true "${PNPM[@]}" install --prod --frozen-lockfile --silent)
if [ ! -e "$APP/node_modules/vite/bin/vite.js" ]; then
  echo "Installing what the phone site build needs"
  (cd "$APP" && CI=true ELECTRON_SKIP_BINARY_DOWNLOAD=1 "${PNPM[@]}" install --frozen-lockfile --ignore-scripts --silent)
fi
echo "Building the phone site into relay/m/app"
BUILD_LOG="$(mktemp)"
(cd "$RELAY" && node scripts/build-app.mjs >"$BUILD_LOG" 2>&1) || { cat "$BUILD_LOG" >&2; fail "building the phone site failed"; }
node "$RELAY/scripts/vapid.mjs" "$RELAY/data/vapid.json"

PUBLIC="${PUBLIC%/}"
echo
echo "Satura relay on http://localhost:$PORT"
if [ -n "$PUBLIC" ]; then
  WS="${PUBLIC/#https:/wss:}"
  WS="${WS/#http:/ws:}/ws"
  echo "  On each computer, in Satura Space: Settings > Mobile > Relay, paste"
  echo "      $WS"
  echo "  On the phone, open $PUBLIC/m/ or scan the pairing code in Satura, which opens it."
  case "$PUBLIC" in
    https://*) echo "  $PUBLIC must forward to http://localhost:$PORT with WebSockets allowed." ;;
    *) echo "  $PUBLIC is not https, so phones can't use it; only a browser on this computer can." ;;
  esac
else
  echo "  Phones need this relay behind an https origin with a valid certificate that forwards to"
  echo "  http://localhost:$PORT with WebSockets allowed (Tailscale Serve, a domain with Caddy, a"
  echo "  Cloudflare Tunnel; see \"Run your own relay\" in packages/companion-app/README.md)."
  echo "  Then run again with SATURA_RELAY_PUBLIC_WEB=https://<that origin> and paste"
  echo "  wss://<that origin>/ws into Settings > Mobile > Relay in Satura Space on each computer."
  echo "  To try it from a browser on this computer only, paste ws://localhost:$PORT/ws there."
fi
echo "  Game stream: on the same Wi-Fi it goes straight between phone and computer. Away from it the"
echo "  phone needs a TURN server, set with SATURA_RELAY_ICE_SERVERS (see the README)."
echo "  Stop with Ctrl+C."
echo

cd "$RELAY"
PUBLIC="${PUBLIC:-http://localhost:$PORT}"
exec env NODE_ENV=production PORT="$PORT" SATURA_RELAY_APP="$RELAY/m/app" SATURA_RELAY_PUBLIC_WEB="$PUBLIC" SATURA_RELAY_VAPID_FILE="$RELAY/data/vapid.json" node src/server.mjs
