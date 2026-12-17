#!/usr/bin/env bash
# Launches Kiro IDE with the CDP debugging port open (required by the bridge).
# The bridge itself is started by a "runOn: folderOpen" task in each project
# (see scripts/start-bridge.sh and the README), inside Kiro's integrated terminal.
#
# Before launching and after Kiro exits, it removes the orphaned "dconf watch" process
# that Kiro leaves holding the debugging port (see lib-cdp.sh).
#
# Environment overrides:
#   KIRO_BIN        Kiro executable   (default: /usr/share/kiro/kiro)
#   KIRO_CDP_PORT   debugging port    (default: 9000)
set -u

SCRIPT_DIR="$(cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")" && pwd)"
# shellcheck source=lib-cdp.sh
. "$SCRIPT_DIR/lib-cdp.sh"

# A Kiro that was just closed may still be shutting down: give it a few seconds.
if kiro_running && ! cdp_responds "$CDP_PORT"; then
  for _ in $(seq 1 25); do kiro_running || break; sleep 0.2; done
fi

# Safe even with Kiro open: the dconf child of a live Kiro is never touched
if ! free_orphaned_cdp_port; then
  notify_user "A porta $CDP_PORT está ocupada por outro programa. O controle pelo celular não vai funcionar."
elif kiro_running && ! cdp_responds "$CDP_PORT"; then
  # Kiro really is open, without the port. With the port working, this just opens a window in it.
  notify_user "Kiro já está aberto sem acesso remoto. Feche todas as janelas e abra de novo para ativar o controle pelo celular."
fi

"$KIRO_BIN" --remote-debugging-port="$CDP_PORT" "$@"
rc=$?

# Kiro closed (or handed this launch to a running instance): clean up any orphan now,
# so the next start finds the port free. The dconf child of a running Kiro is kept.
sleep 1
free_orphaned_cdp_port >/dev/null 2>&1
exit $rc
