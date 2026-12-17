#!/usr/bin/env bash
# Installs the bridge as a systemd *user* service: starts at login, restarts on crash,
# keeps running when Kiro is closed (it reconnects to Kiro by itself when Kiro reopens).
# Undo with scripts/uninstall-service.sh. Environment: KMB_PORT (3000), KMB_ARGS (--tailscale).
set -eu
SCRIPT_DIR="$(cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")" && pwd)"
BRIDGE_DIR="$(dirname "$SCRIPT_DIR")"
PORT="${KMB_PORT:-3000}"
ARGS="${KMB_ARGS---tailscale}"
if command -v node >/dev/null 2>&1; then NODE="$(command -v node)"
else NODE="$(ls -d "$HOME"/.nvm/versions/node/*/bin/node 2>/dev/null | sort -V | tail -1)"; fi
[ -n "${NODE:-}" ] || { echo "Node.js não encontrado."; exit 1; }
DEST_DIR="$HOME/.config/systemd/user"
mkdir -p "$DEST_DIR"
cat > "$DEST_DIR/kiro-mobile-bridge.service" <<UNIT
[Unit]
Description=Kiro Mobile Bridge
After=network-online.target

[Service]
Type=simple
WorkingDirectory=$BRIDGE_DIR
Environment=PORT=$PORT
ExecStart=$NODE src/server.js $ARGS
Restart=always
RestartSec=5

[Install]
WantedBy=default.target
UNIT
systemctl --user daemon-reload
systemctl --user enable kiro-mobile-bridge.service
echo "Serviço instalado e habilitado (node: $NODE)."
echo "Para iniciar agora: pare a bridge atual e rode: systemctl --user start kiro-mobile-bridge"
echo "Logs: journalctl --user -u kiro-mobile-bridge -f"
