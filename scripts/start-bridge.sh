#!/usr/bin/env bash
# Runs the Kiro Mobile Bridge in the foreground (meant for Kiro's integrated terminal,
# started by a "runOn: folderOpen" task). Exits cleanly if a bridge is already running,
# so opening a second project does not start a duplicate.
#
# Before starting, checks that Kiro's debugging port answers. If it does not, explains
# why and what to do, instead of leaving the phone on "Waiting for Kiro..." forever.
#
# Environment overrides: KMB_PORT (default 3000), KMB_ARGS (default --tailscale),
#                        KIRO_CDP_PORT (default 9000).
set -u

SCRIPT_DIR="$(cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")" && pwd)"
BRIDGE_DIR="$(dirname "$SCRIPT_DIR")"
# shellcheck source=lib-cdp.sh
. "$SCRIPT_DIR/lib-cdp.sh"
PORT="${KMB_PORT:-3000}"
ARGS="${KMB_ARGS---tailscale}"

if port_listening "$PORT"; then
  echo "Kiro Mobile Bridge já está rodando na porta $PORT (outra janela do Kiro). Nada a fazer."
  exit 0
fi

# The port can take a moment to answer right after Kiro starts
for _ in $(seq 1 10); do cdp_responds "$CDP_PORT" && break; sleep 0.5; done

if ! cdp_responds "$CDP_PORT"; then
  echo ""
  echo "⚠️  O Kiro não está com o acesso remoto ativo (porta $CDP_PORT não responde)."
  if port_listening "$CDP_PORT"; then
    if free_orphaned_cdp_port 2>&1; then
      echo "   Um processo que sobrou do Kiro anterior prendia a porta. Já foi encerrado."
    fi
    echo "   Feche TODAS as janelas do Kiro e abra de novo pelo menu de aplicativos."
  else
    echo "   O Kiro foi aberto sem --remote-debugging-port=$CDP_PORT."
    echo "   Feche todas as janelas do Kiro e abra pelo menu de aplicativos (ou: $SCRIPT_DIR/kiro-remote.sh)."
  fi
  echo ""
  exit 1
fi

if command -v node >/dev/null 2>&1; then
  NODE="$(command -v node)"
else
  NODE="$(ls -d "$HOME"/.nvm/versions/node/*/bin/node 2>/dev/null | sort -V | tail -1)"
fi
[ -n "${NODE:-}" ] || { echo "Node.js não encontrado."; exit 1; }

cd "$BRIDGE_DIR" || exit 1
export PORT
# shellcheck disable=SC2086
exec "$NODE" src/server.js $ARGS
