/**
 * Delivers one payload to every subscribed device through Web Push. A device
 * whose push service answers 404 or 410 has unsubscribed and is removed.
 * @module dsh-plugin-notify/sender
 */
import type { AppPayload, Payload } from './policy.ts'
import type { Device, PushSubscriptionJson, VapidKeys } from './store.ts'

export type Urgency = 'normal' | 'high'

/** One message in the form each kind of device understands. A missing form skips those devices. */
export interface Message {
  readonly web?: Payload | undefined
  readonly app?: AppPayload | undefined
}

export interface SendOptions {
  /** Send to this device alone. */
  readonly onlyId?: string | undefined
  /** Send only to app devices that asked for live status. */
  readonly liveOnly?: boolean
  readonly urgency?: Urgency
  readonly ttlSeconds?: number
  /** A later message with the same topic replaces one the push service still holds. */
  readonly topic?: string
}

export interface PushTransport {
  sendNotification(
    subscription: PushSubscriptionJson,
    payload: string,
    options: { TTL: number, urgency: Urgency, topic?: string, vapidDetails: { subject: string, publicKey: string, privateKey: string } },
  ): Promise<unknown>
}

export interface DeviceSink {
  devices(): readonly Device[]
  remove(key: { id: string }): boolean
  markOk(id: string): void
}

export interface DeliveryResult {
  readonly id: string
  readonly ok: boolean
  readonly removed?: boolean
  readonly error?: string
}

const TTL_SECONDS = 3600
const WARN_EVERY_MS = 60 * 60 * 1000

function statusOf(error: unknown): number | undefined {
  const status = (error as { statusCode?: unknown })?.statusCode
  return typeof status === 'number' ? status : undefined
}

export function createSender(options: {
  transport: PushTransport
  sink: DeviceSink
  vapid: VapidKeys
  subject: string
  warn?: (message: string) => void
  now?: () => number
}) {
  const { transport, sink, vapid, subject } = options
  const warn = options.warn ?? (() => {})
  const now = options.now ?? Date.now
  const lastWarned = new Map<string, number>()
  const vapidDetails = { subject, publicKey: vapid.publicKey, privateKey: vapid.privateKey }

  const deliver = async (device: Device, body: string, { urgency = 'high', ttlSeconds = TTL_SECONDS, topic }: SendOptions): Promise<DeliveryResult> => {
    try {
      await transport.sendNotification(device.subscription, body, {
        TTL: ttlSeconds, urgency, ...(topic === undefined ? {} : { topic }), vapidDetails,
      })
      sink.markOk(device.id)
      lastWarned.delete(device.id)
      return { id: device.id, ok: true }
    } catch (error) {
      const status = statusOf(error)
      if (status === 404 || status === 410) {
        sink.remove({ id: device.id })
        warn(`notify: removed "${device.label}", its push subscription expired`)
        return { id: device.id, ok: false, removed: true, error: 'subscription expired' }
      }
      const message = status === undefined ? (error as Error)?.message ?? String(error) : `push service answered ${status}`
      const previous = lastWarned.get(device.id)
      if (previous === undefined || now() - previous >= WARN_EVERY_MS) {
        lastWarned.set(device.id, now())
        warn(`notify: push to "${device.label}" failed: ${message}`)
      }
      return { id: device.id, ok: false, error: message }
    }
  }

  return {
    /** @returns one result per targeted device. */
    async send(message: Message, options: SendOptions = {}): Promise<DeliveryResult[]> {
      const { onlyId, liveOnly = false } = options
      const targets = sink.devices().filter(device => (onlyId === undefined || device.id === onlyId)
        && message[device.kind] !== undefined
        && (!liveOnly || device.live === true))
      return Promise.all(targets.map(device => deliver(device, JSON.stringify(message[device.kind]), options)))
    },
  }
}
