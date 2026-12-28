/**
 * dsh-plugin-notify, node half.
 *
 * Watches for approvals, questions, plan reviews, and finished turns, and
 * pushes them to every subscribed browser through Web Push. The mode decides
 * when: `off` never, `always` every time, `auto` only while the Mac lid is
 * closed or the screen is locked. Entering that state sends one catch-up
 * notification for anything already waiting.
 *
 * Routes, all behind the `connection` Host/Origin fence and browser login
 * except the two static files a service worker fetches:
 *
 * | Route | Purpose |
 * | --- | --- |
 * | `GET /notify/state` | mode, toggles, presence, VAPID key, devices |
 * | `POST /notify/settings` | `{ mode?, events? }` |
 * | `POST /notify/subscribe` | `{ subscription, label }` |
 * | `POST /notify/unsubscribe` | `{ id }` or `{ endpoint }` |
 * | `POST /notify/test` | `{ id? }`, ignores the mode |
 * | `GET /notify-sw.js` | the service worker, public |
 * | `GET /notify/badge.png` | the status bar badge, public |
 * @module dsh-plugin-notify
 */
import type { Context } from '@deepseek-ai/cordis'
import { readFileSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import webpush from 'web-push'
import { installObservers, type SessionLike } from './events.ts'
import { catchUp, createDeduper, isAway, shouldSend, toPayload, type NotifyEvent, type Payload } from './policy.ts'
import { createPresenceMonitor, readPresence } from './presence.ts'
import { createSender, type PushTransport } from './sender.ts'
import { createStore, dshHome, parseSubscription, type Store } from './store.ts'

export { catchUp, createDeduper, isAway, shouldSend, toPayload } from './policy.ts'
export { createPresenceMonitor, parseClamshell, parseConsoleLock, readPresence } from './presence.ts'
export { endOutcome, installObservers, questionKind } from './events.ts'
export { createStore, mergeSettings, parseSubscription } from './store.ts'
export { createSender } from './sender.ts'

/** Stable Cordis plugin name. */
export const name = 'notify'

export const inject = ['webServer', 'connection']

export const PATHS = {
  state: '/notify/state',
  settings: '/notify/settings',
  subscribe: '/notify/subscribe',
  unsubscribe: '/notify/unsubscribe',
  test: '/notify/test',
  worker: '/notify-sw.js',
  badge: '/notify/badge.png',
} as const

const PACKAGE_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const MAX_BODY_BYTES = 16 * 1024

export interface Config {
  readonly contact: string
  readonly presencePollMs: number
  readonly interactionGraceMs: number
  readonly completionDebounceMs: number
  readonly dedupeMs: number
  readonly catchUpWindowMs: number
}

const DEFAULTS: Config = {
  contact: 'mailto:admin@haelp.dev',
  presencePollMs: 3000,
  interactionGraceMs: 2000,
  completionDebounceMs: 3000,
  dedupeMs: 10_000,
  catchUpWindowMs: 120_000,
}

const LIMITS: Record<Exclude<keyof Config, 'contact'>, [number, number]> = {
  presencePollMs: [500, 60_000],
  interactionGraceMs: [0, 600_000],
  completionDebounceMs: [0, 600_000],
  dedupeMs: [0, 3_600_000],
  catchUpWindowMs: [0, 86_400_000],
}

/** Validate and default the plugin config. */
export function resolveConfig(raw: unknown = {}): Config {
  if (raw === null || typeof raw !== 'object') throw new Error('notify: config must be an object')
  const input = raw as Record<string, unknown>
  const config: Record<string, unknown> = { ...DEFAULTS }
  if (input.contact !== undefined) {
    if (typeof input.contact !== 'string' || !/^(mailto:|https:\/\/)/.test(input.contact)) {
      throw new Error('notify: contact must be a mailto: or https:// URL')
    }
    config.contact = input.contact
  }
  for (const [key, [min, max]] of Object.entries(LIMITS)) {
    const value = input[key]
    if (value === undefined) continue
    if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
      throw new Error(`notify: ${key} must be a number between ${min} and ${max}`)
    }
    config[key] = value
  }
  return Object.freeze(config as unknown as Config)
}

interface Peer { principal: { kind: string } }

interface Route {
  kind: 'exact'
  path: string
  /** DSH 0.3 and later require a login unless a route opts out. */
  auth?: 'anonymous'
  handler: (req: IncomingMessage, res: ServerResponse, peer?: Peer) => Promise<void>
}

interface Services {
  webServer: { register(route: Route): () => void }
  connection: { admit(req: IncomingMessage): { rejection: number } | { peer: Peer } }
  get(name: string): unknown
  logger(name: string): { info(...args: unknown[]): void, warn(...args: unknown[]): void }
}

interface TitleService { get(session: unknown): { title?: unknown } | undefined }
interface WorkspaceRegistryLike { list(): readonly { title?: unknown, path?: unknown, sessionIds?: readonly string[] }[] }

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  res.statusCode = status
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('cache-control', 'no-store')
  res.end(JSON.stringify(payload))
}

async function readBody(req: IncomingMessage): Promise<string | null> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.byteLength
    if (size > MAX_BODY_BYTES) {
      req.resume()
      return null
    }
    chunks.push(chunk)
  }
  return Buffer.concat(chunks, size).toString('utf8')
}

/**
 * Builds the display label for a session: its title, else its workspace
 * title, else "DSH".
 */
export function labelFor(session: SessionLike, titles: TitleService | undefined, workspaces: WorkspaceRegistryLike | undefined): string {
  try {
    const title = titles?.get(session)?.title
    if (typeof title === 'string' && title.trim() !== '') return title.trim()
  } catch {
    // Title fold unavailable for this session.
  }
  try {
    const workspace = workspaces?.list().find(entry => entry.sessionIds?.includes(session.id))
    if (typeof workspace?.title === 'string' && workspace.title.trim() !== '') return workspace.title.trim()
    if (typeof workspace?.path === 'string') return basename(workspace.path)
  } catch {
    // Registry unavailable.
  }
  return 'DSH'
}

/** The dispatcher between observers, presence, and the sender. */
export function createNotifier(options: {
  store: Pick<Store, 'settings' | 'devices'>
  presence: { sample(): Promise<import('./policy.ts').Presence> }
  send: (payload: Payload) => Promise<unknown>
  dedupeMs: number
}) {
  const deduper = createDeduper(options.dedupeMs)
  return async (event: NotifyEvent): Promise<boolean> => {
    if (options.store.devices().length === 0) return false
    const { mode, events } = options.store.settings()
    const presence = mode === 'auto' ? await options.presence.sample() : undefined
    if (!shouldSend(mode, events, event.kind, () => presence!)) return false
    if (deduper.admit(event)) await options.send(toPayload(event))
    return true
  }
}

/**
 * Host plugin body.
 * @param ctx - plugin context.
 * @param rawConfig - the row's config.
 */
export function apply(ctx: Context, rawConfig?: unknown): void {
  const services = ctx as unknown as Services
  const { webServer, connection } = services
  const config = resolveConfig(rawConfig ?? {})
  const logger = services.logger('notify')
  const warn = (message: string) => logger.warn(message)

  const store = createStore({ dir: join(dshHome(), 'notify'), generateKeys: () => webpush.generateVAPIDKeys(), warn })
  const sender = createSender({
    transport: webpush as unknown as PushTransport,
    sink: store,
    vapid: store.vapid,
    subject: config.contact,
    warn,
  })
  const workerSource = readFileSync(join(PACKAGE_ROOT, 'assets', 'sw.js'))
  const badge = readFileSync(join(PACKAGE_ROOT, 'assets', 'badge.png'))

  let observers: ReturnType<typeof installObservers> | undefined
  const monitor = createPresenceMonitor({
    read: () => readPresence(),
    intervalMs: config.presencePollMs,
    wanted: () => store.settings().mode === 'auto' && store.devices().length > 0,
    onChange: (next, previous) => {
      if (isAway(next) === isAway(previous)) return
      logger.info(`notify: ${isAway(next) ? `away (${next.lidClosed ? 'lid closed' : 'screen locked'})` : 'back at the Mac'}`)
      if (!isAway(next) || store.settings().mode !== 'auto' || observers === undefined) return
      const held = observers.held(config.catchUpWindowMs)
      const payload = catchUp(held, store.settings().events)
      if (payload === undefined) return
      observers.markSent(held)
      void sender.send(payload)
    },
  })
  ctx.effect(() => {
    const off = store.onChange(() => monitor.refresh())
    monitor.refresh()
    return () => {
      off()
      monitor.dispose()
    }
  }, 'notify: presence polling')

  const dispatch = createNotifier({ store, presence: monitor, send: payload => sender.send(payload), dedupeMs: config.dedupeMs })
  ctx.effect(() => {
    observers = installObservers(ctx as never, {
      graceMs: config.interactionGraceMs,
      debounceMs: config.completionDebounceMs,
      label: session => labelFor(session, services.get('sessionTitle') as TitleService | undefined, services.get('workspaceRegistry') as WorkspaceRegistryLike | undefined),
      dispatch,
      log: warn,
    })
    return () => {
      observers?.dispose()
      observers = undefined
    }
  }, 'notify: host event observers')

  // DSH 0.3 and later admit the request before the handler and pass its Peer.
  const rejected = (req: IncomingMessage, res: ServerResponse, peer?: Peer): boolean => {
    const admission = peer === undefined ? connection.admit(req) : { peer }
    if ('peer' in admission && admission.peer.principal.kind === 'owner') return false
    res.statusCode = 'rejection' in admission ? admission.rejection : 403
    res.end()
    return true
  }
  const allowOnly = (req: IncomingMessage, res: ServerResponse, method: string): boolean => {
    if (req.method === method || (method === 'GET' && req.method === 'HEAD')) return true
    res.statusCode = 405
    res.setHeader('allow', method)
    res.end()
    return false
  }
  const jsonBody = async (req: IncomingMessage, res: ServerResponse): Promise<Record<string, unknown> | undefined> => {
    if (String(req.headers['content-type']).split(';', 1)[0]?.trim().toLowerCase() !== 'application/json') {
      sendJson(res, 415, { message: 'content-type must be application/json' })
      return undefined
    }
    const text = await readBody(req).catch(() => null)
    if (text === null) {
      sendJson(res, 400, { message: 'request body unreadable or too large' })
      return undefined
    }
    try {
      const body: unknown = JSON.parse(text)
      if (typeof body === 'object' && body !== null && !Array.isArray(body)) return body as Record<string, unknown>
    } catch {
      // Falls through to the 400 below.
    }
    sendJson(res, 400, { message: 'body must be a JSON object' })
    return undefined
  }

  const stateBody = async () => ({
    ...store.settings(),
    presence: await monitor.sample(),
    vapidPublicKey: store.vapid.publicKey,
    devices: store.deviceViews(),
  })

  const routes: Route[] = [
    {
      kind: 'exact',
      path: PATHS.state,
      handler: async (req, res, peer) => {
        if (rejected(req, res, peer) || !allowOnly(req, res, 'GET')) return
        sendJson(res, 200, await stateBody())
      },
    },
    {
      kind: 'exact',
      path: PATHS.settings,
      handler: async (req, res, peer) => {
        if (rejected(req, res, peer) || !allowOnly(req, res, 'POST')) return
        const body = await jsonBody(req, res)
        if (body === undefined) return
        const result = store.updateSettings(body)
        if (typeof result === 'string') sendJson(res, 400, { message: result })
        else sendJson(res, 200, await stateBody())
      },
    },
    {
      kind: 'exact',
      path: PATHS.subscribe,
      handler: async (req, res, peer) => {
        if (rejected(req, res, peer) || !allowOnly(req, res, 'POST')) return
        const body = await jsonBody(req, res)
        if (body === undefined) return
        const subscription = parseSubscription(body.subscription)
        if (typeof subscription === 'string') {
          sendJson(res, 400, { message: subscription })
          return
        }
        // A renewal from the service worker names the endpoint it replaces and keeps its label.
        const replaced = typeof body.replaces === 'string'
          ? store.devices().find(device => device.subscription.endpoint === body.replaces)
          : undefined
        const label = replaced?.label ?? (typeof body.label === 'string' ? body.label : '')
        if (replaced !== undefined && replaced.subscription.endpoint !== subscription.endpoint) store.remove({ id: replaced.id })
        const id = store.upsert(subscription, label)
        sendJson(res, 200, { id })
      },
    },
    {
      kind: 'exact',
      path: PATHS.unsubscribe,
      handler: async (req, res, peer) => {
        if (rejected(req, res, peer) || !allowOnly(req, res, 'POST')) return
        const body = await jsonBody(req, res)
        if (body === undefined) return
        const key = {
          ...(typeof body.id === 'string' ? { id: body.id } : {}),
          ...(typeof body.endpoint === 'string' ? { endpoint: body.endpoint } : {}),
        }
        if (key.id === undefined && key.endpoint === undefined) {
          sendJson(res, 400, { message: 'name a device by "id" or "endpoint"' })
          return
        }
        sendJson(res, 200, { removed: store.remove(key) })
      },
    },
    {
      kind: 'exact',
      path: PATHS.test,
      handler: async (req, res, peer) => {
        if (rejected(req, res, peer) || !allowOnly(req, res, 'POST')) return
        const body = await jsonBody(req, res)
        if (body === undefined) return
        const id = typeof body.id === 'string' ? body.id : undefined
        const results = await sender.send({
          title: 'DSH',
          body: 'Notifications are working.',
          tag: 'test',
          url: '/',
          kind: 'test',
        }, id)
        sendJson(res, results.length === 0 ? 404 : 200, { results })
      },
    },
    {
      kind: 'exact',
      path: PATHS.worker,
      auth: 'anonymous',
      handler: async (req, res) => {
        if (!allowOnly(req, res, 'GET')) return
        res.statusCode = 200
        res.setHeader('content-type', 'text/javascript; charset=utf-8')
        res.setHeader('cache-control', 'no-cache')
        res.setHeader('service-worker-allowed', '/')
        res.end(req.method === 'HEAD' ? undefined : workerSource)
      },
    },
    {
      kind: 'exact',
      path: PATHS.badge,
      auth: 'anonymous',
      handler: async (req, res) => {
        if (!allowOnly(req, res, 'GET')) return
        res.statusCode = 200
        res.setHeader('content-type', 'image/png')
        res.setHeader('cache-control', 'public, max-age=86400')
        res.end(req.method === 'HEAD' ? undefined : badge)
      },
    },
  ]
  for (const route of routes) ctx.effect(() => webServer.register(route), `notify: ${route.path}`)
}
