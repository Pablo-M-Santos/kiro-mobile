/**
 * Folder for persistent bridge data (push keys, paired devices).
 * ~/.config/kiro-mobile-bridge by default; override with KMB_CONFIG_DIR.
 */
import { mkdirSync, writeFileSync, renameSync, chmodSync } from 'fs';
import { homedir } from 'os';
import { join } from 'path';

export const CONFIG_DIR = process.env.KMB_CONFIG_DIR ||
  join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'kiro-mobile-bridge');

/**
 * Write a JSON file atomically (temp file + rename) with owner-only permissions.
 * @param {string} file
 * @param {unknown} data
 */
export function writeJSONPrivate(file, data) {
  mkdirSync(CONFIG_DIR, { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });
  renameSync(tmp, file);
  chmodSync(file, 0o600);
}
