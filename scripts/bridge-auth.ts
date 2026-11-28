import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { link, mkdir, readFile, stat, unlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { BRIDGE_PORT, type BridgeRole } from '../src/protocol';

// Fixed rather than $XDG_CONFIG_HOME: the LaunchAgent bridge does not inherit the shell's environment,
// so both sides must agree on the path without it.
export const TOKEN_PATH = path.join(os.homedir(), '.config', 'browser-gate', 'token');
export const MANIFEST_PATH = path.resolve(import.meta.dir, '../src/manifest.json');

const ALLOWED_HOSTS = new Set([`127.0.0.1:${BRIDGE_PORT}`, `localhost:${BRIDGE_PORT}`]);

export interface AdmissionPolicy {
  extensionOrigin: string;
  token: string;
}

export type Admission =
  | { ok: true; role: BridgeRole | null }
  | { ok: false; status: 403; reason: string };

/**
 * Browsers always send Origin on WebSocket handshakes and cross-origin requests, so any Origin other than
 * the extension's own belongs to a web page and is refused. The Host check stops DNS-rebinding pages, whose
 * same-origin requests carry no Origin. Requests without an Origin come from local processes and are
 * trusted only with the bearer token.
 */
export function admitRequest(headers: Headers, policy: AdmissionPolicy): Admission {
  const host = headers.get('host')?.toLowerCase();
  if (!host || !ALLOWED_HOSTS.has(host)) return { ok: false, status: 403, reason: `Host ${host ?? '(none)'} is not allowed.` };

  const origin = headers.get('origin');
  if (origin !== null) {
    if (origin === policy.extensionOrigin) return { ok: true, role: 'extension' };
    return { ok: false, status: 403, reason: `Origin ${origin} is not allowed.` };
  }

  const authorization = headers.get('authorization');
  if (authorization !== null && constantTimeEqual(authorization, `Bearer ${policy.token}`)) {
    return { ok: true, role: 'cli' };
  }
  return { ok: true, role: null };
}

export function extensionIdFromKey(key: string): string {
  const digest = createHash('sha256').update(Buffer.from(key, 'base64')).digest('hex').slice(0, 32);
  return [...digest].map(digit => String.fromCharCode(97 + Number.parseInt(digit, 16))).join('');
}

export async function loadExtensionOrigin(manifestPath = MANIFEST_PATH): Promise<string> {
  const manifest = await Bun.file(manifestPath).json() as { key?: unknown };
  if (typeof manifest.key !== 'string' || manifest.key.length === 0) {
    throw new Error(`${manifestPath} has no "key". The bridge derives the extension id from it to authenticate the extension.`);
  }
  return `chrome-extension://${extensionIdFromKey(manifest.key)}`;
}

export async function loadOrCreateToken(): Promise<string> {
  await mkdir(path.dirname(TOKEN_PATH), { recursive: true, mode: 0o700 });
  try {
    await createToken();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }

  const info = await stat(TOKEN_PATH);
  if ((info.mode & 0o077) !== 0) {
    throw new Error(`${TOKEN_PATH} is accessible to other users. Run: chmod 600 ${TOKEN_PATH}`);
  }
  const token = (await readFile(TOKEN_PATH, 'utf8')).trim();
  if (token.length < 32) throw new Error(`${TOKEN_PATH} is truncated. Delete it and restart the bridge.`);
  return token;
}

export async function bridgeAuthHeaders(): Promise<Record<string, string>> {
  return { Authorization: `Bearer ${await loadOrCreateToken()}` };
}

// Written to a temporary file and hard-linked into place so a concurrent reader never sees a partial token.
async function createToken(): Promise<void> {
  const temporary = `${TOKEN_PATH}.${randomUUID()}`;
  await writeFile(temporary, `${randomBytes(32).toString('base64url')}\n`, { mode: 0o600, flag: 'wx' });
  try {
    await link(temporary, TOKEN_PATH);
  } finally {
    await unlink(temporary);
  }
}

function constantTimeEqual(left: string, right: string): boolean {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}
