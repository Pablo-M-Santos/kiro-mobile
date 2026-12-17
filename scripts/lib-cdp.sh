# Shared helpers for kiro-remote.sh and start-bridge.sh (sourced, not executed).
#
# Known problem: Kiro (Chromium) starts a "dconf watch /system/proxy/" child that inherits
# the --remote-debugging-port listening socket. When Kiro exits, that child survives,
# keeps the port bound and never answers. The next Kiro then cannot open the port and the
# bridge waits forever. These helpers detect and remove such orphans.

KIRO_BIN="${KIRO_BIN:-/usr/share/kiro/kiro}"
CDP_PORT="${KIRO_CDP_PORT:-9000}"

port_listening() {
  ss -ltn "sport = :$1" 2>/dev/null | grep -q LISTEN
}

# True only if the DevTools HTTP endpoint answers (a bound socket alone is not enough).
cdp_responds() {
  curl -s --max-time 2 "http://127.0.0.1:$1/json/version" 2>/dev/null | grep -q '"Browser"'
}

# PIDs (owned by this user) holding the listening socket on a TCP port.
port_holders() {
  local hex inode p
  hex="$(printf '%04X' "$1")"
  inode="$(awk -v h="$hex" 'NR>1 && $4=="0A" {split($2,a,":"); if (a[2]==h) print $10}' /proc/net/tcp /proc/net/tcp6 2>/dev/null | head -1)"
  [ -n "$inode" ] || return 0
  for p in /proc/[0-9]*; do
    [ -O "$p" ] || continue
    ls -l "$p/fd" 2>/dev/null | grep -q "socket:\[$inode\]" && basename "$p"
  done
}

cmdline_of() {
  tr '\0' ' ' < "/proc/$1/cmdline" 2>/dev/null
}

# A Kiro process is still the parent: the child belongs to a live Kiro, not an orphan.
parent_is_kiro() {
  local ppid
  ppid="$(ps -o ppid= -p "$1" 2>/dev/null | tr -d ' ')"
  [ -n "$ppid" ] && case "$(cmdline_of "$ppid")" in "$KIRO_BIN"*) return 0 ;; esac
  return 1
}

# Kill orphaned dconf watchers holding the CDP port. Never touches other programs
# (port 9000 is also php-fpm's default) nor the dconf child of a running Kiro.
# Prints what it did. Returns 0 if the port is free afterwards (or is held by Kiro itself).
free_orphaned_cdp_port() {
  local pid cmd other=""
  port_listening "$CDP_PORT" || return 0
  for pid in $(port_holders "$CDP_PORT"); do
    cmd="$(cmdline_of "$pid")"
    case "$cmd" in
      "$KIRO_BIN"*) return 0 ;;  # Kiro itself owns it: fine
      dconf\ watch*)
        if parent_is_kiro "$pid"; then continue; fi
        kill "$pid" 2>/dev/null && echo "[kiro-remote] Porta $CDP_PORT liberada: processo órfão do Kiro encerrado (PID $pid, dconf watch)." >&2
        ;;
      *) other="$pid: ${cmd:0:60}" ;;
    esac
  done
  for _ in 1 2 3 4 5 6 7 8 9 10; do port_listening "$CDP_PORT" || return 0; sleep 0.2; done
  [ -n "$other" ] && echo "[kiro-remote] A porta $CDP_PORT está em uso por outro programa ($other)." >&2
  return 1
}

kiro_running() {
  pgrep -f "^$KIRO_BIN( |\$)" >/dev/null 2>&1
}

notify_user() {
  command -v notify-send >/dev/null 2>&1 && notify-send -a "Kiro Remote" "Kiro Remote" "$1" 2>/dev/null
  echo "[kiro-remote] $1" >&2
}
