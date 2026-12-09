import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSessionStore } from '../src/sessions.js';

test('sessions expire, revoke, persist only hashes, and prune on load', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'pocketid-sessions-')), 'nested', 'sessions.json');
  let clock = 1_000;
  const now = () => clock;
  const store = createSessionStore({ file, maxAgeMs: 100, now });

  const a = store.create({ sub: 'u1', name: 'halp', userAgent: 'phone' });
  const b = store.create({ sub: 'u1', name: 'halp' });
  assert.equal(store.lookup(a.id).sub, 'u1');
  assert.equal(store.lookup('not-a-session'), undefined);
  assert.equal(store.lookup(undefined), undefined);

  const raw = readFileSync(file, 'utf8');
  assert.ok(!raw.includes(a.id) && !raw.includes(b.id), 'the store must never contain a usable session id');
  assert.equal(statSync(file).mode & 0o777, 0o600);

  store.revoke(a.id);
  assert.equal(store.lookup(a.id), undefined);
  assert.equal(createSessionStore({ file, maxAgeMs: 100, now }).lookup(b.id).name, 'halp', 'sessions survive a restart');

  clock += 50;
  const c = store.create({ sub: 'u2' });
  clock += 60;
  assert.equal(store.lookup(b.id), undefined, 'b is past its absolute expiry');
  const reloaded = createSessionStore({ file, maxAgeMs: 100, now });
  assert.equal(reloaded.size, 1, 'expired entries are pruned on load');
  assert.equal(reloaded.lookup(c.id).sub, 'u2');

  reloaded.revokeAll();
  assert.equal(createSessionStore({ file, maxAgeMs: 100, now }).lookup(c.id), undefined);
});
