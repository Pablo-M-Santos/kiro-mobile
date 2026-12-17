/**
 * Detects when a Kiro agent finishes working and triggers a notification.
 *
 * A cascade is "busy" while Kiro shows the Working bar. The notification fires after the
 * cascade has been idle for IDLE_CONFIRM_MS, so short gaps between tool calls don't count.
 */
const IDLE_CONFIRM_MS = Number(process.env.KMB_IDLE_CONFIRM_MS) || 3000;

/** @type {Map<string, { busy: boolean, busySince: number, idleSince: number|null }>} */
const states = new Map();

/**
 * Feed the latest observed state. Returns the busy duration (ms) when a task just
 * finished, or null.
 * @param {string} cascadeId
 * @param {boolean} busy
 * @param {number} [now]
 * @returns {number|null}
 */
export function observe(cascadeId, busy, now = Date.now()) {
  let s = states.get(cascadeId);
  if (!s) {
    // First observation: just record it (a task already running will still notify when it ends)
    s = { busy, busySince: busy ? now : 0, idleSince: null };
    states.set(cascadeId, s);
    return null;
  }
  if (busy) {
    if (!s.busy) s.busySince = now;
    s.busy = true;
    s.idleSince = null;
    return null;
  }
  if (!s.busy) return null;
  if (s.idleSince === null) { s.idleSince = now; return null; }
  if (now - s.idleSince < IDLE_CONFIRM_MS) return null;
  s.busy = false;
  const duration = s.idleSince - s.busySince;
  s.idleSince = null;
  return duration;
}

export function forget(cascadeId) {
  states.delete(cascadeId);
}
