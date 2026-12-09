/**
 * Authorization-code sign-in against the configured OIDC issuer (Pocket ID):
 * PKCE, state bound to the starting browser by a short-lived cookie, nonce,
 * ID-token validation, and a group allowlist.
 */
import * as client from 'openid-client';

const LOGIN_TTL_MS = 10 * 60 * 1000;
const MAX_PENDING_LOGINS = 64;

/** @returns {string} `value` when it is a same-origin path, otherwise `/`. */
export function safeReturnPath(value) {
  if (typeof value !== 'string' || !value.startsWith('/') || value.startsWith('//') || value.startsWith('/\\')) return '/';
  try {
    const url = new URL(value, 'https://gate.invalid');
    return url.origin === 'https://gate.invalid' ? `${url.pathname}${url.search}${url.hash}` : '/';
  } catch {
    return '/';
  }
}

/**
 * @param {{
 *   issuer: string, clientId: string, clientSecret: () => string, redirectUri: string,
 *   postLogoutRedirectUri: string, allowedGroups: string[],
 *   discover?: (issuer: URL, clientId: string, auth: client.ClientAuth) => Promise<client.Configuration>,
 *   now?: () => number,
 * }} options
 */
export function createOidc({
  issuer, clientId, clientSecret, redirectUri, postLogoutRedirectUri, allowedGroups,
  discover = (url, id, auth) => client.discovery(url, id, undefined, auth),
  now = Date.now,
}) {
  /** @type {Map<string, { verifier: string, nonce: string, returnTo: string, createdAt: number }>} */
  const pending = new Map();
  let configuration;

  const config = async () => {
    configuration ??= discover(new URL(issuer), clientId, client.ClientSecretBasic(clientSecret()))
      .catch((error) => {
        configuration = undefined;
        throw error;
      });
    return configuration;
  };

  const sweep = () => {
    const at = now();
    for (const [state, entry] of pending) if (at - entry.createdAt > LOGIN_TTL_MS) pending.delete(state);
    while (pending.size >= MAX_PENDING_LOGINS) pending.delete(pending.keys().next().value);
  };

  return {
    /** @returns {Promise<{ url: string, state: string }>} the authorization redirect and its state. */
    async startLogin(returnTo) {
      const cfg = await config();
      sweep();
      const verifier = client.randomPKCECodeVerifier();
      const state = client.randomState();
      const nonce = client.randomNonce();
      pending.set(state, { verifier, nonce, returnTo: safeReturnPath(returnTo), createdAt: now() });
      const url = client.buildAuthorizationUrl(cfg, {
        redirect_uri: redirectUri,
        scope: 'openid profile email groups',
        code_challenge: await client.calculatePKCECodeChallenge(verifier),
        code_challenge_method: 'S256',
        state,
        nonce,
      });
      return { url: url.href, state };
    },

    /**
     * Complete a callback whose query matches a login this browser started.
     * @param {URL} callbackUrl - the full callback URL as the browser requested it.
     * @param {string | undefined} boundState - the state from the browser's login cookie.
     * @returns {Promise<{ ok: true, sub: string, name: string, returnTo: string } | { ok: false, reason: string }>}
     */
    async finishLogin(callbackUrl, boundState) {
      const state = callbackUrl.searchParams.get('state');
      if (state === null || boundState === undefined || state !== boundState) return { ok: false, reason: 'state-mismatch' };
      const entry = pending.get(state);
      pending.delete(state);
      if (entry === undefined || now() - entry.createdAt > LOGIN_TTL_MS) return { ok: false, reason: 'login-expired' };
      if (callbackUrl.searchParams.has('error')) return { ok: false, reason: `issuer-error:${callbackUrl.searchParams.get('error')}` };
      const cfg = await config();
      let tokens;
      try {
        tokens = await client.authorizationCodeGrant(cfg, callbackUrl, {
          pkceCodeVerifier: entry.verifier,
          expectedState: state,
          expectedNonce: entry.nonce,
          idTokenExpected: true,
        });
      } catch (error) {
        return { ok: false, reason: `token-rejected:${error.code ?? error.message}` };
      }
      const claims = tokens.claims();
      let groups = claims.groups;
      if (!Array.isArray(groups)) {
        const info = await client.fetchUserInfo(cfg, tokens.access_token, claims.sub);
        groups = Array.isArray(info.groups) ? info.groups : [];
      }
      if (!groups.some((group) => allowedGroups.includes(group))) return { ok: false, reason: 'not-in-group' };
      const name = [claims.preferred_username, claims.name, claims.email].find((v) => typeof v === 'string') ?? claims.sub;
      return { ok: true, sub: claims.sub, name, returnTo: entry.returnTo };
    },

    /** @returns {Promise<string>} the issuer's end-session URL, or the post-logout page when it has none. */
    async logoutUrl() {
      try {
        const cfg = await config();
        return client.buildEndSessionUrl(cfg, { client_id: clientId, post_logout_redirect_uri: postLogoutRedirectUri }).href;
      } catch {
        return postLogoutRedirectUri;
      }
    },
  };
}
