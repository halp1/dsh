/**
 * dsh-plugin-pocketid-remote: remote access to the DSH web GUI behind an OIDC
 * sign-in. A dedicated loopback listener (the tunnel target) admits only
 * signed-in browsers and re-issues their requests to the DSH listener with a
 * DSH browser cookie the plugin mints for itself. The DSH listener, its printed
 * token URL, and local access are left untouched.
 */
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createGate } from './gate.js';
import { createInnerAuth } from './inner-auth.js';
import { mobileRows } from './mobile.js';
import { createOidc } from './oidc.js';
import { createSessionStore } from './sessions.js';

export const name = 'pocketid-remote';
export const inject = ['webServer', 'connection'];

const DAY_MS = 24 * 60 * 60 * 1000;

const DEFAULTS = {
  listen: { host: '127.0.0.1', port: 3081 },
  issuer: 'https://auth.haelp.dev',
  clientId: 'dsh',
  clientSecretKeychain: 'dsh-remote-pocketid',
  allowedGroups: ['admins'],
  sessionDays: 30,
  hostMode: true,
  mobile: true,
  manifestColor: '#151517',
};

/** Validate the row config, filling defaults. Throws on anything unusable. */
export function resolveConfig(config = {}) {
  const merged = { ...DEFAULTS, ...config, listen: { ...DEFAULTS.listen, ...config.listen } };
  const fail = (message) => { throw new Error(`pocketid-remote: ${message}`); };
  let publicUrl;
  try {
    publicUrl = new URL(merged.publicUrl);
  } catch {
    fail('publicUrl must be an absolute https URL');
  }
  if (publicUrl.protocol !== 'https:') fail('publicUrl must use https (session cookies are Secure)');
  if (publicUrl.pathname !== '/' || publicUrl.search !== '' || publicUrl.hash !== '') fail('publicUrl must be an origin without a path');
  if (!/^https:\/\//.test(String(merged.issuer))) fail('issuer must be an https URL');
  if (typeof merged.clientId !== 'string' || merged.clientId === '') fail('clientId is required');
  if (merged.clientSecret === undefined && (typeof merged.clientSecretKeychain !== 'string' || merged.clientSecretKeychain === '')) {
    fail('set clientSecretKeychain or clientSecret');
  }
  if (!Array.isArray(merged.allowedGroups) || merged.allowedGroups.length === 0 || !merged.allowedGroups.every((g) => typeof g === 'string' && g !== '')) {
    fail('allowedGroups must list at least one group');
  }
  if (!Number.isInteger(merged.listen.port) || merged.listen.port < 1 || merged.listen.port > 65535) fail('listen.port must be a TCP port');
  if (!(Number.isFinite(merged.sessionDays) && merged.sessionDays > 0 && merged.sessionDays <= 365)) fail('sessionDays must be between 0 and 365');
  for (const key of ['hostMode', 'mobile']) if (typeof merged[key] !== 'boolean') fail(`${key} must be true or false`);
  if (merged.manifestColor !== false && !/^#[0-9a-f]{6}$/i.test(String(merged.manifestColor))) fail('manifestColor must be a #rrggbb color or false');
  return { ...merged, publicUrl: publicUrl.origin };
}

function keychainSecret(service) {
  try {
    return execFileSync('/usr/bin/security', ['find-generic-password', '-s', service, '-w'], { encoding: 'utf8' }).trim();
  } catch {
    throw new Error(`pocketid-remote: no Keychain entry "${service}" for the OIDC client secret`);
  }
}

function dshHome() {
  const configured = process.env.DSH_HOME?.trim();
  return configured ? configured : join(homedir(), '.dsh');
}

export function apply(ctx, rawConfig) {
  const config = resolveConfig(rawConfig);
  const logger = ctx.logger ?? console;

  if (config.mobile) {
    const rows = mobileRows();
    ctx.on('webserver/index-inject', (table) => { table.push(...rows); });
  }

  let secret = config.clientSecret;
  const clientSecret = () => (secret ??= keychainSecret(config.clientSecretKeychain));
  clientSecret();

  const sessions = createSessionStore({
    file: join(dshHome(), 'pocketid-remote', 'sessions.json'),
    maxAgeMs: config.sessionDays * DAY_MS,
  });
  const upstream = () => ctx.webServer.getOrigin();
  const gate = createGate({
    publicUrl: config.publicUrl,
    upstream,
    sessions,
    oidc: createOidc({
      issuer: config.issuer,
      clientId: config.clientId,
      clientSecret,
      redirectUri: `${config.publicUrl}/auth/callback`,
      postLogoutRedirectUri: `${config.publicUrl}/`,
      allowedGroups: config.allowedGroups,
    }),
    innerAuth: createInnerAuth({ origin: upstream, authenticatedUrl: (base) => ctx.connection.authenticatedUrl(base) }),
    hostMode: config.hostMode,
    manifestColor: config.manifestColor === false ? undefined : config.manifestColor,
    sessionMaxAgeMs: config.sessionDays * DAY_MS,
    logger,
  });

  ctx.effect(async () => {
    const sockets = new Set();
    const server = createServer((req, res) => {
      gate.handleRequest(req, res).catch((error) => {
        logger.warn('pocketid-remote: request failed', error);
        if (!res.headersSent) res.writeHead(500);
        res.end();
      });
    });
    server.on('connection', (socket) => {
      sockets.add(socket);
      socket.once('close', () => sockets.delete(socket));
    });
    server.on('upgrade', (req, socket, head) => {
      sockets.add(socket);
      socket.once('close', () => sockets.delete(socket));
      gate.handleUpgrade(req, socket, head).catch((error) => {
        logger.warn('pocketid-remote: upgrade failed', error);
        socket.destroy();
      });
    });
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(config.listen.port, config.listen.host, () => {
        server.off('error', reject);
        resolve();
      });
    });
    console.log(`pocketid-remote: ${config.publicUrl} (sign in with ${config.issuer}) via ${config.listen.host}:${config.listen.port}`);
    return async () => {
      const closed = new Promise((resolve) => server.close(() => resolve()));
      server.closeAllConnections();
      for (const socket of sockets) socket.destroy();
      await closed;
    };
  }, 'pocketid-remote: gate listener');
}
