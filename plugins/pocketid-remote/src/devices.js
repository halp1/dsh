/**
 * Paired native devices. A device holds a random token, and the store keeps only
 * its SHA-256, so the file never contains a usable credential. A device expires
 * after `maxIdleMs` without use.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

const FILE_VERSION = 1;
const TOUCH_PERSIST_MS = 60 * 60 * 1000;

export const TOKEN_PREFIX = 'dshd_';

const hashToken = (token) => createHash('sha256').update(token).digest('base64url');

const usable = (record) => typeof record?.id === 'string' && typeof record.lastSeenAt === 'number' && Array.isArray(record.scopes);

/**
 * @param {{ file?: string, maxIdleMs: number, now?: () => number, onRemoved?: (id: string) => void }} options -
 *   `file` persists devices across restarts. `onRemoved` runs once per device that was revoked or expired.
 */
export function createDeviceStore({ file, maxIdleMs, now = Date.now, onRemoved = () => {} }) {
  /** @type {Map<string, { id: string, name: string, sub: string, scopes: string[], createdAt: number, lastSeenAt: number }>} */
  const devices = new Map();
  /** When each device's `lastSeenAt` last reached the file. */
  const savedAt = new Map();

  const expired = (record) => now() - record.lastSeenAt >= maxIdleMs;

  if (file !== undefined) {
    let parsed;
    try {
      parsed = JSON.parse(readFileSync(file, 'utf8'));
    } catch (error) {
      if (error.code !== 'ENOENT') throw new Error(`pocketid-remote: unreadable device store ${file}: ${error.message}`);
    }
    if (parsed?.version === FILE_VERSION && parsed.devices !== null && typeof parsed.devices === 'object') {
      for (const [hash, record] of Object.entries(parsed.devices)) if (usable(record)) devices.set(hash, record);
    }
  }

  const persist = () => {
    for (const [hash, record] of devices) savedAt.set(hash, record.lastSeenAt);
    if (file === undefined) return;
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify({ version: FILE_VERSION, devices: Object.fromEntries(devices) }), { mode: 0o600 });
    renameSync(tmp, file);
  };

  const drop = (hash) => {
    devices.delete(hash);
    savedAt.delete(hash);
  };

  const prune = () => {
    const removed = [...devices].filter(([, record]) => expired(record));
    if (removed.length === 0) return;
    for (const [hash] of removed) drop(hash);
    persist();
    for (const [, record] of removed) onRemoved(record.id);
  };
  // Nothing is pruned while loading, because no one could be told about it yet.
  for (const [hash, record] of devices) savedAt.set(hash, record.lastSeenAt);

  return {
    /** @returns {{ token: string, id: string, scopes: string[] }} the only copy of the token. */
    create({ sub, name, scopes }) {
      prune();
      const token = `${TOKEN_PREFIX}${randomBytes(32).toString('base64url')}`;
      const at = now();
      const record = { id: randomUUID(), name, sub, scopes: [...scopes], createdAt: at, lastSeenAt: at };
      devices.set(hashToken(token), record);
      persist();
      return { token, id: record.id, scopes: [...scopes] };
    },
    /** @returns the live device for a token, marking it as used, or undefined. */
    lookup(token) {
      if (typeof token !== 'string' || !token.startsWith(TOKEN_PREFIX)) return undefined;
      const hash = hashToken(token);
      const record = devices.get(hash);
      if (record === undefined) return undefined;
      if (expired(record)) {
        prune();
        return undefined;
      }
      record.lastSeenAt = now();
      if (record.lastSeenAt - (savedAt.get(hash) ?? 0) >= TOUCH_PERSIST_MS) persist();
      return record;
    },
    /** @returns live devices, most recently used first. */
    list() {
      prune();
      return [...devices.values()].map((record) => ({ ...record })).sort((a, b) => b.lastSeenAt - a.lastSeenAt);
    },
    /** @returns {boolean} whether a device had this id. */
    revoke(id) {
      const entry = [...devices].find(([, record]) => record.id === id);
      if (entry === undefined) return false;
      drop(entry[0]);
      persist();
      onRemoved(id);
      return true;
    },
    revokeAll() {
      const ids = [...devices.values()].map((record) => record.id);
      devices.clear();
      savedAt.clear();
      persist();
      for (const id of ids) onRemoved(id);
    },
    /** Remove every expired device. */
    prune,
  };
}
