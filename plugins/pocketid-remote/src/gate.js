/**
 * The public-facing listener. Every request must name the public host; signed-in
 * requests are re-issued to the loopback DSH listener with the gate's own DSH
 * browser cookie, and everything else is sent through the OIDC sign-in.
 */
import { request as httpRequest } from 'node:http';

export const SESSION_COOKIE = '__Host-dsh-remote';
export const LOGIN_COOKIE = '__Host-dsh-oidc';

const MANIFEST_PATH = '/manifest.webmanifest';

/**
 * Files browsers fetch without cookies or after the session expired (install
 * manifest, icons, and dsh-plugin-notify's service worker and badge, which
 * must keep updating and rendering while signed out).
 */
const PUBLIC_PATHS = new Set([
  MANIFEST_PATH,
  '/apple-touch-icon.png',
  '/icon-192.png',
  '/icon-512.png',
  '/icon-maskable-512.png',
  '/favicon.svg',
  '/favicon-dark.svg',
  '/notify-sw.js',
  '/notify/badge.png',
]);

const HOP_BY_HOP = new Set([
  'connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'proxy-connection',
  'te', 'trailer', 'transfer-encoding', 'upgrade',
]);

const STRIPPED_REQUEST_HEADERS = new Set([
  'host', 'cookie', 'origin', 'referer', 'forwarded', 'x-real-ip', 'true-client-ip', 'cdn-loop',
]);

const HOST_MODE_SCRIPT = '<script>window.__DSH_TRANSPORT__=Object.assign(window.__DSH_TRANSPORT__||{},{ownsHost:true})</script>';

/** @returns {Map<string, string>} cookie name to value; the first occurrence wins. */
export function parseCookies(header) {
  const cookies = new Map();
  if (typeof header !== 'string') return cookies;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const name = part.slice(0, eq).trim();
    if (!cookies.has(name)) cookies.set(name, part.slice(eq + 1).trim());
  }
  return cookies;
}

const cookieLine = (name, value, maxAgeSeconds, sameSite = 'Lax') =>
  `${name}=${value}; Path=/; Max-Age=${Math.max(0, Math.floor(maxAgeSeconds))}; HttpOnly; Secure; SameSite=${sameSite}`;

/** Insert the host-mode transport hook ahead of every other head script. */
export function injectHostMode(html) {
  const head = /<head(?:\s[^>]*)?>/i.exec(html);
  if (head === null) return `${HOST_MODE_SCRIPT}${html}`;
  const at = head.index + head[0].length;
  return `${html.slice(0, at)}${HOST_MODE_SCRIPT}${html.slice(at)}`;
}

/** Paint the installed app's system bars and launch screen with `color`. Malformed bodies pass through. */
export function recolorManifest(text, color) {
  let manifest;
  try {
    manifest = JSON.parse(text);
  } catch {
    return text;
  }
  if (typeof manifest !== 'object' || manifest === null || Array.isArray(manifest)) return text;
  return JSON.stringify({ ...manifest, theme_color: color, background_color: color }, null, 2);
}

function isNavigation(req) {
  const mode = req.headers['sec-fetch-mode'];
  if (typeof mode === 'string') return mode === 'navigate';
  return (req.method === 'GET' || req.method === 'HEAD') && String(req.headers.accept ?? '').includes('text/html');
}

/** A page load of the app itself, the only request another site or app may start. */
function isAppLaunch(req) {
  return (req.method === 'GET' || req.method === 'HEAD') && isNavigation(req)
    && new URL(req.url ?? '/', 'http://gate').pathname === '/';
}

function plainPage(res, status, title, linkHref, linkText) {
  const body = `<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title>`
    + '<body style="font:16px/1.5 system-ui,sans-serif;margin:0;min-height:100dvh;display:grid;place-content:center;gap:12px;text-align:center">'
    + `<h1 style="font-size:20px;margin:0">${title}</h1><a href="${linkHref}">${linkText}</a></body>`;
  res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
  res.end(body);
}

/**
 * @param {{
 *   publicUrl: string,
 *   upstream: () => string,
 *   sessions: ReturnType<import('./sessions.js').createSessionStore>,
 *   oidc: ReturnType<import('./oidc.js').createOidc>,
 *   innerAuth: ReturnType<import('./inner-auth.js').createInnerAuth>,
 *   hostMode: boolean,
 *   manifestColor?: string,
 *   sessionMaxAgeMs: number,
 *   logger?: { info(...a: unknown[]): void, warn(...a: unknown[]): void },
 * }} options
 */
export function createGate({ publicUrl, upstream, sessions, oidc, innerAuth, hostMode, manifestColor, sessionMaxAgeMs, logger = console }) {
  const publicOrigin = new URL(publicUrl).origin;
  const publicHost = new URL(publicUrl).host.toLowerCase();

  const hostMatches = (req) => String(req.headers.host ?? '').toLowerCase() === publicHost;

  /** Origin must be ours when present; cross-site non-navigations never pass. */
  const originAllowed = (req, { navigation }) => {
    const origin = req.headers.origin;
    if (origin !== undefined && origin !== 'null' && origin !== publicOrigin) return false;
    if (origin === 'null') return false;
    if (req.headers['sec-fetch-site'] === 'cross-site' && !(navigation && (req.method === 'GET' || req.method === 'HEAD'))) return false;
    return true;
  };

  const sessionOf = (req) => sessions.lookup(parseCookies(req.headers.cookie).get(SESSION_COOKIE));

  const upstreamHeaders = async (req) => {
    const target = new URL(upstream());
    const connectionTokens = new Set(String(req.headers.connection ?? '').toLowerCase().split(',').map((t) => t.trim()).filter(Boolean));
    const headers = {};
    for (const [name, value] of Object.entries(req.headers)) {
      if (value === undefined) continue;
      if (STRIPPED_REQUEST_HEADERS.has(name) || HOP_BY_HOP.has(name) || connectionTokens.has(name)) continue;
      if (name.startsWith('x-forwarded-') || name.startsWith('cf-')) continue;
      headers[name] = value;
    }
    const passthrough = [...parseCookies(req.headers.cookie)]
      .filter(([name]) => name !== SESSION_COOKIE && name !== LOGIN_COOKIE && !name.startsWith('dsh-auth-'))
      .map(([name, value]) => `${name}=${value}`);
    headers.cookie = [...passthrough, await innerAuth.cookie()].join('; ');
    headers.host = target.host;
    if (req.headers.origin !== undefined) headers.origin = target.origin;
    // DSH refuses every cross-site request, including a launch from another app or a link.
    if (isAppLaunch(req)) delete headers['sec-fetch-site'];
    return { target, headers };
  };

  const forward = async (req, res, { retried = false } = {}) => {
    const { target, headers } = await upstreamHeaders(req);
    const wantsHtml = isNavigation(req) || String(req.headers.accept ?? '').includes('text/html');
    const manifest = manifestColor !== undefined && new URL(req.url ?? '/', publicOrigin).pathname === MANIFEST_PATH;
    if ((hostMode && wantsHtml) || manifest) headers['accept-encoding'] = 'identity';
    const bodyless = req.method === 'GET' || req.method === 'HEAD';

    await new Promise((resolve) => {
      const outgoing = httpRequest({
        protocol: target.protocol,
        hostname: target.hostname,
        port: target.port,
        method: req.method,
        path: req.url,
        headers,
      }, (upstreamRes) => {
        if (upstreamRes.statusCode === 401 && !retried) {
          innerAuth.invalidate();
          if (bodyless) {
            upstreamRes.resume();
            forward(req, res, { retried: true }).then(resolve, (error) => {
              logger.warn('pocketid-remote: retry failed', error);
              if (!res.headersSent) res.writeHead(502);
              res.end();
              resolve();
            });
            return;
          }
        }
        const responseHeaders = { ...upstreamRes.headers };
        for (const name of Object.keys(responseHeaders)) if (HOP_BY_HOP.has(name)) delete responseHeaders[name];
        const cookies = upstreamRes.headers['set-cookie'];
        if (cookies !== undefined) {
          const kept = cookies.filter((line) => !line.trimStart().startsWith('dsh-auth-'));
          if (kept.length > 0) responseHeaders['set-cookie'] = kept;
          else delete responseHeaders['set-cookie'];
        }
        const html = String(upstreamRes.headers['content-type'] ?? '').startsWith('text/html');
        const encoded = (upstreamRes.headers['content-encoding'] ?? 'identity') !== 'identity';
        const rewrite = manifest ? (text) => recolorManifest(text, manifestColor)
          : hostMode && html ? injectHostMode
            : undefined;
        if (rewrite !== undefined && !encoded && upstreamRes.statusCode === 200 && req.method === 'GET') {
          const chunks = [];
          upstreamRes.on('data', (chunk) => chunks.push(chunk));
          upstreamRes.on('end', () => {
            const body = Buffer.from(rewrite(Buffer.concat(chunks).toString('utf8')), 'utf8');
            delete responseHeaders['content-length'];
            delete responseHeaders.etag;
            res.writeHead(200, { ...responseHeaders, 'content-length': body.length, 'cache-control': 'no-store' });
            res.end(body);
            resolve();
          });
          upstreamRes.on('error', () => { res.destroy(); resolve(); });
          return;
        }
        res.writeHead(upstreamRes.statusCode ?? 502, responseHeaders);
        upstreamRes.pipe(res);
        upstreamRes.on('end', resolve);
        upstreamRes.on('error', () => { res.destroy(); resolve(); });
      });
      outgoing.on('error', (error) => {
        logger.warn('pocketid-remote: upstream request failed', error.message);
        if (!res.headersSent) {
          res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' });
          res.end('DSH is not reachable\n');
        } else {
          res.destroy();
        }
        resolve();
      });
      res.on('close', () => { if (!res.writableFinished) outgoing.destroy(); });
      if (bodyless) outgoing.end();
      else req.pipe(outgoing);
    });
  };

  const handleAuth = async (req, res, url) => {
    if (url.pathname === '/auth/login') {
      if (req.method !== 'GET') return plainPage(res, 405, 'Method not allowed', '/', 'Back');
      const { url: authorizeUrl, state } = await oidc.startLogin(url.searchParams.get('return') ?? '/');
      res.writeHead(302, {
        location: authorizeUrl,
        'cache-control': 'no-store',
        'set-cookie': cookieLine(LOGIN_COOKIE, state, 600),
      });
      return res.end();
    }
    if (url.pathname === '/auth/callback') {
      const callbackUrl = new URL(`${url.pathname}${url.search}`, publicOrigin);
      const result = await oidc.finishLogin(callbackUrl, parseCookies(req.headers.cookie).get(LOGIN_COOKIE));
      const clearLogin = cookieLine(LOGIN_COOKIE, '', 0);
      if (!result.ok) {
        logger.warn(`pocketid-remote: sign-in refused (${result.reason})`);
        res.setHeader('set-cookie', clearLogin);
        return result.reason === 'not-in-group'
          ? plainPage(res, 403, 'This account cannot use DSH', '/auth/logout', 'Sign out')
          : plainPage(res, 400, 'Sign-in failed', '/auth/login', 'Try again');
      }
      const session = sessions.create({ sub: result.sub, name: result.name, userAgent: String(req.headers['user-agent'] ?? '') });
      logger.info(`pocketid-remote: ${result.name} signed in`);
      res.writeHead(303, {
        location: result.returnTo,
        'cache-control': 'no-store',
        'set-cookie': [clearLogin, cookieLine(SESSION_COOKIE, session.id, sessionMaxAgeMs / 1000)],
      });
      return res.end();
    }
    if (url.pathname === '/auth/logout') {
      if (req.headers['sec-fetch-site'] === 'cross-site') return plainPage(res, 403, 'Forbidden', '/', 'Back');
      if (url.searchParams.get('all') === '1') {
        if (sessionOf(req) === undefined) return plainPage(res, 401, 'Sign in first', '/auth/login', 'Sign in');
        sessions.revokeAll();
        logger.info('pocketid-remote: every session revoked');
      } else {
        sessions.revoke(parseCookies(req.headers.cookie).get(SESSION_COOKIE));
      }
      res.writeHead(303, {
        location: await oidc.logoutUrl(),
        'cache-control': 'no-store',
        'set-cookie': cookieLine(SESSION_COOKIE, '', 0),
      });
      return res.end();
    }
    return plainPage(res, 404, 'Not found', '/', 'Back');
  };

  return {
    async handleRequest(req, res) {
      if (!hostMatches(req)) {
        res.writeHead(421, { 'content-type': 'text/plain; charset=utf-8' });
        return res.end('misdirected request\n');
      }
      const url = new URL(req.url ?? '/', publicOrigin);
      const navigation = isNavigation(req);
      if (url.pathname.startsWith('/auth/')) return handleAuth(req, res, url);
      if (!originAllowed(req, { navigation })) {
        res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' });
        return res.end('forbidden\n');
      }
      if (sessionOf(req) === undefined && !PUBLIC_PATHS.has(url.pathname)) {
        if (navigation) {
          res.writeHead(302, {
            location: `/auth/login?return=${encodeURIComponent(`${url.pathname}${url.search}`)}`,
            'cache-control': 'no-store',
          });
          return res.end();
        }
        res.writeHead(401, { 'content-type': 'application/json', 'cache-control': 'no-store' });
        return res.end('{"error":"signin-required"}');
      }
      return forward(req, res);
    },

    async handleUpgrade(req, socket, head) {
      const refuse = (status, text) => {
        socket.end(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
      };
      if (!hostMatches(req)) return refuse(421, 'Misdirected Request');
      if (req.headers.origin !== publicOrigin) return refuse(403, 'Forbidden');
      if (sessionOf(req) === undefined) return refuse(401, 'Unauthorized');
      const { target, headers } = await upstreamHeaders(req);
      headers.connection = 'Upgrade';
      headers.upgrade = req.headers.upgrade;
      const outgoing = httpRequest({
        protocol: target.protocol,
        hostname: target.hostname,
        port: target.port,
        method: req.method,
        path: req.url,
        headers,
      });
      outgoing.on('upgrade', (upstreamRes, upstreamSocket, upstreamHead) => {
        const lines = [`HTTP/1.1 ${upstreamRes.statusCode} ${upstreamRes.statusMessage}`];
        for (let i = 0; i < upstreamRes.rawHeaders.length; i += 2) {
          const name = upstreamRes.rawHeaders[i];
          if (name.toLowerCase() === 'set-cookie' && upstreamRes.rawHeaders[i + 1].trimStart().startsWith('dsh-auth-')) continue;
          lines.push(`${name}: ${upstreamRes.rawHeaders[i + 1]}`);
        }
        socket.write(`${lines.join('\r\n')}\r\n\r\n`);
        if (upstreamHead.length > 0) socket.write(upstreamHead);
        if (head.length > 0) upstreamSocket.write(head);
        upstreamSocket.pipe(socket).pipe(upstreamSocket);
        const close = () => { socket.destroy(); upstreamSocket.destroy(); };
        socket.on('error', close);
        socket.on('close', close);
        upstreamSocket.on('error', close);
        upstreamSocket.on('close', close);
      });
      outgoing.on('response', (upstreamRes) => {
        if (upstreamRes.statusCode === 401) innerAuth.invalidate();
        upstreamRes.resume();
        refuse(upstreamRes.statusCode ?? 502, upstreamRes.statusMessage ?? 'Bad Gateway');
      });
      outgoing.on('error', () => refuse(502, 'Bad Gateway'));
      socket.on('error', () => outgoing.destroy());
      outgoing.end();
    },
  };
}
