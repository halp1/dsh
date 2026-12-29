import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, request } from 'node:http';
import { connect } from 'node:net';
import * as client from 'openid-client';
import { createDeviceStore } from '../src/devices.js';
import { createGate, LOGIN_COOKIE, parseCookies, SESSION_COOKIE } from '../src/gate.js';
import { createInnerAuth } from '../src/inner-auth.js';
import { createOidc, safeReturnPath } from '../src/oidc.js';
import { createSessionStore } from '../src/sessions.js';
import { startFakeIssuer } from './fake-issuer.js';

const PUBLIC = 'https://dsh.example.test';
const HOST = 'dsh.example.test';
const DSH_COOKIE = 'dsh-auth-abc';

let issuer;
let upstream;
let gateServer;
let gatePort;
let sessions;
const seen = [];
const warnings = [];

/** Stub DSH: a token exchange that mints the cookie, an index, an API, and a WebSocket echo. */
function startUpstream() {
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://upstream');
    seen.push({ path: url.pathname, headers: req.headers });
    if (req.headers['sec-fetch-site'] === 'cross-site') {
      res.writeHead(403);
      return res.end('forbidden');
    }
    if (url.searchParams.get('token') === 'launch') {
      res.writeHead(303, { location: './', 'set-cookie': `${DSH_COOKIE}=good; Path=/; Max-Age=2592000; HttpOnly` });
      return res.end();
    }
    if (!String(req.headers.cookie ?? '').includes(`${DSH_COOKIE}=good`)) {
      res.writeHead(401);
      return res.end('unauthorized');
    }
    if (url.pathname === '/') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'set-cookie': [`${DSH_COOKIE}=leak; Path=/`, 'other=1; Path=/'] });
      return res.end('<!doctype html><html><head><meta charset="utf-8"><script src="app.js"></script></head><body></body></html>');
    }
    if (url.pathname === '/manifest.webmanifest') {
      res.writeHead(200, { 'content-type': 'application/manifest+json' });
      return res.end(JSON.stringify({ name: 'DSH', theme_color: '#ffffff', background_color: '#ffffff' }));
    }
    if (url.pathname === '/api/echo') {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ body }));
      });
      return;
    }
    res.writeHead(404);
    res.end();
  });
  server.on('upgrade', (req, socket) => {
    seen.push({ path: req.url, headers: req.headers, upgrade: true });
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n');
    socket.pipe(socket);
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

/** One HTTP exchange with the gate, as a browser on the public host would send it. */
function send(path, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port: gatePort, path, method, headers: { host: HOST, ...headers } }, (res) => {
      let text = '';
      res.on('data', (c) => { text += c; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

const setCookieValue = (res, name) => {
  for (const line of res.headers['set-cookie'] ?? []) {
    const [pair] = line.split(';');
    const [key, value] = pair.split('=');
    if (key === name) return value;
  }
  return undefined;
};

/** Walk the full sign-in: login, issuer approval, callback. */
async function signIn({ returnTo = '/', overrides } = {}) {
  const login = await send(`/auth/login?return=${encodeURIComponent(returnTo)}`, { headers: { 'sec-fetch-mode': 'navigate' } });
  assert.equal(login.status, 302);
  const bound = setCookieValue(login, LOGIN_COOKIE);
  const { code, state, redirectUri } = issuer.authorize(login.headers.location, overrides);
  assert.equal(redirectUri, `${PUBLIC}/auth/callback`);
  const callback = await send(`/auth/callback?code=${code}&state=${state}&iss=${encodeURIComponent(issuer.issuer)}`, {
    headers: { cookie: `${LOGIN_COOKIE}=${bound}`, 'sec-fetch-mode': 'navigate' },
  });
  return { callback, session: setCookieValue(callback, SESSION_COOKIE) };
}

before(async () => {
  issuer = await startFakeIssuer({ clientId: 'dsh', clientSecret: 's3cret' });
  upstream = await startUpstream();
  const upstreamOrigin = `http://127.0.0.1:${upstream.address().port}`;
  sessions = createSessionStore({ maxAgeMs: 60_000 });
  const gate = createGate({
    publicUrl: PUBLIC,
    upstream: () => upstreamOrigin,
    sessions,
    oidc: createOidc({
      issuer: issuer.issuer,
      clientId: 'dsh',
      clientSecret: () => 's3cret',
      redirectUri: `${PUBLIC}/auth/callback`,
      postLogoutRedirectUri: `${PUBLIC}/`,
      allowedGroups: ['admins'],
      discover: (url, id, auth) => client.discovery(url, id, undefined, auth, { execute: [client.allowInsecureRequests] }),
    }),
    innerAuth: createInnerAuth({ origin: () => upstreamOrigin, authenticatedUrl: (base) => `${base}?token=launch` }),
    devices: createDeviceStore({ maxIdleMs: 60_000 }),
    androidApp: { package: 'dev.haelp.dsh', sha256: [] },
    hostMode: true,
    manifestColor: '#151517',
    sessionMaxAgeMs: 60_000,
    logger: { info() {}, warn: (message) => { warnings.push(String(message)); } },
  });
  gateServer = createServer((req, res) => { void gate.handleRequest(req, res); });
  gateServer.on('upgrade', (req, socket, head) => { void gate.handleUpgrade(req, socket, head); });
  await new Promise((resolve) => gateServer.listen(0, '127.0.0.1', resolve));
  gatePort = gateServer.address().port;
});

after(async () => {
  gateServer.closeAllConnections();
  upstream.closeAllConnections();
  await Promise.all([
    new Promise((r) => gateServer.close(r)),
    new Promise((r) => upstream.close(r)),
    issuer.close(),
  ]);
});

test('unauthenticated requests never reach DSH', async () => {
  const before = seen.length;
  const cases = [
    ['/', { host: 'evil.test', 'sec-fetch-mode': 'navigate' }, 421],
    ['/', { 'sec-fetch-mode': 'navigate' }, 302],
    ['/api/echo', { 'sec-fetch-mode': 'cors' }, 401],
    ['/api/echo', { cookie: `${SESSION_COOKIE}=forged`, 'sec-fetch-mode': 'cors' }, 401],
    ['/api/echo', { cookie: `${DSH_COOKIE}=good`, 'sec-fetch-mode': 'cors' }, 401],
  ];
  for (const [path, headers, status] of cases) {
    const res = await send(path, { headers });
    assert.equal(res.status, status, `${path} ${JSON.stringify(headers)}`);
  }
  const redirect = await send('/sessions/abc?x=1', { headers: { 'sec-fetch-mode': 'navigate' } });
  assert.equal(redirect.headers.location, `/auth/login?return=${encodeURIComponent('/sessions/abc?x=1')}`);
  assert.equal(seen.length, before, 'no request was forwarded');
});

test('sign-in is refused for a forged state, a wrong nonce, or a user outside the allowed groups', async () => {
  const login = await send('/auth/login', { headers: { 'sec-fetch-mode': 'navigate' } });
  const { code, state } = issuer.authorize(login.headers.location);
  const unbound = await send(`/auth/callback?code=${code}&state=${state}`, { headers: { cookie: `${LOGIN_COOKIE}=other` } });
  assert.equal(unbound.status, 400);
  assert.equal(setCookieValue(unbound, SESSION_COOKIE), undefined);

  const wrongNonce = await signIn({ overrides: { nonce: 'attacker' } });
  assert.equal(wrongNonce.callback.status, 400);
  assert.equal(wrongNonce.session, undefined);

  const expired = await signIn({ overrides: { exp: Math.floor(Date.now() / 1000) - 600, iat: Math.floor(Date.now() / 1000) - 900 } });
  assert.equal(expired.callback.status, 400);

  const outsider = await signIn({ overrides: { groups: ['guests'] } });
  assert.equal(outsider.callback.status, 403);
  assert.equal(outsider.session, undefined);

  const reasons = warnings.map((w) => /refused \((.*?)[:)]/.exec(w)?.[1]);
  assert.deepEqual(reasons, ['state-mismatch', 'token-rejected', 'token-rejected', 'not-in-group']);
  assert.equal(issuer.state.tokenRequests, 3, 'a forged state is refused before any token exchange');
});

test('a signed-in browser reaches DSH with the gate cookie, host mode, and no DSH credential leak', async () => {
  const { callback, session } = await signIn({ returnTo: '/sessions/42' });
  assert.equal(callback.status, 303);
  assert.equal(callback.headers.location, '/sessions/42');
  assert.match(callback.headers['set-cookie'].join('\n'), /__Host-dsh-remote=[^;]+; Path=\/; Max-Age=60; HttpOnly; Secure; SameSite=Lax/);

  const cookie = `${SESSION_COOKIE}=${session}; theme=dark`;
  const index = await send('/', { headers: { cookie, 'sec-fetch-mode': 'navigate', 'accept-encoding': 'gzip', 'x-forwarded-for': '1.2.3.4', 'cf-connecting-ip': '1.2.3.4' } });
  assert.equal(index.status, 200);
  assert.match(index.text, /<head><script>window\.__DSH_TRANSPORT__=.*ownsHost:true.*<\/script><meta charset/);
  assert.deepEqual(index.headers['set-cookie'], ['other=1; Path=/'], 'DSH auth cookies never reach the browser');

  const forwarded = seen.at(-1).headers;
  assert.equal(forwarded.host, `127.0.0.1:${upstream.address().port}`);
  assert.equal(forwarded.cookie, `theme=dark; ${DSH_COOKIE}=good`);
  assert.equal(forwarded['x-forwarded-for'], undefined);
  assert.equal(forwarded['cf-connecting-ip'], undefined);
  assert.equal(forwarded['accept-encoding'], 'identity');

  const api = await send('/api/echo', { method: 'POST', body: 'hello', headers: { cookie, origin: PUBLIC, 'content-type': 'text/plain' } });
  assert.equal(api.status, 200);
  assert.deepEqual(JSON.parse(api.text), { body: 'hello' });
  assert.equal(seen.at(-1).headers.origin, `http://127.0.0.1:${upstream.address().port}`);

  const crossOrigin = await send('/api/echo', { method: 'POST', body: 'x', headers: { cookie, origin: 'https://evil.test' } });
  assert.equal(crossOrigin.status, 403);
  const crossSite = await send('/api/echo', { method: 'POST', body: 'x', headers: { cookie, 'sec-fetch-site': 'cross-site' } });
  assert.equal(crossSite.status, 403);
});

test('a cross-site launch opens the app page and nothing else', async () => {
  const { session } = await signIn();
  const launch = { cookie: `${SESSION_COOKIE}=${session}`, 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate' };
  for (const [path, method, status] of [
    ['/', 'GET', 200],
    ['/?session=42', 'GET', 200],
    ['/', 'POST', 403],
    ['/api/echo', 'GET', 403],
  ]) {
    assert.equal((await send(path, { method, headers: launch })).status, status, `${method} ${path}`);
  }
});

test('the install manifest is public and paints the system bars with the dark base', async () => {
  const res = await send('/manifest.webmanifest', { headers: { 'accept-encoding': 'gzip' } });
  assert.equal(res.status, 200);
  assert.deepEqual(JSON.parse(res.text), { name: 'DSH', theme_color: '#151517', background_color: '#151517' });
  assert.equal(seen.at(-1).headers['accept-encoding'], 'identity');
});

test('the notification service worker and badge are reachable without a session', async () => {
  for (const path of ['/notify-sw.js', '/notify/badge.png']) {
    await send(path);
    assert.equal(seen.at(-1).path, path, `${path} is forwarded`);
  }
});

test('WebSocket upgrades require a session and the public origin', async () => {
  const { session } = await signIn();
  const upgrade = (headers) => new Promise((resolve) => {
    const socket = connect(gatePort, '127.0.0.1');
    let data = '';
    socket.on('data', (chunk) => {
      data += chunk;
      if (data.includes('\r\n\r\n')) {
        if (data.startsWith('HTTP/1.1 101')) socket.write('ping');
        if (data.endsWith('ping') || !data.startsWith('HTTP/1.1 101')) {
          socket.destroy();
          resolve(data);
        }
      }
    });
    socket.on('close', () => resolve(data));
    const lines = Object.entries({ host: HOST, connection: 'Upgrade', upgrade: 'websocket', ...headers }).map(([k, v]) => `${k}: ${v}`);
    socket.write(`GET /api/remote.mux HTTP/1.1\r\n${lines.join('\r\n')}\r\n\r\n`);
  });
  assert.match(await upgrade({ origin: PUBLIC }), /^HTTP\/1\.1 401/);
  assert.match(await upgrade({ origin: 'https://evil.test', cookie: `${SESSION_COOKIE}=${session}` }), /^HTTP\/1\.1 403/);
  const ok = await upgrade({ origin: PUBLIC, cookie: `${SESSION_COOKIE}=${session}` });
  assert.match(ok, /^HTTP\/1\.1 101/);
  assert.ok(ok.endsWith('ping'), 'bytes flow both ways');
  const forwarded = seen.findLast((entry) => entry.upgrade).headers;
  assert.equal(forwarded.cookie, `${DSH_COOKIE}=good`);
});

test('sign-out revokes the session', async () => {
  const { session } = await signIn();
  const cookie = `${SESSION_COOKIE}=${session}`;
  const out = await send('/auth/logout', { headers: { cookie } });
  assert.equal(out.status, 303);
  assert.ok(out.headers.location.startsWith(`${issuer.issuer}/end-session`));
  assert.equal((await send('/api/echo', { headers: { cookie } })).status, 401);
  assert.equal((await send('/auth/logout', { headers: { cookie, 'sec-fetch-site': 'cross-site' } })).status, 403);
});

test('return paths stay on this origin', () => {
  const cases = [
    ['/sessions/1?x=2#y', '/sessions/1?x=2#y'],
    ['//evil.test/', '/'],
    ['/\\evil.test', '/'],
    ['https://evil.test/', '/'],
    ['javascript:alert(1)', '/'],
    [undefined, '/'],
  ];
  for (const [input, expected] of cases) assert.equal(safeReturnPath(input), expected, String(input));
  assert.deepEqual([...parseCookies('a=1; b=2; a=3')], [['a', '1'], ['b', '2']]);
});
