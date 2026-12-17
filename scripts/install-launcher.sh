#!/usr/bin/env bash
# Installs a per-user override of the Kiro menu entry so that opening Kiro
# from the app menu / dock goes through kiro-remote.sh.
# Nothing under /usr is modified. Undo with scripts/uninstall-launcher.sh.
set -eu

SCRIPT_DIR="$(cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")" && pwd)"
LAUNCHER="$SCRIPT_DIR/kiro-remote.sh"
SRC=/usr/share/applications/kiro.desktop
DEST_DIR="$HOME/.local/share/applications"
DEST="$DEST_DIR/kiro.desktop"

[ -f "$SRC" ] || { echo "Não encontrei $SRC"; exit 1; }
chmod +x "$LAUNCHER"
mkdir -p "$DEST_DIR"

if [ -f "$DEST" ] && ! grep -q "kiro-remote.sh" "$DEST"; then
  cp "$DEST" "$DEST.bak"
  echo "Backup do arquivo existente: $DEST.bak"
fi

# Replace the Exec lines that start Kiro (keeps %F, --new-window, etc.)
sed -E "s#^Exec=/usr/share/kiro/kiro#Exec=$LAUNCHER#" "$SRC" > "$DEST"

command -v update-desktop-database >/dev/null 2>&1 && update-desktop-database "$DEST_DIR" 2>/dev/null || true
echo "Instalado: $DEST"
grep -E "^Exec=" "$DEST"
