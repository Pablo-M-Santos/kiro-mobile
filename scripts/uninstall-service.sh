#!/usr/bin/env bash
# Removes the systemd user service created by install-service.sh.
set -eu
systemctl --user disable --now kiro-mobile-bridge.service 2>/dev/null || true
rm -f "$HOME/.config/systemd/user/kiro-mobile-bridge.service"
systemctl --user daemon-reload
echo "Serviço removido."
