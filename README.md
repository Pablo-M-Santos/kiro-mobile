# Kiro Mobile Bridge

A lightweight mobile interface that lets you monitor and control Kiro IDE agent sessions from your phone over LAN, with a live preview of chat, tasks, and code via Chrome DevTools Protocol.

<img width="1829" height="1065" alt="Untitled design (4)" src="https://github.com/user-attachments/assets/d548c43b-4501-4d66-aed7-ad021a44f9cb" />


## Features

- 📱 Mobile-optimized web interface with tab navigation
- 🔑 **OTP Authentication** - 6-digit access code generated on server startup
- 💬 **Chat** - View and send messages to Kiro's agent
- 📝 **Code** - Browse file explorer and view files with syntax highlighting
- 📋 **Tasks** - View and navigate Kiro spec task files
- 🔄 Real-time updates via WebSocket with adaptive polling

## Prerequisites

- **Node.js** 18+ (uses ES modules)
- **Kiro IDE** 

## Quick Start

### 1. Open your target project on Kiro and then close Kiro.
The bridge needs an workspace session to detect and connect to.

### 2. Start Kiro from the terminal to enable CDP

Open Kiro with the remote debugging port enabled:

**Run Kiro with debugging port on CMD/Terminal:**
```bash
kiro --remote-debugging-port=9000
```

### 3. Run with npx (Recommended)

Start the bridge server inside the Kiro terminal 

```bash
npx kiro-mobile-bridge
```

#### Alternative: Clone and Run

```bash
git clone 
cd kiro-mobile-bridge
npm install
npm start
```

You'll see output like:

```
Kiro Mobile Bridge
─────────────────────
Local:   http://localhost:3000
Network: http://192.168.16.106:3000

🔑 Access Code: 847291

Enter this code on your device to connect.
```

### 4. Open on Your Phone

1. Make sure your phone is on the **same WiFi network** as your computer
2. Open the **Network URL** (e.g., `http://192.168.1.100:3000`) in your phone's browser
3. Enter the **6-digit access code** shown in the terminal
4. The interface will connect and show your Kiro session
5. Use the tabs to switch between Chat, Code, and Tasks panels

> **Note:** The access code is single-use — only one device can authenticate per server session. Restart the server to generate a new code.

#### QR code and remote access (fork additions)

- **QR code (default):** the terminal prints a QR code with the URL and access code. Scan it with the phone camera to log in without typing. Use `--no-qr` to hide it.
- **Tailscale (`--tailscale`):** the server listens only on `127.0.0.1` and is published with `tailscale serve` as `https://<machine>.<tailnet>.ts.net:8443`, reachable from any network where the phone runs Tailscale. The session cookie gets the `Secure` flag. Cannot be combined with `--no-auth`. The serve config exists only while the bridge runs.
  - One-time setup: enable HTTPS/Serve for your tailnet (the bridge prints the link if it is missing) and install Tailscale on the phone.
  - Change the HTTPS port with `TAILSCALE_HTTPS_PORT` (443, 8443 or 10000).

```bash
npx kiro-mobile-bridge --tailscale
```

#### Auto-start with Kiro (Linux, fork addition)

Two pieces, both optional:

1. **Launcher** (`scripts/install-launcher.sh`): overrides the Kiro menu entry for your user (nothing under `/usr` is touched) so Kiro always starts with `--remote-debugging-port=9000`. If Kiro is already open without the port, a desktop notification asks you to close and reopen it. Undo with `scripts/uninstall-launcher.sh`. Reinstall if you move the project.
2. **Task per project** (`scripts/install-task.sh /path/to/project ...`): creates `.vscode/tasks.json` with a `runOn: folderOpen` task that runs `scripts/start-bridge.sh` in Kiro's integrated terminal, QR code included. The terminal closes with Kiro, which stops the bridge. If a bridge is already running (another Kiro window), the task exits without starting a second one. On first open, Kiro asks to allow automatic tasks. Accept once.

**Stuck on "Waiting for Kiro..." (Linux/GNOME):** Kiro starts a `dconf watch /system/proxy/` child that inherits the debugging-port socket and survives when Kiro closes. It keeps port 9000 bound without answering, so the next Kiro cannot open it. The launcher removes this orphan before opening Kiro and after Kiro closes (it never touches the `dconf` of a running Kiro, nor other programs on the port). If you open Kiro another way, `start-bridge.sh` detects it, removes the orphan and tells you to reopen Kiro. Manual fix: `pkill -f "^dconf watch /system/proxy/"` with Kiro closed.

`start-bridge.sh` accepts `KMB_ARGS` (default `--tailscale`; use `""` for LAN only) and `KMB_PORT` (default 3000).

#### Notifications when the agent finishes (fork addition)

Tap the bell in the top bar to get a push notification when a Kiro agent finishes a task (the "Working" bar disappears for 3 seconds). The notification is skipped while the app is open on screen. It works with the app closed and the phone locked.

- Requires HTTPS: use `--tailscale`. The computer needs internet access (notifications go through the browser's push service: FCM, Apple or Mozilla; only the short notification text, encrypted).
- **Android (Chrome):** open the Tailscale URL, tap the bell, allow.
- **iPhone (iOS 16.4+):** push only works in the installed app, and the installed app has its own cookies. Open the URL in Safari *without* the QR code, tap Share > Add to Home Screen, open the app from the icon, type the access code, then tap the bell.
- VAPID keys and subscriptions are stored in `~/.config/kiro-mobile-bridge/push.json` (mode 600, override with `KMB_CONFIG_DIR`). Subscriptions survive restarts; the server only sends to known push services.
- `--no-push` disables it. `KMB_IDLE_CONFIRM_MS` changes the 3 s confirmation delay.
- The session cookie uses `SameSite=Lax` so opening the app from a notification or the home-screen icon keeps you logged in (see Paired devices below).

#### Paired devices (fork addition)

With `--tailscale`, entering the access code once **pairs** the device: it stays logged in across bridge and Kiro restarts, so the installed app (PWA) opens straight away. The code shown at startup is only needed to pair a new device (one per server start).

```bash
node src/server.js --devices          # list: id, name, paired at, last used
node src/server.js --revoke <id>      # remove one device (applies within 1 s if the bridge is running)
node src/server.js --revoke-all       # remove all
```

- Stored in `~/.config/kiro-mobile-bridge/devices.json` (mode 600). Only a SHA-256 hash of each token is saved.
- No expiry; the cookie (`HttpOnly`, `Secure`, `SameSite=Lax`) is renewed while the device is used. Up to 10 devices; pairing an 11th removes the least recently used.
- LAN mode (no `--tailscale`, plain HTTP) keeps the original behavior: login lasts until the server restarts, nothing is written to disk.
- Revoking a device does not remove its push subscription; disable notifications on the phone (bell icon) if needed.

#### Disable Authentication

For trusted environments where you want the original no-auth experience:

```bash
npx kiro-mobile-bridge --no-auth
```


#### How It Works

```
┌─────────────────┐     CDP      ┌─────────────────┐
│   Kiro IDE      │◄────────────►│  Bridge Server  │
│ (port 9000-9003)│              │   (port 3000)   │
└─────────────────┘              └────────┬────────┘
                                          │
                                   HTTP + WebSocket
                                          │
                                 ┌────────▼────────┐
                                 │  Mobile Client  │
                                 │   (browser)     │
                                 └─────────────────┘
```

1. **Discovery**: Server scans ports 9000-9003, 9222, 9229 for Kiro instances (adaptive: 10s → 30s when stable)
2. **Connection**: Connects to Kiro via CDP WebSocket
3. **Snapshots**: Captures chat, editor, and tasks with adaptive polling (1s active → 3s idle)
4. **Messages**: Injects text into Kiro's chat input via CDP

## Troubleshooting

#### "No sessions available"

- Make sure Kiro is running with `--remote-debugging-port=9000`
- Check that Kiro has a chat/agent session open
- Wait a few seconds for discovery 

#### Can't connect from phone

- Ensure phone and computer are on the **same network**
- Check your firewall allows connections on port 3000
- Try the IP address shown in the server output (not `localhost`)

#### Windows: Works on your computer but not on mobile, even on same WiFi.

**Root Cause:** Node.js firewall rule only allows **Public** networks by default. If your network is set to **Private**, mobile devices can't connect.

**Quick Fix - Option 1: Change Network to Public (Easiest)**
1. Open **Settings** → **Network & Internet**
2. Click your connection (WiFi or Ethernet)
3. Under "Network profile type", select **Public network (Recommended)**
4. Try accessing from mobile again

**Quick Fix - Option 2: Update Firewall Rule (Better for home networks)**

Run this command **as Administrator** (Win + X → Terminal Admin):
```cmd
netsh advfirewall firewall set rule name="Node.js JavaScript Runtime" new profile=private,public
```

#### Linux: Firewall blocking connections

If you're on Linux and can't connect from your phone, your firewall may be blocking port 3000. Allow it with:

```bash
# UFW (Ubuntu, Arch, etc.)
sudo ufw allow 3000/tcp

# Or with iptables directly
sudo iptables -A INPUT -p tcp --dport 3000 -j ACCEPT
```

## Security Notes

#### OTP Authentication
- A **6-digit access code** is generated on each server startup and displayed in the terminal
- The code is **single-use** — once a device authenticates, the code is consumed and all other devices are immediately locked out
- New devices opening the login page during lockout or after the code is consumed will see a locked UI immediately
- Sessions use **HttpOnly cookies** — tokens are not exposed to client-side JavaScript
- Use `--no-auth` to disable authentication for fully trusted environments

## License

MIT
