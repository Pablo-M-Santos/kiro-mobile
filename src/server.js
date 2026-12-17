#!/usr/bin/env node
/**
 * Kiro Mobile Bridge Server
 * A mobile web interface for monitoring Kiro IDE agent sessions from your phone over LAN.
 * Captures snapshots of the chat interface via CDP and lets you send messages remotely.
 */

import express from 'express';
import compression from 'compression';
import { createServer } from 'http';
import { WebSocketServer, WebSocket } from 'ws';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';

// Services
import { fetchCDPTargets, connectToCDP } from './services/cdp.js';
import { captureMetadata, captureCSS, captureSnapshot, captureEditor, captureAgentState } from './services/snapshot.js';
import { initPush, getPublicKey, addSubscription, removeSubscription, sendPush, subscriptionCount } from './services/push.js';
import { observe as observeAgent, forget as forgetAgent } from './services/notifier.js';

// Utils
import { generateId, computeHash } from './utils/hash.js';
import { getLocalIP } from './utils/network.js';
import { startTailscaleServe } from './utils/tailscale.js';
import qrcode from 'qrcode-terminal';
import {
  CDP_PORTS,
  DISCOVERY_INTERVAL_ACTIVE,
  DISCOVERY_INTERVAL_STABLE,
  SNAPSHOT_INTERVAL_ACTIVE,
  SNAPSHOT_INTERVAL_IDLE,
  SNAPSHOT_IDLE_THRESHOLD
} from './utils/constants.js';

// Auth
import {
  generateOTP,
  getOTP,
  setAuthEnabled,
  isAuthEnabled,
  authMiddleware,
  validateWSAuth,
  validateSession,
  getLoginPageHTML,
  verifyOTP,
  getRateLimitStatus,
  configureSessionCookie,
  setSessionCookie,
  parseSessionCookie
} from './middleware/auth.js';
import {
  initDevices,
  isPersistent as devicesPersistent,
  listDevices,
  revokeDevice,
  revokeAllDevices,
  onDevicesRemoved,
  DEVICES_FILE
} from './services/devices.js';

// Routes
import { createApiRouter } from './routes/api.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

// =============================================================================
// Configuration
// =============================================================================

const PORT = process.env.PORT || 3000;
const NO_AUTH = process.argv.includes('--no-auth');
const NO_QR = process.argv.includes('--no-qr');
const USE_TAILSCALE = process.argv.includes('--tailscale');
const NO_PUSH = process.argv.includes('--no-push');

if (USE_TAILSCALE && NO_AUTH) {
  console.error('--tailscale cannot be combined with --no-auth.');
  process.exit(1);
}
// =============================================================================
// Device management commands (edit the registry and exit, no server started)
// =============================================================================

function argValue(flag) {
  const i = process.argv.indexOf(flag);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

if (process.argv.some(a => a === '--devices' || a === '--revoke' || a === '--revoke-all')) {
  initDevices({ persist: true, watch: false });
  if (process.argv.includes('--revoke-all')) {
    console.log(`${revokeAllDevices()} aparelho(s) removido(s). Eles vão precisar do código de acesso de novo.`);
  } else if (process.argv.includes('--revoke')) {
    const id = argValue('--revoke');
    if (!id) { console.error('Uso: node src/server.js --revoke <id>   (veja os ids com --devices)'); process.exit(1); }
    if (!revokeDevice(id)) { console.error(`Aparelho "${id}" não encontrado. Veja os ids com --devices.`); process.exit(1); }
    console.log(`Aparelho ${id} removido. Se o bridge estiver rodando, o acesso é cortado em até 1 segundo.`);
  } else {
    const list = listDevices();
    if (!list.length) console.log('Nenhum aparelho pareado.');
    for (const d of list) {
      const fmt = (iso) => new Date(iso).toLocaleString('pt-BR');
      console.log(`${d.id}  ${d.name.padEnd(22)}  pareado: ${fmt(d.createdAt)}  último uso: ${fmt(d.lastSeenAt)}`);
    }
    console.log(`\nArquivo: ${DEVICES_FILE}`);
  }
  process.exit(0);
}

// With Tailscale the app is only reachable through the HTTPS proxy on localhost
const HOST = USE_TAILSCALE ? '127.0.0.1' : '0.0.0.0';
let tailscaleServe = null;

// Web Push (notifications when an agent finishes)
let pushEnabled = false;
if (!NO_PUSH) {
  try {
    initPush();
    pushEnabled = true;
  } catch (err) {
    console.error(`[Push] Disabled: ${err.message}`);
  }
}

// Configure authentication
// Paired devices persist only over HTTPS (Tailscale): a long-lived cookie must not travel over plain HTTP.
initDevices({ persist: USE_TAILSCALE && !NO_AUTH });
configureSessionCookie({
  secure: USE_TAILSCALE,
  // Persistent: no expiry by design; 400 days is the maximum browsers accept, renewed while in use.
  // LAN: the token dies on restart anyway; 30 days just keeps it across closing the browser.
  maxAge: (devicesPersistent() ? 400 : 30) * 24 * 60 * 60 * 1000
});
setAuthEnabled(!NO_AUTH);
if (!NO_AUTH) {
  generateOTP();
}

// =============================================================================
// State Management
// =============================================================================

const cascades = new Map(); // cascadeId -> { id, cdp, metadata, snapshot, css, snapshotHash, editor, editorHash }
const mainWindowCDP = { connection: null, id: null };

const pollingState = {
  lastCascadeCount: 0,
  lastMainWindowConnected: false,
  discoveryInterval: null,
  discoveryIntervalMs: DISCOVERY_INTERVAL_ACTIVE,
  stableCount: 0,
  snapshotInterval: null,
  snapshotIntervalMs: SNAPSHOT_INTERVAL_ACTIVE,
  lastSnapshotChange: Date.now(),
  idleThreshold: SNAPSHOT_IDLE_THRESHOLD
};

// =============================================================================
// Discovery Service
// =============================================================================

async function discoverTargets() {
  const foundCascadeIds = new Set();
  let foundMainWindow = false;
  let stateChanged = false;

  const portResults = await Promise.allSettled(
    CDP_PORTS.map(port => fetchCDPTargets(port).then(targets => ({ port, targets })))
  );

  for (const result of portResults) {
    if (result.status !== 'fulfilled') continue;
    const { port, targets } = result.value;

    try {
      // Find main VS Code window
      const mainWindowTarget = targets.find(target => {
        const url = (target.url || '').toLowerCase();
        return target.type === 'page' &&
          (url.startsWith('vscode-file://') || url.includes('workbench')) &&
          target.webSocketDebuggerUrl;
      });

      if (mainWindowTarget && !mainWindowCDP.connection) {
        console.log(`[Discovery] Found main VS Code window: ${mainWindowTarget.title}`);
        try {
          const cdp = await connectToCDP(mainWindowTarget.webSocketDebuggerUrl);
          mainWindowCDP.connection = cdp;
          mainWindowCDP.id = generateId(mainWindowTarget.webSocketDebuggerUrl);
          foundMainWindow = true;
          stateChanged = true;

          cdp.ws.on('close', () => {
            console.log(`[Discovery] Main window disconnected`);
            mainWindowCDP.connection = null;
            mainWindowCDP.id = null;
            adjustDiscoveryInterval(true);
          });
        } catch (err) {
          console.error(`[Discovery] Failed to connect to main window: ${err.message}`);
        }
      } else if (mainWindowTarget) {
        foundMainWindow = true;
      }

      // Find Kiro Agent webviews
      const kiroAgentTargets = targets.filter(target => {
        const url = (target.url || '').toLowerCase();
        return (url.includes('kiroagent') || url.includes('vscode-webview')) &&
          target.webSocketDebuggerUrl && target.type !== 'page';
      });

      for (const target of kiroAgentTargets) {
        const wsUrl = target.webSocketDebuggerUrl;
        const cascadeId = generateId(wsUrl);
        foundCascadeIds.add(cascadeId);

        if (!cascades.has(cascadeId)) {
          stateChanged = true;

          try {
            const cdp = await connectToCDP(wsUrl);

            cascades.set(cascadeId, {
              id: cascadeId,
              cdp,
              metadata: { windowTitle: target.title || 'Unknown', chatTitle: '', isActive: true },
              snapshot: null,
              css: null,
              snapshotHash: null,
              editor: null,
              editorHash: null
            });

            cdp.ws.on('close', () => {
              console.log(`[Discovery] Cascade disconnected: ${cascadeId}`);
              cascades.delete(cascadeId);
              forgetAgent(cascadeId);
              broadcastCascadeList();
              adjustDiscoveryInterval(true);
            });

            broadcastCascadeList();
          } catch (err) {
            console.error(`[Discovery] Failed to connect to ${cascadeId}: ${err.message}`);
          }
        } else {
          cascades.get(cascadeId).metadata.windowTitle = target.title || cascades.get(cascadeId).metadata.windowTitle;
        }
      }
    } catch (err) {
      // Log port scanning errors for debugging
      console.debug(`[Discovery] Error scanning port ${port}: ${err.message}`);
    }
  }

  // Clean up disconnected targets
  for (const [cascadeId, cascade] of cascades) {
    if (!foundCascadeIds.has(cascadeId)) {
      console.log(`[Discovery] Target no longer available: ${cascadeId}`);
      stateChanged = true;
      try {
        cascade.cdp.close();
      } catch (e) {
        console.debug(`[Discovery] Error closing cascade ${cascadeId}: ${e.message}`);
      }
      cascades.delete(cascadeId);
      forgetAgent(cascadeId);
      broadcastCascadeList();
    }
  }

  const mainWindowChanged = foundMainWindow !== pollingState.lastMainWindowConnected;
  const cascadeCountChanged = cascades.size !== pollingState.lastCascadeCount;

  if (stateChanged || mainWindowChanged || cascadeCountChanged) {
    console.log(`[Discovery] Active cascades: ${cascades.size}${foundMainWindow ? ' (main window connected)' : ''}`);
    pollingState.lastCascadeCount = cascades.size;
    pollingState.lastMainWindowConnected = foundMainWindow;
    adjustDiscoveryInterval(true);
  } else {
    adjustDiscoveryInterval(false);
  }
}

// =============================================================================
// Snapshot Polling
// =============================================================================

async function pollSnapshots() {
  let anyChanges = false;

  for (const [cascadeId, cascade] of cascades) {
    try {
      const cdp = cascade.cdp;

      // Capture CSS once
      if (cascade.css === null) {
        cascade.css = await captureCSS(cdp);
      }

      // Capture metadata
      const metadata = await captureMetadata(cdp);
      cascade.metadata.chatTitle = metadata.chatTitle || cascade.metadata.chatTitle;
      cascade.metadata.isActive = metadata.isActive;

      // Agent finished? (Working bar gone for a few seconds)
      if (pushEnabled) {
        const agent = await captureAgentState(cdp);
        if (agent.available) {
          const duration = observeAgent(cascadeId, agent.busy);
          if (duration !== null) notifyTaskFinished(cascade, duration);
        }
      }

      // Capture chat snapshot
      const snapshot = await captureSnapshot(cdp);
      if (snapshot) {
        const newHash = computeHash(snapshot.html);
        if (newHash !== cascade.snapshotHash) {
          cascade.snapshot = snapshot;
          cascade.snapshotHash = newHash;
          broadcastSnapshotUpdate(cascadeId, 'chat');
          anyChanges = true;
        }
      }

      // Capture editor from main window
      // Store rootContextId locally to avoid race conditions during async operations
      const mainCDP = mainWindowCDP.connection;
      const contextId = mainCDP?.rootContextId;
      if (mainCDP && contextId) {
        const editor = await captureEditor(mainCDP);
        if (editor?.hasContent) {
          const editorHash = computeHash(editor.content + editor.fileName);
          if (editorHash !== cascade.editorHash) {
            cascade.editor = editor;
            cascade.editorHash = editorHash;
            broadcastSnapshotUpdate(cascadeId, 'editor');
            anyChanges = true;
          }
        } else if (cascade.editor?.hasContent) {
          cascade.editor = { hasContent: false, fileName: '', content: '' };
          cascade.editorHash = '';
          broadcastSnapshotUpdate(cascadeId, 'editor');
          anyChanges = true;
        }
      }
    } catch (err) {
      console.error(`[Snapshot] Error polling cascade ${cascadeId}:`, err.message);
    }
  }

  adjustSnapshotInterval(anyChanges);
}

// =============================================================================
// Adaptive Polling
// =============================================================================

function adjustDiscoveryInterval(hasChanges) {
  if (hasChanges) {
    pollingState.stableCount = 0;
    if (pollingState.discoveryIntervalMs !== DISCOVERY_INTERVAL_ACTIVE) {
      pollingState.discoveryIntervalMs = DISCOVERY_INTERVAL_ACTIVE;
      restartDiscoveryInterval();
    }
  } else {
    pollingState.stableCount++;
    if (pollingState.stableCount >= 3 && pollingState.discoveryIntervalMs !== DISCOVERY_INTERVAL_STABLE) {
      pollingState.discoveryIntervalMs = DISCOVERY_INTERVAL_STABLE;
      restartDiscoveryInterval();
      console.log('[Discovery] Stable state, slowing to 30s interval');
    }
  }
}

function restartDiscoveryInterval() {
  if (pollingState.discoveryInterval) clearInterval(pollingState.discoveryInterval);
  pollingState.discoveryInterval = setInterval(discoverTargets, pollingState.discoveryIntervalMs);
}

function adjustSnapshotInterval(hasChanges) {
  const now = Date.now();
  if (hasChanges) {
    pollingState.lastSnapshotChange = now;
    if (pollingState.snapshotIntervalMs !== SNAPSHOT_INTERVAL_ACTIVE) {
      pollingState.snapshotIntervalMs = SNAPSHOT_INTERVAL_ACTIVE;
      restartSnapshotInterval();
    }
  } else {
    const idleTime = now - pollingState.lastSnapshotChange;
    if (idleTime > pollingState.idleThreshold && pollingState.snapshotIntervalMs !== SNAPSHOT_INTERVAL_IDLE) {
      pollingState.snapshotIntervalMs = SNAPSHOT_INTERVAL_IDLE;
      restartSnapshotInterval();
    }
  }
}

function restartSnapshotInterval() {
  if (pollingState.snapshotInterval) clearInterval(pollingState.snapshotInterval);
  pollingState.snapshotInterval = setInterval(pollSnapshots, pollingState.snapshotIntervalMs);
}

// =============================================================================
// WebSocket Broadcasting
// =============================================================================

let wss; // Will be set after server creation

function broadcastSnapshotUpdate(cascadeId, panel = 'chat') {
  if (!wss) return;
  const message = JSON.stringify({ type: 'snapshot_update', cascadeId, panel });
  for (const client of wss.clients) {
    if (client.readyState === WebSocket.OPEN) client.send(message);
  }
}

function broadcastCascadeList() {
  if (!wss) return;
  const cascadeList = Array.from(cascades.values()).map(c => ({
    id: c.id,
    title: c.metadata?.chatTitle || c.metadata?.windowTitle || 'Unknown',
    window: c.metadata?.windowTitle || 'Unknown',
    active: c.metadata?.isActive || false
  }));

  const message = JSON.stringify({ type: 'cascade_list', cascades: cascadeList });
  for (const client of wss.clients) {
    if (client.readyState === WebSocket.OPEN) client.send(message);
  }
}

// =============================================================================
// Notifications
// =============================================================================

function formatDuration(ms) {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  return `${m}min ${s % 60}s`;
}

// True if some phone has the bridge page open and visible: it already sees the result live
function anyClientVisible() {
  if (!wss) return false;
  for (const client of wss.clients) {
    if (client.readyState === WebSocket.OPEN && client.kmbVisible) return true;
  }
  return false;
}

async function notifyTaskFinished(cascade, durationMs) {
  if (subscriptionCount() === 0) return;
  if (anyClientVisible()) {
    console.log('[Push] Task finished, app is open on screen: notification skipped');
    return;
  }
  const where = cascade.metadata?.chatTitle || cascade.metadata?.windowTitle || 'Kiro';
  const r = await sendPush({
    title: 'Kiro: tarefa concluída',
    body: `${where.slice(0, 80)} (${formatDuration(durationMs)})`,
    tag: `kmb-${cascade.id}`,
    url: '/'
  });
  console.log(`[Push] Task finished: sent ${r.sent}, failed ${r.failed}`);
}

// =============================================================================
// Express App Setup
// =============================================================================

const app = express();
// Chat snapshots are ~50-100 KB of HTML re-sent on every change; gzip cuts that roughly 8x
app.use(compression());
app.use(express.json({ limit: '1mb' })); // Limit request body size

// Disable caching for development - ensures latest code is always served
app.use((req, res, next) => {
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.set('Pragma', 'no-cache');
  res.set('Expires', '0');
  next();
});

// Auth routes — must be before authMiddleware
app.get('/auth/login', (req, res) => {
  res.type('html').send(getLoginPageHTML());
});

app.post('/auth/verify', (req, res) => {
  const { otp } = req.body || {};
  const result = verifyOTP(otp, req.headers['user-agent']);

  if (result.success) {
    setSessionCookie(res, result.token);
    console.log(`[Auth] Device paired: ${result.device.id} (${result.device.name})${devicesPersistent() ? '' : ' [until restart]'}`);
    res.json({ success: true });
  } else {
    console.log(`[Auth] Failed attempt: ${result.error}`);
    res.status(401).json({
      success: false,
      error: result.error,
      retryAfter: result.retryAfter || null
    });
  }
});

app.get('/auth/status', (req, res) => {
  const token = parseSessionCookie(req.headers.cookie);
  const rateLimit = getRateLimitStatus();
  res.json({
    authenticated: token ? validateSession(token) : false,
    authEnabled: isAuthEnabled(),
    locked: rateLimit.locked,
    consumed: rateLimit.consumed,
    retryAfter: rateLimit.retryAfter
  });
});

// Authentication gate — all routes below require valid session
app.use(authMiddleware);

// Web Push routes (authenticated)
app.get('/push/key', (req, res) => {
  if (!pushEnabled) return res.status(503).json({ error: 'Push disabled on server' });
  res.json({ publicKey: getPublicKey() });
});

app.post('/push/subscribe', async (req, res) => {
  if (!pushEnabled) return res.status(503).json({ error: 'Push disabled on server' });
  const result = addSubscription(req.body?.subscription);
  if (!result.ok) return res.status(400).json({ error: result.error });
  console.log(`[Push] Device subscribed (${subscriptionCount()} total)`);
  // Page reload re-syncs silently; a new activation gets a confirmation notification
  if (req.body?.silent === true) return res.json({ success: true });
  const r = await sendPush({ title: 'Kiro Remote', body: 'Notificações ativadas. Você será avisado quando o agente terminar.', tag: 'kmb-welcome', url: '/' }, result.sub);
  res.json({ success: true, delivered: r.sent === 1 });
});

app.post('/push/unsubscribe', (req, res) => {
  const endpoint = req.body?.endpoint;
  if (typeof endpoint !== 'string') return res.status(400).json({ error: 'Missing endpoint' });
  removeSubscription(endpoint);
  res.json({ success: true });
});

app.use(express.static(join(__dirname, 'public')));

// Mount API routes
app.use('/', createApiRouter(cascades, mainWindowCDP));

// =============================================================================
// Server Startup
// =============================================================================

const httpServer = createServer(app);

wss = new WebSocketServer({ server: httpServer });

wss.on('connection', (ws, req) => {
  const clientIP = req.socket.remoteAddress || 'unknown';

  // Validate WebSocket authentication
  if (!validateWSAuth(req)) {
    console.log(`[WebSocket] Unauthorized connection from ${clientIP}`);
    ws.close(4401, 'Unauthorized');
    return;
  }

  console.log(`[WebSocket] Client connected from ${clientIP}`);
  // Remember the token so the socket can be closed if this device is revoked
  ws.kmbToken = parseSessionCookie(req.headers.cookie);

  // Send cascade list on connect
  const cascadeList = Array.from(cascades.values()).map(c => ({
    id: c.id,
    title: c.metadata?.chatTitle || c.metadata?.windowTitle || 'Unknown',
    window: c.metadata?.windowTitle || 'Unknown',
    active: c.metadata?.isActive || false
  }));

  ws.send(JSON.stringify({ type: 'cascade_list', cascades: cascadeList }));

  // The page reports whether it is on screen (used to skip redundant notifications)
  ws.kmbVisible = false;
  ws.on('message', (raw) => {
    if (raw.length > 256) return;
    try {
      const msg = JSON.parse(raw.toString());
      if (msg?.type === 'visibility') ws.kmbVisible = msg.visible === true;
    } catch { /* ignore malformed */ }
  });

  ws.on('close', () => console.log(`[WebSocket] Client disconnected from ${clientIP}`));
  ws.on('error', (err) => console.error(`[WebSocket] Error from ${clientIP}:`, err.message));
});

// Device revoked from another terminal: close its open connections right away
onDevicesRemoved(() => {
  if (!isAuthEnabled()) return;
  for (const client of wss.clients) {
    if (!validateSession(client.kmbToken)) {
      console.log('[Auth] Revoked device disconnected');
      client.close(4401, 'Unauthorized');
    }
  }
});

function printQR(url) {
  console.log('Scan with your phone camera:');
  qrcode.generate(url, { small: true }, (qr) => console.log(qr));
}

function shutdown() {
  if (tailscaleServe) tailscaleServe.stop();
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

httpServer.listen(PORT, HOST, async () => {
  const localIP = getLocalIP();
  let publicUrl = `http://${localIP}:${PORT}`;

  if (USE_TAILSCALE) {
    try {
      tailscaleServe = await startTailscaleServe(PORT);
      publicUrl = tailscaleServe.url;
    } catch (err) {
      console.error(`[Tailscale] ${err.message}`);
      process.exit(1);
    }
  }

  console.log('');
  console.log('Kiro Mobile Bridge');
  console.log('─────────────────────');
  console.log(`Local:   http://localhost:${PORT}`);
  console.log(USE_TAILSCALE
    ? `Tailnet: ${publicUrl} (HTTPS, tailnet only)`
    : `Network: ${publicUrl}`);
  console.log('');
  if (isAuthEnabled()) {
    const code = getOTP();
    if (devicesPersistent()) {
      const n = listDevices().length;
      console.log(n
        ? `📱 ${n} aparelho(s) pareado(s): entram sem código. O código abaixo é para parear um novo.`
        : '📱 Nenhum aparelho pareado ainda. Use o código abaixo uma vez; o aparelho fica pareado.');
      console.log('   Gerenciar: node src/server.js --devices | --revoke <id> | --revoke-all');
    } else {
      console.log('ℹ️  Modo rede local: o login vale até o servidor reiniciar (use --tailscale para manter).');
    }
    console.log('');
    console.log(`\x1b[33m\x1b[1m🔑 Access Code: ${code}\x1b[0m`);
    console.log('');
    if (NO_QR) {
      console.log('Enter this code on your device to connect.');
    } else {
      printQR(`${publicUrl}/auth/login?code=${code}`);
      console.log('Or open the URL above and enter the code manually.');
    }
  } else {
    console.log('Auth disabled (--no-auth). Open the Network URL on your phone.');
  }
  console.log('');

  // Start discovery and polling
  discoverTargets();
  pollingState.discoveryInterval = setInterval(discoverTargets, pollingState.discoveryIntervalMs);
  pollingState.snapshotInterval = setInterval(pollSnapshots, pollingState.snapshotIntervalMs);
});
