/**
 * Paired devices registry.
 *
 * Each device that entered the access code gets a random 32-byte token (sent as an
 * HttpOnly cookie). Only the SHA-256 hash of the token is kept, so reading the file
 * does not allow impersonating a device.
 *
 * persist=true  (HTTPS / --tailscale): stored in CONFIG_DIR/devices.json, survives restarts.
 *                The file is watched, so `--revoke` from another terminal applies immediately.
 * persist=false (LAN / HTTP): memory only, like the original single-session behavior.
 */
import crypto from 'crypto';
import { readFileSync, existsSync, copyFileSync, watchFile } from 'fs';
import { join } from 'path';
import { CONFIG_DIR, writeJSONPrivate } from '../utils/config-dir.js';

export const DEVICES_FILE = join(CONFIG_DIR, 'devices.json');
const MAX_DEVICES = 10;
const LAST_SEEN_WRITE_MS = 60 * 60 * 1000; // persist "last used" at most hourly per device

/** @typedef {{ id: string, name: string, tokenHash: string, createdAt: string, lastSeenAt: string }} Device */

/** @type {Device[]} */
let devices = [];
let persist = false;
/** @type {Map<string, Device>} tokenHash -> device */
let byHash = new Map();
/** @type {Array<() => void>} */
const changeListeners = [];

function hashToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function reindex() {
  byHash = new Map(devices.map(d => [d.tokenHash, d]));
}

function isValidDevice(d) {
  return d && typeof d.id === 'string' && typeof d.tokenHash === 'string' && /^[a-f0-9]{64}$/.test(d.tokenHash);
}

function load() {
  if (!existsSync(DEVICES_FILE)) { devices = []; reindex(); return; }
  try {
    const data = JSON.parse(readFileSync(DEVICES_FILE, 'utf8'));
    if (!Array.isArray(data.devices)) throw new Error('missing "devices" list');
    devices = data.devices.filter(isValidDevice);
  } catch (err) {
    // Keep the unreadable file for inspection instead of silently overwriting it
    const backup = `${DEVICES_FILE}.bak`;
    try { copyFileSync(DEVICES_FILE, backup); } catch { /* ignore */ }
    console.error(`[Devices] Could not read ${DEVICES_FILE} (${err.message}). Saved a copy to ${backup}; starting with no paired devices.`);
    devices = [];
  }
  reindex();
}

function save() {
  reindex();
  if (persist) writeJSONPrivate(DEVICES_FILE, { devices });
}

/**
 * Re-read the file, apply a change, write it back. Re-reading first means a change made
 * by another process (e.g. `--revoke` in another terminal) is never overwritten.
 * @template T
 * @param {() => T} fn
 * @returns {T}
 */
function mutate(fn) {
  if (persist) load();
  const result = fn();
  save();
  return result;
}

/**
 * @param {{ persist: boolean, watch?: boolean }} options
 */
export function initDevices({ persist: shouldPersist, watch = true }) {
  persist = shouldPersist;
  devices = [];
  if (persist) {
    load();
    if (watch) {
      // Polling watcher: works with atomic renames and editors, cheap for a tiny file
      watchFile(DEVICES_FILE, { interval: 1000 }, (curr, prev) => {
        if (curr.mtimeMs === prev.mtimeMs && curr.size === prev.size) return;
        const before = new Set(devices.map(d => d.tokenHash));
        load();
        const removed = [...before].some(h => !byHash.has(h));
        if (removed) changeListeners.forEach(fn => fn());
      });
    }
  }
  reindex();
}

export function isPersistent() {
  return persist;
}

/** Called when devices are removed (e.g. revoked from another terminal). */
export function onDevicesRemoved(fn) {
  changeListeners.push(fn);
}

/** Short human label from the User-Agent, e.g. "Android · Chrome". */
export function describeUserAgent(ua = '') {
  const os = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android'
    : /Mac OS X/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : 'Aparelho';
  const browser = /EdgA?\//.test(ua) ? 'Edge' : /SamsungBrowser/.test(ua) ? 'Samsung Internet'
    : /Firefox|FxiOS/.test(ua) ? 'Firefox' : /CriOS|Chrome\//.test(ua) ? 'Chrome'
    : /Safari\//.test(ua) ? 'Safari' : /iPhone|iPad/.test(ua) ? 'App' : 'Navegador';
  return `${os} · ${browser}`;
}

/**
 * Register a new device. Returns the raw token (only time it exists in clear).
 * @param {string} [userAgent]
 * @returns {{ token: string, device: Device }}
 */
export function createDevice(userAgent) {
  return mutate(() => addDevice(userAgent));
}

function addDevice(userAgent) {
  const token = crypto.randomBytes(32).toString('hex');
  const now = new Date().toISOString();
  let id;
  do { id = crypto.randomBytes(4).toString('hex'); } while (devices.some(d => d.id === id));
  const device = { id, name: describeUserAgent(userAgent).slice(0, 60), tokenHash: hashToken(token), createdAt: now, lastSeenAt: now };
  devices.push(device);
  if (devices.length > MAX_DEVICES) {
    devices.sort((a, b) => a.lastSeenAt.localeCompare(b.lastSeenAt));
    const dropped = devices.splice(0, devices.length - MAX_DEVICES);
    dropped.forEach(d => console.log(`[Devices] Limit of ${MAX_DEVICES} reached, removed least recently used: ${d.id} (${d.name})`));
  }
  return { token, device };
}

/**
 * Look up a device by its token. Updates "last used" (written to disk at most hourly).
 * @param {string} token
 * @returns {{ device: Device, touched: boolean } | null} touched=true when last-used was refreshed
 */
export function findByToken(token) {
  if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token)) return null;
  const device = byHash.get(hashToken(token));
  if (!device) return null;
  const now = Date.now();
  if (now - Date.parse(device.lastSeenAt) <= LAST_SEEN_WRITE_MS) return { device, touched: false };
  try {
    const fresh = mutate(() => {
      const d = devices.find(x => x.tokenHash === device.tokenHash);
      if (d) d.lastSeenAt = new Date(now).toISOString();
      return d;
    });
    // Revoked by another process in the meantime
    if (!fresh) return null;
    return { device: fresh, touched: true };
  } catch (err) {
    console.error(`[Devices] Could not save: ${err.message}`);
    return { device, touched: false };
  }
}

/** @returns {Device[]} */
export function listDevices() {
  return devices.map(d => ({ ...d }));
}

/** @returns {boolean} true if a device was removed */
export function revokeDevice(id) {
  return mutate(() => {
    const before = devices.length;
    devices = devices.filter(d => d.id !== id);
    return devices.length !== before;
  });
}

/** @returns {number} how many devices were removed */
export function revokeAllDevices() {
  return mutate(() => {
    const n = devices.length;
    devices = [];
    return n;
  });
}
