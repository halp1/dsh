/**
 * Arms a remote dead man's switch while sessions run. Each beat uploads push
 * requests this host already encrypted and signed, so the switch can deliver
 * them after the Mac drops off without ever holding a key.
 * @module dsh-plugin-notify/heartbeat
 */
import { offlinePayload, type AppPayload } from './policy.ts'
import type { Device, VapidKeys } from './store.ts'

export interface HeartbeatConfig {
  readonly url: string
  readonly tokenKeychain: string
  readonly intervalSeconds: number
  readonly graceSeconds: number
}

interface RequestDetails { endpoint: string, headers: Record<string, string | number>, body: Buffer }

/** web-push signs a VAPID token for twelve hours. Stop trusting it an hour early. */
const SIGNED_FOR_MS = 11 * 60 * 60 * 1000
const MAX_REQUESTS = 20

export function createHeartbeat(options: {
  config: HeartbeatConfig
  token: () => string
  running: () => number
  /** False while notifications are off. */
  enabled: () => boolean
  devices: () => readonly Device[]
  vapid: VapidKeys
  subject: string
  sign: (subscription: Device['subscription'], payload: string, options: object) => RequestDetails
  fetch?: typeof fetch
  warn?: (message: string) => void
  now?: () => number
}) {
  const { config, running, devices, vapid, subject, sign, now = Date.now } = options
  const request = options.fetch ?? fetch
  const warn = options.warn ?? (() => {})
  const url = new URL('/beat', config.url).href
  let timer: ReturnType<typeof setInterval> | undefined
  let armed = false
  let failing = false
  let queue = Promise.resolve()

  const call = async (method: 'PUT' | 'DELETE', body?: object) => {
    const response = await request(url, {
      method,
      headers: { authorization: `Bearer ${options.token()}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(15_000),
    })
    if (!response.ok) throw new Error(`heartbeat service answered ${response.status}`)
  }

  const beat = async () => {
    const count = running()
    const targets = devices().slice(0, MAX_REQUESTS)
    if (count === 0 || targets.length === 0 || !options.enabled()) {
      if (armed) {
        await call('DELETE')
        armed = false
      }
      return
    }
    const app: AppPayload = { type: 'offline', count }
    const requests = targets.map(({ kind, subscription }) => {
      const details = sign(subscription, JSON.stringify(kind === 'app' ? app : offlinePayload(count)), {
        TTL: 3600,
        urgency: 'high',
        vapidDetails: { subject, ...vapid },
      })
      return {
        endpoint: details.endpoint,
        headers: Object.fromEntries(Object.entries(details.headers).map(([name, value]) => [name, String(value)])),
        body: details.body.toString('base64'),
      }
    })
    // Set first: a request that failed here may still have armed the service.
    armed = true
    await call('PUT', { graceSeconds: config.graceSeconds, expiresAt: now() + SIGNED_FOR_MS, requests })
  }

  /** Calls run in order, so a late beat can never re-arm after a disarm. */
  const sync = (): Promise<void> => {
    queue = queue.then(beat).then(
      () => { failing = false },
      (error: Error) => {
        if (!failing) warn(`notify: heartbeat failed: ${error.message}`)
        failing = true
      },
    )
    return queue
  }

  return {
    sync,
    start(): void {
      timer ??= setInterval(() => { void sync() }, config.intervalSeconds * 1000)
      timer.unref?.()
      void sync()
    },
    async stop(): Promise<void> {
      clearInterval(timer)
      timer = undefined
      await queue
      if (armed) await call('DELETE').then(() => { armed = false }, () => {})
    },
  }
}
