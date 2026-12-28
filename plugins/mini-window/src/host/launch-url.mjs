const WAIT_MS = 10_000
const POLL_MS = 100

/**
 * The launch URL whose token DSH exchanges for a browser cookie. DSH 0.3 moved
 * it from the Connection service to the plugins answering `webserver/entry-url`,
 * which can still be loading when the companion starts.
 */
export async function launchUrl(ctx, connection, base, waitMs = WAIT_MS) {
  if (typeof connection.authenticatedUrl === 'function') return connection.authenticatedUrl(base)
  for (const deadline = Date.now() + waitMs; ;) {
    const entries = []
    ctx.emit(ctx.get('webServer'), 'webserver/entry-url', base, entries)
    const entry = entries.find(({ url }) => new URL(url).origin === new URL(base).origin && new URL(url).searchParams.has('token'))
    if (entry) return entry.url
    if (Date.now() >= deadline) throw new Error('DSH published no launch URL for the mini window.')
    await new Promise(resolve => setTimeout(resolve, POLL_MS))
  }
}
