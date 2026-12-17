/**
 * OTP Authentication Middleware
 * Generates a single-use 6-digit OTP on server startup. Entering it pairs one device:
 * the device gets an HttpOnly cookie with a random token registered in services/devices.js.
 * In persistent mode (HTTPS), paired devices keep access across server restarts;
 * the code is only needed to pair a new device.
 * 
 * NOTE: crypto.randomInt is used for OTP generation (cryptographically secure).
 * crypto.randomBytes is used for session tokens (cryptographically secure).
 */
import crypto from 'crypto';
import { OTP_MAX_ATTEMPTS, OTP_LOCKOUT_MS } from '../utils/constants.js';
import { createDevice, findByToken } from '../services/devices.js';

// =============================================================================
// State
// =============================================================================

/** @type {{ otp: string, consumed: boolean }} */
const authState = {
  otp: '',
  consumed: false
};

/** Cookie settings, configured by the server (Secure only over HTTPS) */
const cookieConfig = { secure: false, maxAge: 30 * 24 * 60 * 60 * 1000 };

/**
 * @param {{ secure: boolean, maxAge: number }} options
 */
export function configureSessionCookie(options) {
  Object.assign(cookieConfig, options);
}

/**
 * Set (or refresh) the session cookie.
 * SameSite=Lax so opening the app from a notification or the home-screen icon sends it.
 * @param {import('express').Response} res
 * @param {string} token
 */
export function setSessionCookie(res, token) {
  res.cookie('kmb_session', token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: cookieConfig.secure,
    maxAge: cookieConfig.maxAge,
    path: '/'
  });
}

/** @type {{ attempts: number, lockedUntil: number }} */
const rateLimitState = {
  attempts: 0,
  lockedUntil: 0
};

/** @type {boolean} */
let authEnabled = true;

// =============================================================================
// OTP Generation & Verification
// =============================================================================

/**
 * Generate a new 6-digit OTP (cryptographically random)
 * Called once on server startup
 * @returns {string} 6-digit OTP
 */
export function generateOTP() {
  // crypto.randomInt generates a cryptographically secure random integer
  const code = crypto.randomInt(100000, 999999 + 1);
  authState.otp = String(code);
  authState.consumed = false;
  rateLimitState.attempts = 0;
  rateLimitState.lockedUntil = 0;
  return authState.otp;
}

/**
 * Get the current OTP (for terminal display)
 * @returns {string}
 */
export function getOTP() {
  return authState.otp;
}

/**
 * Set whether auth is enabled
 * @param {boolean} enabled
 */
export function setAuthEnabled(enabled) {
  authEnabled = enabled;
}

/**
 * Check if auth is enabled
 * @returns {boolean}
 */
export function isAuthEnabled() {
  return authEnabled;
}

/**
 * Verify OTP code
 * Returns session token on success, null on failure.
 * OTP is single-use — once consumed, further attempts are rejected.
 * 
 * @param {string} code - The 6-digit OTP to verify
 * @param {string} [userAgent] - Used to label the paired device
 * @returns {{ success: boolean, token?: string, device?: object, error?: string, retryAfter?: number }}
 */
export function verifyOTP(code, userAgent) {
  const now = Date.now();

  // Check rate limit lockout
  if (rateLimitState.lockedUntil > now) {
    const retryAfter = Math.ceil((rateLimitState.lockedUntil - now) / 1000);
    return {
      success: false,
      error: `Too many attempts. Try again in ${retryAfter}s.`,
      retryAfter
    };
  }

  // Reset attempt counter once lockout period has expired
  if (rateLimitState.lockedUntil > 0 && rateLimitState.lockedUntil <= now) {
    rateLimitState.attempts = 0;
    rateLimitState.lockedUntil = 0;
  }

  // OTP already consumed — no new sessions allowed
  // Still enforce rate limiting to prevent brute-force probing
  if (authState.consumed) {
    rateLimitState.attempts++;
    if (rateLimitState.attempts >= OTP_MAX_ATTEMPTS) {
      rateLimitState.lockedUntil = now + OTP_LOCKOUT_MS;
      return {
        success: false,
        consumed: true,
        error: `Too many attempts. Try again in ${OTP_LOCKOUT_MS / 1000}s.`,
        retryAfter: OTP_LOCKOUT_MS / 1000
      };
    }
    return {
      success: false,
      consumed: true,
      error: 'Access code already used. Restart the server for a new code.'
    };
  }

  // Validate input format
  if (!code || typeof code !== 'string' || !/^\d{6}$/.test(code)) {
    rateLimitState.attempts++;
    if (rateLimitState.attempts >= OTP_MAX_ATTEMPTS) {
      rateLimitState.lockedUntil = now + OTP_LOCKOUT_MS;
      return {
        success: false,
        error: `Too many attempts. Try again in ${OTP_LOCKOUT_MS / 1000}s.`,
        retryAfter: OTP_LOCKOUT_MS / 1000
      };
    }
    return { success: false, error: 'Invalid code format.' };
  }

  // Timing-safe comparison to prevent timing attacks
  const codeBuffer = Buffer.from(code);
  const otpBuffer = Buffer.from(authState.otp);
  if (codeBuffer.length !== otpBuffer.length || !crypto.timingSafeEqual(codeBuffer, otpBuffer)) {
    rateLimitState.attempts++;
    if (rateLimitState.attempts >= OTP_MAX_ATTEMPTS) {
      rateLimitState.lockedUntil = now + OTP_LOCKOUT_MS;
      return {
        success: false,
        error: `Too many attempts. Try again in ${OTP_LOCKOUT_MS / 1000}s.`,
        retryAfter: OTP_LOCKOUT_MS / 1000
      };
    }
    return {
      success: false,
      error: `Invalid code. ${OTP_MAX_ATTEMPTS - rateLimitState.attempts} attempts remaining.`
    };
  }

  // Success — mark consumed, pair this device
  authState.consumed = true;
  rateLimitState.attempts = 0;
  const { token, device } = createDevice(userAgent);

  return { success: true, token, device };
}

/**
 * Get current rate limit status (for exposing via API)
 * @returns {{ locked: boolean, retryAfter: number }}
 */
export function getRateLimitStatus() {
  const now = Date.now();
  if (rateLimitState.lockedUntil > now) {
    return { locked: true, consumed: authState.consumed, retryAfter: Math.ceil((rateLimitState.lockedUntil - now) / 1000) };
  }
  return { locked: false, consumed: authState.consumed, retryAfter: 0 };
}

/**
 * Validate a session token against the paired devices.
 * Lookup is by SHA-256 hash, so response time does not depend on how much of the token matches.
 * @param {string} token - Session token to validate
 * @returns {boolean}
 */
export function validateSession(token) {
  return findByToken(token) !== null;
}

// =============================================================================
// Cookie Parsing Helper
// =============================================================================

/**
 * Parse session token from cookie header
 * @param {string} cookieHeader - Raw Cookie header value
 * @returns {string|null}
 */
export function parseSessionCookie(cookieHeader) {
  if (!cookieHeader || typeof cookieHeader !== 'string') return null;
  const match = cookieHeader.match(/(?:^|;\s*)kmb_session=([a-f0-9]{64})(?:;|$)/);
  return match ? match[1] : null;
}

// =============================================================================
// Express Middleware
// =============================================================================

/** Routes that bypass authentication */
const PUBLIC_PATHS = new Set([
  '/auth/login', '/auth/verify', '/auth/status',
  // PWA assets: static, no user data. Browsers fetch them without following login redirects.
  '/sw.js', '/manifest.webmanifest', '/icon-192.png', '/icon-512.png', '/apple-touch-icon.png'
]);

/**
 * Express authentication middleware
 * Checks for valid session cookie on all requests except auth routes.
 * Redirects page requests to login, returns 401 for API/fetch requests.
 */
export function authMiddleware(req, res, next) {
  // Skip auth entirely if disabled (--no-auth flag)
  if (!authEnabled) return next();

  // Allow public auth routes
  if (PUBLIC_PATHS.has(req.path)) return next();

  // Parse session token from cookie
  const token = parseSessionCookie(req.headers.cookie);
  const found = token ? findByToken(token) : null;

  if (found) {
    // Re-issue the cookie now and then so it never reaches its browser expiry while in use
    if (found.touched) setSessionCookie(res, token);
    return next();
  }

  // Not authenticated — determine response type
  const wantsJSON = req.headers.accept?.includes('application/json') ||
    req.headers['content-type']?.includes('application/json') ||
    req.xhr;

  if (wantsJSON) {
    return res.status(401).json({ error: 'Authentication required' });
  }

  // Redirect browser requests to login page
  return res.redirect('/auth/login');
}

// =============================================================================
// WebSocket Auth
// =============================================================================

/**
 * Validate WebSocket connection authentication
 * Checks session token from the cookie header on the upgrade request.
 * Browsers automatically send cookies with WebSocket upgrade requests,
 * so we don't need to pass the token via query string.
 * 
 * @param {import('http').IncomingMessage} req - Upgrade request
 * @returns {boolean}
 */
export function validateWSAuth(req) {
  if (!authEnabled) return true;

  try {
    const cookie = req.headers.cookie || '';
    const match = cookie.match(/(?:^|;\s*)kmb_session=([a-f0-9]{64})(?:;|$)/);
    const token = match ? match[1] : null;
    return validateSession(token);
  } catch {
    return false;
  }
}

// =============================================================================
// Login Page HTML
// =============================================================================

/**
 * Generate the self-contained login page HTML
 * Matches the dark theme of the main interface
 * @returns {string}
 */
export function getLoginPageHTML() {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no">
  <meta name="theme-color" content="#1e1e1e">
  <meta name="apple-mobile-web-app-capable" content="yes">
  <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">
  <title>Kiro Mobile Bridge — Access Code</title>
  <link rel="manifest" href="/manifest.webmanifest">
  <link rel="apple-touch-icon" href="/apple-touch-icon.png">
  <style>
    *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
    html, body {
      height: 100%; overflow: hidden; background: #1e1e1e;
      font-family: "Segoe WPC", "Segoe UI", -apple-system, BlinkMacSystemFont, system-ui, Ubuntu, sans-serif;
      color: #cccccc;
    }
    .login-container {
      display: flex; flex-direction: column; align-items: center; justify-content: center;
      height: 100%; height: 100dvh; padding: 24px; text-align: center;
    }
    .logo { font-size: 28px; font-weight: 600; color: #ffffff; margin-bottom: 8px; }
    .subtitle { font-size: 13px; color: #888; margin-bottom: 40px; }
    .otp-label { font-size: 14px; color: #cccccc; margin-bottom: 16px; }
    .otp-inputs {
      display: flex; gap: 8px; margin-bottom: 24px; justify-content: center;
    }
    .otp-inputs input {
      width: 48px; height: 56px; text-align: center; font-size: 24px; font-weight: 600;
      background: #2d2d2d; border: 2px solid #3c3c3c; border-radius: 8px; color: #ffffff;
      outline: none; caret-color: #0078d4; transition: border-color 0.15s;
      -webkit-appearance: none; appearance: none;
    }
    .otp-inputs input:focus { border-color: #0078d4; }
    .otp-inputs input.error { border-color: #f44336; animation: shake 0.4s; }
    .otp-inputs input.success { border-color: #4caf50; }
    .error-message {
      color: #f44336; font-size: 13px; min-height: 20px; margin-bottom: 16px;
      transition: opacity 0.2s;
    }
    .status-message {
      color: #4caf50; font-size: 13px; min-height: 20px; margin-bottom: 16px;
    }
    .hint {
      font-size: 12px; color: #666; max-width: 280px; line-height: 1.5;
    }
    @keyframes shake {
      0%, 100% { transform: translateX(0); }
      25% { transform: translateX(-6px); }
      50% { transform: translateX(6px); }
      75% { transform: translateX(-4px); }
    }
    @keyframes fadeIn {
      from { opacity: 0; transform: translateY(10px); }
      to { opacity: 1; transform: translateY(0); }
    }
    .login-container { animation: fadeIn 0.3s ease-out; }
  </style>
</head>
<body>
  <div class="login-container">
    <div class="logo">Kiro Mobile Bridge</div>
    <div class="subtitle">Remote IDE Monitor</div>
    <div class="otp-label">Enter Access Code</div>
    <div class="otp-inputs" id="otpInputs">
      <input type="tel" inputmode="numeric" pattern="[0-9]*" maxlength="1" autocomplete="one-time-code" aria-label="Digit 1">
      <input type="tel" inputmode="numeric" pattern="[0-9]*" maxlength="1" autocomplete="off" aria-label="Digit 2">
      <input type="tel" inputmode="numeric" pattern="[0-9]*" maxlength="1" autocomplete="off" aria-label="Digit 3">
      <input type="tel" inputmode="numeric" pattern="[0-9]*" maxlength="1" autocomplete="off" aria-label="Digit 4">
      <input type="tel" inputmode="numeric" pattern="[0-9]*" maxlength="1" autocomplete="off" aria-label="Digit 5">
      <input type="tel" inputmode="numeric" pattern="[0-9]*" maxlength="1" autocomplete="off" aria-label="Digit 6">
    </div>
    <div id="errorMsg" class="error-message"></div>
    <div class="hint">Check the terminal where you started the server for the 6-digit access code.</div>
  </div>
  <script>
    const inputs = document.querySelectorAll('#otpInputs input');
    const errorMsg = document.getElementById('errorMsg');
    let submitting = false;

    // QR code flow: ?code=123456 fills the inputs and submits automatically.
    // The code is removed from the address bar right away so it stays out of history.
    const urlCode = (new URLSearchParams(location.search).get('code') || '').replace(/\\D/g, '');
    if (location.search) history.replaceState(null, '', location.pathname);

    // Check lockout status on page load (covers new devices opening during lockout)
    (async () => {
      try {
        const res = await fetch('/auth/status');
        const data = await res.json();
        if (data.authenticated) {
          // Already paired (e.g. opened from the home-screen icon after a restart)
          location.replace('/');
        } else if (data.consumed) {
          // OTP already used by another device
          showError('Access code already used. Restart the server for a new code.');
          inputs.forEach(i => { i.disabled = true; });
        } else if (data.locked && data.retryAfter > 0) {
          startLockoutCountdown(data.retryAfter);
        } else if (urlCode.length === 6) {
          urlCode.split('').forEach((d, i) => { inputs[i].value = d; });
          submitOTP();
        } else {
          inputs[0].focus();
        }
      } catch {
        inputs[0].focus();
      }
    })();

    inputs.forEach((input, index) => {
      input.addEventListener('input', (e) => {
        const value = e.target.value.replace(/\\D/g, '');
        e.target.value = value.slice(-1); // Keep only last digit

        clearErrors();

        if (value && index < inputs.length - 1) {
          inputs[index + 1].focus();
        }

        // Auto-submit when all 6 digits entered
        if (getCode().length === 6) {
          submitOTP();
        }
      });

      input.addEventListener('keydown', (e) => {
        if (e.key === 'Backspace') {
          if (!e.target.value && index > 0) {
            inputs[index - 1].focus();
            inputs[index - 1].value = '';
          }
        } else if (e.key === 'ArrowLeft' && index > 0) {
          inputs[index - 1].focus();
        } else if (e.key === 'ArrowRight' && index < inputs.length - 1) {
          inputs[index + 1].focus();
        }
      });

      // Handle paste (e.g., pasting full 6-digit code)
      input.addEventListener('paste', (e) => {
        e.preventDefault();
        const pasted = (e.clipboardData.getData('text') || '').replace(/\\D/g, '').slice(0, 6);
        if (pasted.length > 0) {
          for (let i = 0; i < inputs.length; i++) {
            inputs[i].value = pasted[i] || '';
          }
          const focusIndex = Math.min(pasted.length, inputs.length - 1);
          inputs[focusIndex].focus();
          if (pasted.length === 6) submitOTP();
        }
      });
    });

    function getCode() {
      return Array.from(inputs).map(i => i.value).join('');
    }

    function clearErrors() {
      errorMsg.textContent = '';
      errorMsg.className = 'error-message';
      inputs.forEach(i => i.classList.remove('error', 'success'));
    }

    function showError(msg) {
      errorMsg.textContent = msg;
      errorMsg.className = 'error-message';
      inputs.forEach(i => i.classList.add('error'));
    }

    function showSuccess() {
      errorMsg.textContent = 'Access granted!';
      errorMsg.className = 'status-message';
      inputs.forEach(i => {
        i.classList.remove('error');
        i.classList.add('success');
        i.disabled = true;
      });
    }

    let lockoutTimer = null;

    function startLockoutCountdown(seconds) {
      // Disable all inputs during lockout
      inputs.forEach(i => { i.disabled = true; i.value = ''; });
      let remaining = seconds;
      showError('Too many attempts. Try again in ' + remaining + 's.');

      if (lockoutTimer) clearInterval(lockoutTimer);
      lockoutTimer = setInterval(() => {
        remaining--;
        if (remaining <= 0) {
          clearInterval(lockoutTimer);
          lockoutTimer = null;
          clearErrors();
          inputs.forEach(i => { i.disabled = false; });
          inputs[0].focus();
        } else {
          showError('Too many attempts. Try again in ' + remaining + 's.');
        }
      }, 1000);
    }

    async function submitOTP() {
      if (submitting || lockoutTimer) return;
      submitting = true;

      const code = getCode();
      try {
        const res = await fetch('/auth/verify', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ otp: code })
        });
        const data = await res.json();

        if (data.success) {
          showSuccess();
          // Redirect to main app after brief success indication
          setTimeout(() => { window.location.href = '/'; }, 600);
        } else if (data.consumed) {
          // OTP already used by another device — permanently lock
          showError(data.error || 'Access code already used. Restart the server for a new code.');
          inputs.forEach(i => { i.disabled = true; i.value = ''; });
          if (data.retryAfter) startLockoutCountdown(data.retryAfter);
        } else if (data.retryAfter) {
          // Rate limited — start countdown
          startLockoutCountdown(data.retryAfter);
        } else {
          showError(data.error || 'Invalid code.');
          // Clear inputs on failure for retry
          inputs.forEach(i => i.value = '');
          inputs[0].focus();
        }
      } catch (err) {
        showError('Connection error. Please try again.');
      } finally {
        submitting = false;
      }
    }
  </script>
</body>
</html>`;
}
