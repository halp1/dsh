/**
 * The DSH browser cookie the gate presents upstream. DSH authenticates browsers
 * with a launch token exchanged at `GET /?token=…` for a cookie bound to the
 * exact Host it was minted for. The gate runs that exchange against the loopback
 * listener itself and keeps the cookie server-side, so remote browsers never see
 * it and never need the printed URL.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

/** @returns {{ cookie: string, expiresAt: number } | undefined} the first `dsh-auth-*` cookie. */
export function parseDshCookie(setCookies, now = Date.now()) {
  for (const line of setCookies) {
    const [pair, ...attributes] = line.split(';');
    const eq = pair.indexOf('=');
    if (eq <= 0) continue;
    const name = pair.slice(0, eq).trim();
    if (!name.startsWith('dsh-auth-')) continue;
    let expiresAt = now + DAY_MS;
    for (const attribute of attributes) {
      const [key, value = ''] = attribute.split('=');
      const lower = key.trim().toLowerCase();
      if (lower === 'max-age' && Number.isFinite(Number(value))) expiresAt = now + Number(value) * 1000;
      else if (lower === 'expires' && Number.isFinite(Date.parse(value))) expiresAt = Math.min(expiresAt, Date.parse(value));
    }
    return { cookie: `${name}=${pair.slice(eq + 1).trim()}`, expiresAt };
  }
  return undefined;
}

/**
 * The launch URL whose token DSH exchanges for a browser cookie. DSH 0.3 moved
 * it from the Connection service to the plugins answering `webserver/entry-url`.
 * @returns {string}
 */
export function launchUrl(ctx, base) {
  if (typeof ctx.connection.authenticatedUrl === 'function') return ctx.connection.authenticatedUrl(base);
  const entries = [];
  ctx.emit(ctx.webServer, 'webserver/entry-url', base, entries);
  const entry = entries.find(({ url }) => new URL(url).origin === new URL(base).origin && new URL(url).searchParams.has('token'));
  if (entry === undefined) throw new Error('pocketid-remote: DSH published no launch URL');
  return entry.url;
}

/**
 * @param {{ origin: () => string, authenticatedUrl: (base: string) => string, fetch?: typeof fetch, now?: () => number }} deps
 */
export function createInnerAuth({ origin, authenticatedUrl, fetch: fetchImpl = fetch, now = Date.now }) {
  let current;
  let pending;

  const mint = async () => {
    const base = `${origin()}/`;
    const response = await fetchImpl(authenticatedUrl(base), { redirect: 'manual' });
    await response.body?.cancel();
    const parsed = parseDshCookie(response.headers.getSetCookie(), now());
    if (parsed === undefined) {
      throw new Error(`pocketid-remote: DSH did not issue a browser cookie (HTTP ${response.status})`);
    }
    return { ...parsed, origin: base };
  };

  return {
    /** @returns {Promise<string>} a `name=value` cookie valid for at least one more day. */
    async cookie() {
      if (current !== undefined && current.expiresAt - now() > DAY_MS && current.origin === `${origin()}/`) return current.cookie;
      pending ??= mint().then((minted) => {
        current = minted;
        return minted.cookie;
      }).finally(() => {
        pending = undefined;
      });
      return pending;
    },
    /** Forget the cookie after DSH rejected it, so the next request mints a fresh one. */
    invalidate() {
      current = undefined;
    },
  };
}
