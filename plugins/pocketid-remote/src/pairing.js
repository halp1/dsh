/**
 * Pairing and managing native devices. A signed-in browser approves a device on
 * a consent page, the app receives a one-time code through its URL scheme, and
 * the code plus the PKCE verifier buys a long-lived token with fixed scopes.
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { escapeHtml, formPage, plainPage } from './pages.js';

const CODE_TTL_MS = 2 * 60 * 1000;
const NONCE_TTL_MS = 10 * 60 * 1000;
const MAX_PENDING = 64;
const MAX_BODY_BYTES = 4096;
const MAX_NAME = 80;

/** What each scope lets a device do, as the consent page states it. */
const SCOPE_LABELS = {
  status: 'See sessions and transcripts, and manage notifications',
  approve: 'Answer approvals and questions, and stop or pause agents',
  prompt: 'Send prompts that run on this computer',
};
export const SCOPES = Object.keys(SCOPE_LABELS);

/** Every request a device token may make. Anything else is refused. */
const SCOPED_ROUTES = new Map([
  ['GET /notify/state', 'status'],
  ['GET /notify/app/summary', 'status'],
  ['GET /notify/app/transcript', 'status'],
  ['POST /notify/subscribe', 'status'],
  ['POST /notify/unsubscribe', 'status'],
  ['POST /notify/test', 'status'],
  ['POST /notify/settings', 'status'],
  ['POST /notify/app/answer', 'approve'],
  ['POST /notify/app/stop', 'approve'],
  ['POST /notify/app/pause', 'approve'],
  ['POST /notify/app/prompt', 'prompt'],
]);

/** Whether `device` may send `req`. Matches the raw path, which is what gets forwarded. */
export function deviceMay(device, req) {
  const scope = SCOPED_ROUTES.get(`${req.method} ${String(req.url).split('?', 1)[0]}`);
  return scope !== undefined && device.scopes.includes(scope);
}

/** @returns {string | undefined} the token of a device `Authorization` header. Other schemes and tokens are not ours. */
export function bearerToken(req) {
  return /^Bearer +(dshd_.*)$/i.exec(req.headers.authorization ?? '')?.[1];
}

export function sendJson(res, status, payload) {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(payload));
}

/** Single-use random keys in memory, bounded in number and lifetime. */
function createTickets(ttlMs, now) {
  const entries = new Map();
  return {
    issue(value) {
      for (const [key, entry] of entries) if (entry.expiresAt <= now()) entries.delete(key);
      while (entries.size >= MAX_PENDING) entries.delete(entries.keys().next().value);
      const key = randomBytes(32).toString('base64url');
      entries.set(key, { value, expiresAt: now() + ttlMs });
      return key;
    },
    take(key) {
      const entry = entries.get(key);
      entries.delete(key);
      return entry !== undefined && entry.expiresAt > now() ? entry.value : undefined;
    },
    clear() {
      entries.clear();
    },
  };
}

/** @returns {Promise<string | undefined>} the body when it has `type` and fits the limit. */
async function readBody(req, type) {
  if (String(req.headers['content-type'] ?? '').split(';', 1)[0].trim().toLowerCase() !== type) return undefined;
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size <= MAX_BODY_BYTES) chunks.push(chunk);
  }
  return size <= MAX_BODY_BYTES ? Buffer.concat(chunks).toString('utf8') : undefined;
}

function parsePairing(params) {
  const challenge = params.get('challenge') ?? '';
  const state = params.get('state') ?? '';
  const rawName = params.get('name') ?? '';
  // Control and formatting characters could disguise the name on the consent page.
  const name = rawName.replace(/\p{C}/gu, '').replace(/\s+/g, ' ').trim();
  if (!/^[A-Za-z0-9_-]{43}$/.test(challenge) || !/^[A-Za-z0-9_-]{1,128}$/.test(state)) return undefined;
  if (name === '' || rawName.length > MAX_NAME) return undefined;
  return { challenge, state, name };
}

function verifierMatches(verifier, challenge) {
  if (typeof verifier !== 'string' || !/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) return false;
  return timingSafeEqual(createHash('sha256').update(verifier).digest(), Buffer.from(challenge, 'base64url'));
}

const formatDate = (ms) => new Date(ms).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

/**
 * @param {{
 *   publicOrigin: string,
 *   sessionOf: (req: import('node:http').IncomingMessage) => { sub: string, name: string } | undefined,
 *   devices: ReturnType<import('./devices.js').createDeviceStore>,
 *   scheme: string,
 *   now?: () => number,
 *   logger: { info(...a: unknown[]): void },
 * }} options - `scheme` is the URL scheme that opens the app.
 */
export function createPairing({ publicOrigin, sessionOf, devices, scheme, now = Date.now, logger }) {
  const nonces = createTickets(NONCE_TTL_MS, now);
  const codes = createTickets(CODE_TTL_MS, now);

  const ownOrigin = (req, required) => {
    const site = req.headers['sec-fetch-site'];
    if (site !== undefined && site !== 'same-origin' && site !== 'none') return false;
    return req.headers.origin === publicOrigin || (!required && req.headers.origin === undefined);
  };
  const signIn = (res, url) => {
    res.writeHead(302, {
      location: `/auth/login?return=${encodeURIComponent(`${url.pathname}${url.search}`)}`,
      'cache-control': 'no-store',
    });
    res.end();
  };
  const redirect = (res, location) => {
    res.writeHead(303, { location, 'cache-control': 'no-store' });
    res.end();
  };

  /** Read a form this session was served. Answers the request itself and returns undefined when refused. */
  const takeForm = async (req, res, purpose) => {
    const session = sessionOf(req);
    if (session === undefined) return void plainPage(res, 401, 'Sign in first', '/auth/login', 'Sign in');
    if (!ownOrigin(req, true)) return void plainPage(res, 403, 'Forbidden', '/', 'Back');
    const form = new URLSearchParams(await readBody(req, 'application/x-www-form-urlencoded') ?? '');
    const ticket = nonces.take(form.get('nonce'));
    if (ticket === undefined || ticket.session !== session || ticket.purpose !== purpose) {
      return void plainPage(res, 400, 'This page expired', '/', 'Back');
    }
    return { session, form, ticket };
  };

  const consent = (req, res, url) => {
    const pairing = parsePairing(url.searchParams);
    if (pairing === undefined) return plainPage(res, 400, 'Invalid pairing request', '/', 'Back');
    const session = sessionOf(req);
    if (session === undefined) return signIn(res, url);
    const nonce = nonces.issue({ purpose: 'pair', session, pairing });
    return formPage(res, 'Pair device', [
      `<h1>Pair ${escapeHtml(pairing.name)}?</h1>`,
      `<p class="muted">${escapeHtml(session.name || session.sub)}</p>`,
      `<ul>${SCOPES.map((scope) => `<li>${escapeHtml(SCOPE_LABELS[scope])}</li>`).join('')}</ul>`,
      `<form class="actions" method="post" action="/auth/device"><input type="hidden" name="nonce" value="${nonce}">`,
      `<button class="primary">Pair</button><a href="${scheme}:/pair?error=access_denied&amp;state=${pairing.state}">Cancel</a></form>`,
    ].join(''), { redirectScheme: scheme });
  };

  const approve = async (req, res) => {
    const accepted = await takeForm(req, res, 'pair');
    if (accepted === undefined) return;
    const { challenge, state, name } = accepted.ticket.pairing;
    const code = codes.issue({ challenge, name, sub: accepted.session.sub });
    redirect(res, `${scheme}:/pair?code=${code}&state=${state}`);
  };

  const exchange = async (req, res) => {
    if (!ownOrigin(req, false)) return sendJson(res, 403, { error: 'forbidden' });
    let body;
    try {
      body = JSON.parse(await readBody(req, 'application/json') ?? '');
    } catch {
      return sendJson(res, 400, { error: 'invalid_request' });
    }
    const grant = codes.take(body?.code);
    if (grant === undefined || !verifierMatches(body.verifier, grant.challenge)) return sendJson(res, 400, { error: 'invalid_grant' });
    const created = devices.create({ sub: grant.sub, name: grant.name, scopes: SCOPES });
    logger.info(`pocketid-remote: paired device "${grant.name}"`);
    return sendJson(res, 200, created);
  };

  const revokeSelf = (req, res) => {
    if (!ownOrigin(req, false)) return sendJson(res, 403, { error: 'forbidden' });
    const device = devices.lookup(bearerToken(req));
    if (device === undefined) return sendJson(res, 401, { error: 'device-unknown' });
    devices.revoke(device.id);
    res.writeHead(204, { 'cache-control': 'no-store' });
    return res.end();
  };

  const manage = (req, res, url) => {
    const session = sessionOf(req);
    if (session === undefined) return signIn(res, url);
    const listed = devices.list();
    const nonce = nonces.issue({ purpose: 'revoke', session });
    const rows = listed.map((device) => [
      '<form class="row" method="post" action="/auth/devices">',
      `<div>${escapeHtml(device.name)}<p class="muted">Last used ${formatDate(device.lastSeenAt)}</p></div>`,
      `<input type="hidden" name="nonce" value="${nonce}"><input type="hidden" name="id" value="${escapeHtml(device.id)}">`,
      `<button aria-label="Revoke ${escapeHtml(device.name)}">Revoke</button></form>`,
    ].join(''));
    return formPage(res, 'Paired devices', `<h1>Paired devices</h1>${rows.join('') || '<p class="muted">None</p>'}<a href="/">Back</a>`);
  };

  const revokeListed = async (req, res) => {
    const accepted = await takeForm(req, res, 'revoke');
    if (accepted === undefined) return;
    devices.revoke(accepted.form.get('id'));
    redirect(res, '/auth/devices');
  };

  const routes = {
    '/auth/device': { GET: consent, POST: approve },
    '/auth/device/token': { POST: exchange },
    '/auth/device/revoke': { POST: revokeSelf },
    '/auth/devices': { GET: manage, POST: revokeListed },
  };

  return {
    /** @returns {Promise<boolean>} whether the path belongs to pairing and was answered. */
    async handle(req, res, url) {
      if (!Object.hasOwn(routes, url.pathname)) return false;
      const methods = routes[url.pathname];
      if (Object.hasOwn(methods, req.method)) {
        await methods[req.method](req, res, url);
      } else {
        res.writeHead(405, { allow: Object.keys(methods).join(', ') });
        res.end();
      }
      return true;
    },
    /** Forget every unfinished pairing and served form. */
    clear() {
      nonces.clear();
      codes.clear();
    },
  };
}
