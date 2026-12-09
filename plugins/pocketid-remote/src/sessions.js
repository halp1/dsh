/**
 * Signed-in browser sessions. The browser holds a random 256-bit id; the store
 * keeps only its SHA-256, so the file never contains a usable credential.
 */
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

const FILE_VERSION = 1;

const hashId = (id) => createHash('sha256').update(id).digest('base64url');

/**
 * @param {{ file?: string, maxAgeMs: number, now?: () => number }} options -
 *   `file` persists sessions across restarts; omit it to keep them in memory.
 */
export function createSessionStore({ file, maxAgeMs, now = Date.now }) {
  /** @type {Map<string, { sub: string, name: string, userAgent: string, createdAt: number, expiresAt: number }>} */
  const sessions = new Map();

  if (file !== undefined) {
    let parsed;
    try {
      parsed = JSON.parse(readFileSync(file, 'utf8'));
    } catch (error) {
      if (error.code !== 'ENOENT') throw new Error(`pocketid-remote: unreadable session store ${file}: ${error.message}`);
    }
    if (parsed?.version === FILE_VERSION && parsed.sessions !== null && typeof parsed.sessions === 'object') {
      for (const [hash, record] of Object.entries(parsed.sessions)) {
        if (typeof record?.expiresAt === 'number' && record.expiresAt > now()) sessions.set(hash, record);
      }
    }
  }

  const persist = () => {
    if (file === undefined) return;
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify({ version: FILE_VERSION, sessions: Object.fromEntries(sessions) }), { mode: 0o600 });
    renameSync(tmp, file);
  };

  const prune = () => {
    const at = now();
    let removed = false;
    for (const [hash, record] of sessions) {
      if (record.expiresAt <= at) {
        sessions.delete(hash);
        removed = true;
      }
    }
    return removed;
  };
  if (prune()) persist();

  return {
    /** @returns {{ id: string, expiresAt: number }} the browser credential and its expiry. */
    create({ sub, name = '', userAgent = '' }) {
      prune();
      const id = randomBytes(32).toString('base64url');
      const createdAt = now();
      const expiresAt = createdAt + maxAgeMs;
      sessions.set(hashId(id), { sub, name, userAgent: userAgent.slice(0, 300), createdAt, expiresAt });
      persist();
      return { id, expiresAt };
    },
    /** @returns the live session for a browser credential, or undefined. */
    lookup(id) {
      if (typeof id !== 'string' || id === '') return undefined;
      const hash = hashId(id);
      const record = sessions.get(hash);
      if (record === undefined) return undefined;
      if (record.expiresAt <= now()) {
        sessions.delete(hash);
        persist();
        return undefined;
      }
      return record;
    },
    revoke(id) {
      if (typeof id === 'string' && sessions.delete(hashId(id))) persist();
    },
    revokeAll() {
      sessions.clear();
      persist();
    },
    get size() {
      return sessions.size;
    },
  };
}
