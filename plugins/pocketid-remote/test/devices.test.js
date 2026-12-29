import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, statSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDeviceStore } from '../src/devices.js';
import { createGate, SESSION_COOKIE } from '../src/gate.js';
import { resolveConfig } from '../src/index.js';
import { createSessionStore } from '../src/sessions.js';

const HOST = 'dsh.example.test';
const PUBLIC = `https://${HOST}`;
const FINGERPRINT = Array(32).fill('AB').join(':');

let h;

const listen = (server) => new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));

beforeEach(async () => {
  const state = { clock: 1_000_000, seen: [], revoked: [], upstreamStatus: 200 };
  const now = () => state.clock;
  const upstream = createServer((req, res) => {
    state.seen.push({ path: req.url, headers: req.headers });
    res.writeHead(state.upstreamStatus);
    res.end('{}');
  });
  const upstreamPort = await listen(upstream);
  const sessions = createSessionStore({ maxAgeMs: 1e9, now });
  const gate = createGate({
    publicUrl: PUBLIC,
    upstream: () => `http://127.0.0.1:${upstreamPort}`,
    sessions,
    oidc: { logoutUrl: async () => `${PUBLIC}/` },
    innerAuth: { cookie: async () => 'dsh-auth-abc=good', invalidate() {} },
    devices: createDeviceStore({ maxIdleMs: 1e9, now, onRemoved: (id) => state.revoked.push(id) }),
    androidApp: { package: 'dev.haelp.dsh', sha256: [FINGERPRINT] },
    hostMode: true,
    sessionMaxAgeMs: 1e9,
    now,
    logger: { info() {}, warn() {} },
  });
  const server = createServer((req, res) => { void gate.handleRequest(req, res); });
  server.on('upgrade', (req, socket, head) => { void gate.handleUpgrade(req, socket, head); });
  const port = await listen(server);
  const signIn = () => `${SESSION_COOKIE}=${sessions.create({ sub: 'u1', name: 'halp' }).id}`;
  h = Object.assign(state, { port, signIn, cookie: signIn(), servers: [server, upstream] });
});

afterEach(async () => {
  for (const server of h.servers) {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

function send(path, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port: h.port, path, method, headers: { host: HOST, ...headers } }, (res) => {
      let text = '';
      res.on('data', (chunk) => { text += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

const pkce = () => {
  const verifier = randomBytes(32).toString('base64url');
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
};
const deviceUrl = (challenge, name = 'Pixel 10') => `/auth/device?${new URLSearchParams({ challenge, state: 'st_1', name })}`;
const nonceOf = (page) => /name="nonce" value="([^"]+)"/.exec(page.text)[1];
const submit = (path, fields, { cookie = h.cookie, origin = PUBLIC } = {}) => send(path, {
  method: 'POST',
  headers: { cookie, 'content-type': 'application/x-www-form-urlencoded', ...(origin ? { origin } : {}) },
  body: new URLSearchParams(fields).toString(),
});
const exchange = (code, verifier) => send('/auth/device/token', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ code, verifier }),
});
const bearer = (token, extra = {}) => ({ headers: { authorization: `Bearer ${token}`, ...extra } });

async function approve(challenge) {
  const page = await send(deviceUrl(challenge), { headers: { cookie: h.cookie } });
  const approved = await submit('/auth/device', { nonce: nonceOf(page) });
  assert.equal(approved.status, 303);
  const location = /^dev\.haelp\.dsh:\/pair\?code=([\w-]{43})&state=st_1$/.exec(approved.headers.location);
  assert.ok(location, approved.headers.location);
  return location[1];
}

async function pair() {
  const { verifier, challenge } = pkce();
  const res = await exchange(await approve(challenge), verifier);
  assert.equal(res.status, 200);
  return JSON.parse(res.text);
}

test('a paired device reaches only its scoped paths, without its token or any cookie', async () => {
  const device = await pair();
  assert.match(device.token, /^dshd_[\w-]{43}$/);
  assert.deepEqual(device.scopes, ['status', 'approve', 'prompt']);

  const ok = await send('/notify/app/summary?limit=5', bearer(device.token, { cookie: `${h.cookie}; theme=dark`, 'x-dsh-device': 'forged' }));
  assert.equal(ok.status, 200);
  const forwarded = h.seen.at(-1);
  assert.equal(forwarded.path, '/notify/app/summary?limit=5');
  assert.equal(forwarded.headers.authorization, undefined);
  assert.equal(forwarded.headers.cookie, 'dsh-auth-abc=good');
  assert.equal(forwarded.headers['x-dsh-device'], device.id);
  assert.equal((await send('/notify/app/prompt', { method: 'POST', ...bearer(device.token), body: '{}' })).status, 200);

  const forwardedCount = h.seen.length;
  for (const [path, method, token, extra, status] of [
    ['/', 'GET', device.token, {}, 403],
    ['/api/echo', 'POST', device.token, {}, 403],
    ['/notify/app/answer', 'GET', device.token, {}, 403],
    ['/notify/app/../state', 'GET', device.token, {}, 403],
    ['/notify/state', 'GET', device.token, { origin: 'https://evil.test' }, 403],
    ['/notify/state', 'GET', 'dshd_unknown', { cookie: h.cookie }, 401],
    ['/auth/devices', 'GET', device.token, { cookie: h.cookie }, 403],
  ]) {
    assert.equal((await send(path, { method, ...bearer(token, extra) })).status, status, `${method} ${path}`);
  }
  assert.equal(h.seen.length, forwardedCount, 'refused requests never reach DSH');

  await send('/api/echo', { headers: { cookie: h.cookie, 'x-dsh-device': device.id } });
  assert.equal(h.seen.at(-1).headers['x-dsh-device'], undefined, 'a browser cannot pose as a device');

  h.upstreamStatus = 401;
  assert.equal((await send('/notify/app/stop', { method: 'POST', ...bearer(device.token), body: '{}' })).status, 503);
});

test('a device token never opens a WebSocket, even beside a valid session', async () => {
  const { token } = await pair();
  const reply = await new Promise((resolve) => {
    const socket = connect(h.port, '127.0.0.1', () => {
      socket.write(`GET /api/remote.mux HTTP/1.1\r\nHost: ${HOST}\r\nOrigin: ${PUBLIC}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nCookie: ${h.cookie}\r\nAuthorization: Bearer ${token}\r\n\r\n`);
    });
    socket.once('data', (chunk) => { socket.destroy(); resolve(String(chunk)); });
  });
  assert.match(reply, /^HTTP\/1\.1 401/);
});

test('a pairing code works once, briefly, and only with its verifier', async () => {
  const { verifier, challenge } = pkce();
  const guessed = await approve(challenge);
  assert.equal((await exchange(guessed, pkce().verifier)).status, 400);
  assert.equal((await exchange(guessed, verifier)).status, 400, 'a wrong verifier burns the code');

  const used = await approve(challenge);
  assert.equal((await exchange(used, verifier)).status, 200);
  assert.equal((await exchange(used, verifier)).status, 400);

  const late = await approve(challenge);
  h.clock += 2 * 60 * 1000;
  assert.equal((await exchange(late, verifier)).status, 400);
});

test('approval needs a sign-in, our origin, and an unused nonce from the same session', async () => {
  const { challenge } = pkce();
  const signedOut = await send(deviceUrl(challenge));
  assert.equal(signedOut.status, 302);
  assert.equal(signedOut.headers.location, `/auth/login?return=${encodeURIComponent(deviceUrl(challenge))}`);
  assert.equal((await send(deviceUrl('short'), { headers: { cookie: h.cookie } })).status, 400);

  const nonce = nonceOf(await send(deviceUrl(challenge), { headers: { cookie: h.cookie } }));
  assert.equal((await submit('/auth/device', { nonce }, { origin: 'https://evil.test' })).status, 403);
  assert.equal((await submit('/auth/device', { nonce }, { origin: null })).status, 403);
  assert.equal((await submit('/auth/device', { nonce: 'forged' })).status, 400);
  assert.equal((await submit('/auth/devices', { nonce, id: 'x' })).status, 400, 'a pairing nonce cannot revoke');
  const other = nonceOf(await send(deviceUrl(challenge), { headers: { cookie: h.cookie } }));
  assert.equal((await submit('/auth/device', { nonce: other }, { cookie: h.signIn() })).status, 400);
});

test('the consent page escapes the device name and allows only the app redirect', async () => {
  const page = await send(deviceUrl(pkce().challenge, '<img src=x onerror="a">\u202e'), { headers: { cookie: h.cookie } });
  assert.equal(page.status, 200);
  assert.ok(page.text.includes('Pair &lt;img src=x onerror=&quot;a&quot;&gt;?'));
  assert.ok(!page.text.includes('<img'));
  assert.match(page.headers['content-security-policy'], /default-src 'none'.*frame-ancestors 'none'; form-action 'self' dev\.haelp\.dsh:$/);
});

test('devices are revoked by themselves, from the list, and by signing out everywhere', async () => {
  const [self, listed, last] = [await pair(), await pair(), await pair()];
  const status = async ({ token }) => (await send('/notify/state', bearer(token))).status;

  assert.equal((await send('/auth/device/revoke', { method: 'POST', ...bearer(self.token) })).status, 204);
  assert.deepEqual([await status(self), await status(listed)], [401, 200]);

  const page = await send('/auth/devices', { headers: { cookie: h.cookie } });
  assert.ok(page.text.includes(listed.id) && !page.text.includes(self.id));
  assert.equal((await submit('/auth/devices', { nonce: nonceOf(page), id: listed.id })).status, 303);
  assert.deepEqual([await status(listed), await status(last)], [401, 200]);

  await send('/auth/logout?all=1', { headers: { cookie: h.cookie } });
  assert.equal(await status(last), 401);
  assert.deepEqual(h.revoked, [self.id, listed.id, last.id]);
});

test('the store keeps hashes, expires idle devices, and throttles writes for use', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'pocketid-devices-')), 'devices.json');
  const HOUR = 60 * 60 * 1000;
  let clock = HOUR;
  const removed = [];
  const open = () => createDeviceStore({ file, maxIdleMs: 10 * HOUR, now: () => clock, onRemoved: (gone) => removed.push(gone) });
  const savedUse = () => Object.values(JSON.parse(readFileSync(file, 'utf8')).devices)[0].lastSeenAt;
  const store = open();
  const { token, id } = store.create({ sub: 'u1', name: 'Pixel', scopes: ['status'] });
  assert.ok(!readFileSync(file, 'utf8').includes(token));
  assert.equal(statSync(file).mode & 0o777, 0o600);

  clock += HOUR - 1;
  assert.equal(store.lookup(token).id, id);
  assert.equal(savedUse(), HOUR);
  clock += 1;
  store.lookup(token);
  assert.equal(savedUse(), 2 * HOUR);

  clock += 9 * HOUR;
  assert.equal(open().lookup(token).id, id, 'use extends the lifetime across a restart');
  clock += 10 * HOUR;
  const reopened = open();
  assert.deepEqual(removed, [], 'expiry found while loading is reported later, once listeners exist');
  reopened.prune();
  assert.deepEqual(removed, [id]);
  assert.equal(reopened.lookup(token), undefined);
  assert.equal(open().list().length, 0);
});

test('asset links are public and app config is validated', async () => {
  const links = await send('/.well-known/assetlinks.json');
  assert.equal(links.status, 200);
  assert.deepEqual(JSON.parse(links.text)[0].target, {
    namespace: 'android_app',
    package_name: 'dev.haelp.dsh',
    sha256_cert_fingerprints: [FINGERPRINT],
  });

  const config = (extra) => () => resolveConfig({ publicUrl: PUBLIC, ...extra });
  assert.deepEqual(config({ androidApp: { sha256: [FINGERPRINT] } })().androidApp, { package: 'dev.haelp.dsh', sha256: [FINGERPRINT] });
  assert.throws(config({ androidApp: { sha256: [FINGERPRINT.toLowerCase()] } }), /sha256/);
  assert.throws(config({ androidApp: { package: 'javascript' } }), /package/);
  assert.throws(config({ deviceDays: 0 }), /deviceDays/);
});
