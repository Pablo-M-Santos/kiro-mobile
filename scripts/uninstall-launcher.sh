#!/usr/bin/env bash
# Removes the per-user Kiro menu entry created by install-launcher.sh.
set -eu

DEST="$HOME/.local/share/applications/kiro.desktop"

if [ -f "$DEST" ] && grep -q "kiro-remote.sh" "$DEST"; then
  rm "$DEST"
  if [ -f "$DEST.bak" ]; then mv "$DEST.bak" "$DEST"; echo "Backup restaurado."; fi
  command -v update-desktop-database >/dev/null 2>&1 && update-desktop-database "$(dirname "$DEST")" 2>/dev/null || true
  echo "Lançador removido. O menu volta a usar /usr/share/applications/kiro.desktop."
else
  echo "Nada para remover."
fi
