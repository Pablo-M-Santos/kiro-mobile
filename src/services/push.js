/**
 * Web Push service.
 * - VAPID keys are generated once and stored with the subscriptions in
 *   ~/.config/kiro-mobile-bridge/push.json (mode 0600). Override the folder with KMB_CONFIG_DIR.
 * - Only short notification text leaves the machine, encrypted end-to-end by the
 *   Web Push protocol, through the browser vendor's push service (FCM, Apple, Mozilla...).
 */
import * as webpush from 'web-push';
import { readFileSync } from 'fs';
import { join } from 'path';
import { CONFIG_DIR, writeJSONPrivate } from '../utils/config-dir.js';

const STORE_FILE = join(CONFIG_DIR, 'push.json');
const MAX_SUBSCRIPTIONS = 20;
// Apple rejects VAPID subjects it cannot parse; an https URL is accepted everywhere.
const VAPID_SUBJECT = process.env.KMB_VAPID_SUBJECT || 'https://github.com/4regab/kiro-mobile-bridge';

// The server only ever POSTs to these push services (prevents using the bridge to call arbitrary URLs).
const ALLOWED_PUSH_HOSTS = [
  /^fcm\.googleapis\.com$/,
  /^android\.googleapis\.com$/,
  /^updates\.push\.services\.mozilla\.com$/,
  /^web\.push\.apple\.com$/,
  /\.push\.apple\.com$/,
  /\.notify\.windows\.com$/
];

/** @type {{ vapid: { publicKey: string, privateKey: string }, subscriptions: object[] }} */
let store = null;

function save() {
  writeJSONPrivate(STORE_FILE, store);
}

export function initPush() {
  try {
    store = JSON.parse(readFileSync(STORE_FILE, 'utf8'));
  } catch {
    store = null;
  }
  if (!store?.vapid?.publicKey || !store?.vapid?.privateKey) {
    store = { vapid: webpush.generateVAPIDKeys(), subscriptions: [] };
    save();
    console.log(`[Push] VAPID keys created in ${STORE_FILE}`);
  }
  if (!Array.isArray(store.subscriptions)) store.subscriptions = [];
  webpush.setVapidDetails(VAPID_SUBJECT, store.vapid.publicKey, store.vapid.privateKey);
}

export function getPublicKey() {
  return store.vapid.publicKey;
}

export function subscriptionCount() {
  return store.subscriptions.length;
}

/**
 * Validate the PushSubscription JSON sent by the browser.
 * @returns {{ ok: true, sub: object } | { ok: false, error: string }}
 */
function validateSubscription(sub) {
  if (!sub || typeof sub !== 'object') return { ok: false, error: 'Invalid subscription' };
  const { endpoint, keys } = sub;
  if (typeof endpoint !== 'string' || endpoint.length > 1024) return { ok: false, error: 'Invalid endpoint' };
  let url;
  try { url = new URL(endpoint); } catch { return { ok: false, error: 'Invalid endpoint' }; }
  if (url.protocol !== 'https:' || !ALLOWED_PUSH_HOSTS.some(re => re.test(url.hostname))) {
    return { ok: false, error: `Push service not allowed: ${url.hostname}` };
  }
  const b64url = /^[A-Za-z0-9_-]+={0,2}$/;
  if (!keys || typeof keys.p256dh !== 'string' || typeof keys.auth !== 'string' ||
      !b64url.test(keys.p256dh) || !b64url.test(keys.auth) ||
      keys.p256dh.length > 200 || keys.auth.length > 100) {
    return { ok: false, error: 'Invalid subscription keys' };
  }
  return { ok: true, sub: { endpoint, keys: { p256dh: keys.p256dh, auth: keys.auth } } };
}

export function addSubscription(raw) {
  const v = validateSubscription(raw);
  if (!v.ok) return v;
  store.subscriptions = store.subscriptions.filter(s => s.endpoint !== v.sub.endpoint);
  store.subscriptions.push({ ...v.sub, createdAt: new Date().toISOString() });
  // Keep the most recent ones if a device re-subscribed many times
  if (store.subscriptions.length > MAX_SUBSCRIPTIONS) {
    store.subscriptions = store.subscriptions.slice(-MAX_SUBSCRIPTIONS);
  }
  save();
  return { ok: true, sub: v.sub };
}

export function removeSubscription(endpoint) {
  const before = store.subscriptions.length;
  store.subscriptions = store.subscriptions.filter(s => s.endpoint !== endpoint);
  if (store.subscriptions.length !== before) save();
  return before !== store.subscriptions.length;
}

/**
 * Send a notification to one subscription (or all, if none is given).
 * Subscriptions the push service reports as gone (404/410) are removed.
 * @param {{ title: string, body: string, tag?: string, url?: string }} payload
 * @param {object} [only] - a single subscription
 * @returns {Promise<{ sent: number, failed: number }>}
 */
export async function sendPush(payload, only) {
  const targets = only ? [only] : [...store.subscriptions];
  let sent = 0, failed = 0;
  const gone = [];
  await Promise.all(targets.map(async (sub) => {
    try {
      await webpush.sendNotification(
        { endpoint: sub.endpoint, keys: sub.keys },
        JSON.stringify(payload),
        { TTL: 3600, urgency: 'high', topic: (payload.tag || 'kiro').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 32) || 'kiro' }
      );
      sent++;
    } catch (err) {
      failed++;
      if (err.statusCode === 404 || err.statusCode === 410) gone.push(sub.endpoint);
      console.error(`[Push] Failed (${err.statusCode || err.code || 'error'}): ${(err.body || err.message || '').toString().slice(0, 120)}`);
    }
  }));
  if (gone.length) {
    store.subscriptions = store.subscriptions.filter(s => !gone.includes(s.endpoint));
    save();
    console.log(`[Push] Removed ${gone.length} expired subscription(s)`);
  }
  return { sent, failed };
}
