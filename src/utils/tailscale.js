/**
 * Tailscale integration.
 * Exposes the local server over HTTPS inside the user's tailnet using
 * `tailscale serve` in foreground mode. The serve config lives only as long
 * as the child process, so nothing persists after the bridge exits.
 */
import { execFile, spawn } from 'child_process';

const HTTPS_PORT = Number(process.env.TAILSCALE_HTTPS_PORT) || 8443;

function run(args) {
  return new Promise((resolve, reject) => {
    execFile('tailscale', args, { timeout: 10000 }, (err, stdout, stderr) => {
      if (err) return reject(new Error((stderr || err.message).trim()));
      resolve(stdout);
    });
  });
}

/**
 * Return the machine's MagicDNS name, or throw a readable error.
 * @returns {Promise<string>}
 */
export async function getTailscaleHost() {
  let status;
  try {
    status = JSON.parse(await run(['status', '--json']));
  } catch (err) {
    throw new Error(`Tailscale not available: ${err.message}`);
  }
  if (status.BackendState !== 'Running') {
    throw new Error(`Tailscale is not running (state: ${status.BackendState}). Run "tailscale up".`);
  }
  const dns = (status.Self?.DNSName || '').replace(/\.$/, '');
  if (!dns) {
    throw new Error('Tailscale has no MagicDNS name. Enable MagicDNS and HTTPS in the admin console.');
  }
  return dns;
}

/**
 * Start `tailscale serve` in the foreground, proxying HTTPS to the local port.
 * @param {number|string} localPort
 * @returns {Promise<{ url: string, stop: () => void }>}
 */
export async function startTailscaleServe(localPort) {
  const host = await getTailscaleHost();
  const url = HTTPS_PORT === 443 ? `https://${host}` : `https://${host}:${HTTPS_PORT}`;

  const child = spawn(
    'tailscale',
    ['serve', `--https=${HTTPS_PORT}`, `http://127.0.0.1:${localPort}`],
    { stdio: ['ignore', 'pipe', 'pipe'] }
  );

  // Wait briefly: if serve fails (permissions, HTTPS disabled), it exits fast.
  await new Promise((resolve, reject) => {
    let output = '';
    const onData = (d) => { output += d.toString(); };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.once('error', reject);
    child.once('exit', (code) => {
      reject(new Error(`tailscale serve exited (code ${code}): ${output.trim()}`));
    });
    setTimeout(() => {
      child.removeAllListeners('exit');
      child.removeAllListeners('error');
      // Serve blocks waiting for the user when it is not enabled on the tailnet
      if (/not enabled|visit:|https:\/\/login\.tailscale\.com/i.test(output)) {
        child.kill('SIGINT');
        reject(new Error(`Tailscale Serve needs to be enabled for your tailnet:\n${output.trim()}\nAfter enabling it, run again.`));
        return;
      }
      resolve();
    }, 2500);
  });

  return { url, stop: () => child.kill('SIGINT') };
}
