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
 * | `/notify/app/*` | the Android app's reads and actions, see `app.ts` |
 * | `POST /notify/share` | a share that arrived before the service worker was ready |
 * | `GET /notify-sw.js` | the service worker, public |
 * | `GET /notify/badge.png` | the status bar badge, public |
 * @module dsh-plugin-notify
 */
import type { Context } from '@deepseek-ai/cordis'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import webpush from 'web-push'
import { APP_PATHS, AppError, createAppService, type AppDeps } from './app.ts'
import { installObservers, type SessionLike } from './events.ts'
import { createHeartbeat, type HeartbeatConfig } from './heartbeat.ts'
import { createInteractions } from './interactions.ts'
import { catchUp, createDeduper, isAway, shouldSend, statusPayload, toAppPayload, toPayload, type NotifyEvent } from './policy.ts'
import { createPresenceMonitor, readPresence } from './presence.ts'
import { extendManifest, SHARE_PATH } from './pwa.ts'
import { createSender, type Message, type PushTransport } from './sender.ts'
import { createStatusPusher, createStatusTracker } from './status.ts'
import { createStore, dshHome, parseSubscription, type Store } from './store.ts'

export { catchUp, createDeduper, isAway, shouldSend, toPayload } from './policy.ts'
export { createPresenceMonitor, parseClamshell, parseConsoleLock, readPresence } from './presence.ts'
export { endOutcome, installObservers, questionKind } from './events.ts'
export { createStore, mergeSettings, parseSubscription } from './store.ts'
export { createSender } from './sender.ts'
export { APP_PATHS } from './app.ts'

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
const MAX_PROMPT_BYTES = 24 * 1024 * 1024
/** Names the remote access credential a proxied request signed in with. */
const CREDENTIAL_HEADER = 'x-dsh-device'

export interface Config {
  readonly contact: string
  readonly presencePollMs: number
  readonly interactionGraceMs: number
  readonly completionDebounceMs: number
  readonly dedupeMs: number
  readonly catchUpWindowMs: number
  /** Dead man's switch service. Omit to go without offline alerts. */
  readonly heartbeat?: HeartbeatConfig
}

const DEFAULTS: Config = {
  contact: 'mailto:admin@haelp.dev',
  presencePollMs: 3000,
  interactionGraceMs: 2000,
  completionDebounceMs: 3000,
  dedupeMs: 10_000,
  catchUpWindowMs: 120_000,
}

const LIMITS: Record<Exclude<keyof Config, 'contact' | 'heartbeat'>, [number, number]> = {
  presencePollMs: [500, 60_000],
  interactionGraceMs: [0, 600_000],
  completionDebounceMs: [0, 600_000],
  dedupeMs: [0, 3_600_000],
  catchUpWindowMs: [0, 86_400_000],
}

function resolveHeartbeat(raw: unknown): HeartbeatConfig {
  const { url, tokenKeychain = 'dsh-heartbeat', intervalSeconds = 60, graceSeconds = 300 } = (raw ?? {}) as Record<string, unknown>
  if (typeof url !== 'string' || !/^https:\/\//.test(url)) throw new Error('notify: heartbeat.url must be an https:// URL')
  if (typeof tokenKeychain !== 'string' || tokenKeychain === '') throw new Error('notify: heartbeat.tokenKeychain must name a Keychain item')
  if (typeof intervalSeconds !== 'number' || !(intervalSeconds >= 15 && intervalSeconds <= 600)) throw new Error('notify: heartbeat.intervalSeconds must be between 15 and 600')
  if (typeof graceSeconds !== 'number' || !(graceSeconds >= 2 * intervalSeconds && graceSeconds >= 60 && graceSeconds <= 3600)) {
    throw new Error('notify: heartbeat.graceSeconds must be at least twice the interval and between 60 and 3600')
  }
  return { url, tokenKeychain, intervalSeconds, graceSeconds }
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
  if (input.heartbeat !== undefined) config.heartbeat = resolveHeartbeat(input.heartbeat)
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
  on(name: string, listener: (...args: any[]) => void): unknown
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

async function readBody(req: IncomingMessage, maxBytes: number): Promise<string | null> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.byteLength
    if (size > maxBytes) {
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

function keychainToken(service: string): string {
  return execFileSync('/usr/bin/security', ['find-generic-password', '-s', service, '-w'], { encoding: 'utf8' }).trim()
}

/** The dispatcher between observers, presence, and the sender. */
export function createNotifier(options: {
  store: Pick<Store, 'settings' | 'devices'>
  presence: { sample(): Promise<import('./policy.ts').Presence> }
  send: (message: Message) => Promise<unknown>
  dedupeMs: number
}) {
  const deduper = createDeduper(options.dedupeMs)
  return async (event: NotifyEvent): Promise<boolean> => {
    if (options.store.devices().length === 0) return false
    const { mode, events } = options.store.settings()
    const presence = mode === 'auto' ? await options.presence.sample() : undefined
    if (!shouldSend(mode, events, event.kind, () => presence!)) return false
    // The app shows every request on its own, so a burst still delivers each one, quietly.
    const first = deduper.admit(event)
    if (first || event.interaction !== undefined) {
      await options.send({ web: first ? toPayload(event) : undefined, app: toAppPayload(event, !first) })
    }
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

  const pauser = () => services.get('sessionPause') as ReturnType<AppDeps['pauser']>
  const labelOf = (session: SessionLike) => labelFor(
    session,
    services.get('sessionTitle') as TitleService | undefined,
    services.get('workspaceRegistry') as WorkspaceRegistryLike | undefined,
  )
  const interactions = createInteractions()
  const status = createStatusTracker({
    label: (id) => {
      const session = (services.get('sessions') as { get(id: string): SessionLike | undefined } | undefined)?.get(id)
      return session === undefined ? 'DSH' : labelOf(session)
    },
    isPaused: id => pauser()?.isPaused(id) ?? false,
    onChange: (weight) => {
      statusPusher.changed(weight)
      if (weight === 'major') void heartbeat?.sync()
    },
  })
  const wantsLive = () => store.devices().some(device => device.live === true)
  /** Whether the phone is showing a status that has to be withdrawn. */
  let shown = false
  const statusPusher = createStatusPusher({
    push: async () => {
      if (!wantsLive()) return false
      const { mode } = store.settings()
      const visible = mode === 'always' || (mode === 'auto' && isAway(await monitor.sample()))
      const running = visible ? status.list() : []
      if (running.length === 0 && !shown) return false
      shown = running.length > 0
      await sender.send({ app: statusPayload(running, Date.now()) }, {
        liveOnly: true,
        urgency: 'high',
        ttlSeconds: 600,
        topic: 'status',
      })
      return shown
    },
  })
  const heartbeat = config.heartbeat === undefined ? undefined : createHeartbeat({
    config: config.heartbeat,
    token: () => keychainToken(config.heartbeat!.tokenKeychain),
    running: () => status.ids().length,
    enabled: () => store.settings().mode !== 'off',
    devices: () => store.devices(),
    vapid: store.vapid,
    subject: config.contact,
    sign: webpush.generateRequestDetails as never,
    warn,
  })

  let observers: ReturnType<typeof installObservers> | undefined
  const monitor = createPresenceMonitor({
    read: () => readPresence(),
    intervalMs: config.presencePollMs,
    wanted: () => store.settings().mode === 'auto' && store.devices().length > 0,
    onChange: (next, previous) => {
      if (isAway(next) === isAway(previous)) return
      statusPusher.changed('major')
      logger.info(`notify: ${isAway(next) ? `away (${next.lidClosed ? 'lid closed' : 'screen locked'})` : 'back at the Mac'}`)
      if (!isAway(next) || store.settings().mode !== 'auto' || observers === undefined) return
      const held = observers.held(config.catchUpWindowMs)
      const { events } = store.settings()
      const payload = catchUp(held, events)
      if (payload === undefined) return
      observers.markSent(held)
      void sender.send({ web: payload })
      for (const event of held) if (events[event.kind]) void sender.send({ app: toAppPayload(event) })
    },
  })
  ctx.effect(() => {
    const off = store.onChange(() => {
      monitor.refresh()
      statusPusher.changed('major')
    })
    monitor.refresh()
    return () => {
      off()
      monitor.dispose()
      statusPusher.dispose()
    }
  }, 'notify: presence polling')
  if (heartbeat !== undefined) {
    ctx.effect(() => {
      heartbeat.start()
      return () => heartbeat.stop()
    }, 'notify: heartbeat')
  }

  const dispatch = createNotifier({ store, presence: monitor, send: message => sender.send(message), dedupeMs: config.dedupeMs })
  ctx.effect(() => {
    observers = installObservers(ctx as never, {
      graceMs: config.interactionGraceMs,
      debounceMs: config.completionDebounceMs,
      label: labelOf,
      dispatch,
      interactions,
      status,
      onSettled: (event) => {
        const id = event.interaction?.id
        void sender.send({ app: { type: 'clear', ...(id === undefined ? { sessionId: event.sessionId } : { interactionId: id }) } })
      },
      log: warn,
    })
    return () => {
      observers?.dispose()
      observers = undefined
    }
  }, 'notify: host event observers')
  const agents = services.get('agents') as { list(): { id: string, status: string, session: SessionLike }[] } | undefined
  for (const { id, status: state, session } of agents?.list() ?? []) {
    if (state === 'running' && session.header?.origin !== 'subagent') status.started(id)
  }

  const listen = services.on.bind(ctx)
  listen('wco/manifest', extendManifest)
  listen('pocketid-remote/device-revoked', ({ id }: { id: string }) => { store.remove({ credentialId: id }) })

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
  const jsonBody = async (req: IncomingMessage, res: ServerResponse, maxBytes = MAX_BODY_BYTES): Promise<Record<string, unknown> | undefined> => {
    if (String(req.headers['content-type']).split(';', 1)[0]?.trim().toLowerCase() !== 'application/json') {
      sendJson(res, 415, { message: 'content-type must be application/json' })
      return undefined
    }
    const text = await readBody(req, maxBytes).catch(() => null)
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

  const app = createAppService({
    interactions,
    status,
    controller: () => services.get('sessionController') as ReturnType<AppDeps['controller']>,
    uploads: () => services.get('fileUploads') as ReturnType<AppDeps['uploads']>,
    workspaces: () => services.get('workspaceRegistry') as ReturnType<AppDeps['workspaces']>,
    pauser,
    exists: async (id) => {
      const live = services.get('sessions') as { get(id: string): unknown } | undefined
      if (live?.get(id) !== undefined) return true
      const stored = services.get('sessionPersistence') as { stat(id: string): Promise<unknown> } | undefined
      return (await stored?.stat(id)) !== undefined
    },
  })
  const appRoute = (
    path: string,
    method: 'GET' | 'POST',
    run: (input: { url: URL, body: Record<string, unknown>, signal: AbortSignal }) => unknown,
    maxBytes?: number,
  ): Route => ({
    kind: 'exact',
    path,
    handler: async (req, res, peer) => {
      if (rejected(req, res, peer) || !allowOnly(req, res, method)) return
      const body = method === 'POST' ? await jsonBody(req, res, maxBytes) : {}
      if (body === undefined) return
      const abort = new AbortController()
      res.once('close', () => abort.abort())
      try {
        const value = await run({ url: new URL(req.url ?? '/', 'http://dsh.internal'), body, signal: abort.signal })
        if (!res.destroyed) sendJson(res, 200, value)
      } catch (error) {
        if (res.destroyed) return
        if (!(error instanceof AppError)) warn(`notify: ${path} failed: ${(error as Error).message}`)
        sendJson(res, error instanceof AppError ? error.status : 500, { message: (error as Error).message })
      }
    },
  })

  const routes: Route[] = [
    appRoute(APP_PATHS.summary, 'GET', async ({ signal }) => ({ ...await app.summary(signal), ...await stateBody() })),
    appRoute(APP_PATHS.transcript, 'GET', ({ url, signal }) => app.transcript(url.searchParams.get('session'), signal)),
    appRoute(APP_PATHS.answer, 'POST', ({ body }) => app.answer(body)),
    appRoute(APP_PATHS.stop, 'POST', ({ body }) => app.stop(body)),
    appRoute(APP_PATHS.pause, 'POST', ({ body }) => {
      const result = app.pause(body)
      statusPusher.changed('major')
      return result
    }),
    appRoute(APP_PATHS.prompt, 'POST', ({ body }) => app.prompt(body), MAX_PROMPT_BYTES),
    {
      kind: 'exact',
      path: SHARE_PATH,
      handler: async (req, res, peer) => {
        if (rejected(req, res, peer) || !allowOnly(req, res, 'POST')) return
        req.resume()
        res.statusCode = 303
        res.setHeader('location', '/?notify-share=failed')
        res.end()
      },
    },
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
        const credential = req.headers[CREDENTIAL_HEADER]
        const id = store.upsert(subscription, label, {
          kind: body.kind === 'app' ? 'app' : 'web',
          ...(body.kind === 'app' && body.live === true ? { live: true as const } : {}),
          ...(typeof credential === 'string' && credential !== '' ? { credentialId: credential } : {}),
        })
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
          web: { title: 'DSH', body: 'Notifications are working.', tag: 'test', url: '/', kind: 'test' },
          app: { type: 'test' },
        }, { onlyId: id })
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
