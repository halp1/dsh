/**
 * This browser's side of Web Push: the service worker, the push subscription,
 * and opening the session a notification names.
 * @module
 */
import type { Api } from './api.ts'

export const WORKER_URL = '/notify-sw.js'
export const SESSION_PARAM = 'notify-session'

export type Support = 'supported' | 'insecure' | 'unsupported'

export interface DeviceSnapshot {
  readonly support: Support
  readonly permission: NotificationPermission | 'unsupported'
  /** The host's id for this browser's subscription, if subscribed. */
  readonly id?: string
  readonly busy: boolean
  readonly error?: string
}

export function supportOf(win: Window): Support {
  if (!win.isSecureContext) return 'insecure'
  if (!('serviceWorker' in win.navigator) || !('PushManager' in win) || !('Notification' in win)) return 'unsupported'
  return 'supported'
}

/** Decode a base64url VAPID key into the bytes `pushManager.subscribe` wants. */
export function keyBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const padded = base64url.padEnd(base64url.length + ((4 - (base64url.length % 4)) % 4), '=').replace(/-/g, '+').replace(/_/g, '/')
  const binary = atob(padded)
  const bytes = new Uint8Array(new ArrayBuffer(binary.length))
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
  return bytes
}

/** A short name for this browser, shown in the device list. */
export function deviceLabel(userAgent: string, standalone: boolean): string {
  const os = /Android/.test(userAgent) ? 'Android'
    : /iPhone|iPad/.test(userAgent) ? 'iOS'
      : /Macintosh/.test(userAgent) ? 'macOS'
        : /Windows/.test(userAgent) ? 'Windows'
          : /Linux/.test(userAgent) ? 'Linux' : 'Device'
  const browser = /Edg\//.test(userAgent) ? 'Edge'
    : /Firefox\//.test(userAgent) ? 'Firefox'
      : /Chrome\//.test(userAgent) ? 'Chrome'
        : /Safari\//.test(userAgent) ? 'Safari' : ''
  return [os, standalone ? 'app' : browser].filter(Boolean).join(' ')
}

const sameKey = (subscription: PushSubscription, key: Uint8Array): boolean => {
  const current = subscription.options.applicationServerKey
  if (current === null) return false
  const bytes = new Uint8Array(current)
  return bytes.length === key.length && bytes.every((byte, i) => byte === key[i])
}

export type Device = ReturnType<typeof createDevice>

export function createDevice(win: Window, api: Api) {
  const support = supportOf(win)
  let snapshot: DeviceSnapshot = {
    support,
    permission: support === 'supported' ? Notification.permission : 'unsupported',
    busy: false,
  }
  const listeners = new Set<() => void>()
  type Patch = { [K in keyof DeviceSnapshot]?: DeviceSnapshot[K] | undefined }
  const publish = (patch: Patch) => {
    const next: Record<string, unknown> = { ...snapshot, ...patch }
    for (const key of Object.keys(next)) if (next[key] === undefined) delete next[key]
    snapshot = next as unknown as DeviceSnapshot
    for (const listener of listeners) listener()
  }
  const label = () => deviceLabel(win.navigator.userAgent, win.matchMedia?.('(display-mode: standalone)').matches ?? false)

  const registration = async () => {
    const existing = await win.navigator.serviceWorker.getRegistration('/')
    if (existing?.active?.scriptURL.endsWith(WORKER_URL)) return existing
    await win.navigator.serviceWorker.register(WORKER_URL, { scope: '/' })
    return win.navigator.serviceWorker.ready
  }

  /** Subscribe with the host's key, replacing a subscription made with another key. */
  const subscribeWith = async (publicKey: string) => {
    const reg = await registration()
    const key = keyBytes(publicKey)
    let subscription = await reg.pushManager.getSubscription()
    if (subscription !== null && !sameKey(subscription, key)) {
      await subscription.unsubscribe()
      subscription = null
    }
    subscription ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key })
    const id = await api.subscribeDevice(subscription.toJSON(), label())
    publish({ id })
  }

  const run = async (task: () => Promise<void>) => {
    publish({ busy: true, error: undefined })
    try {
      await task()
      publish({ busy: false })
    } catch (error) {
      publish({ busy: false, error: (error as Error).message })
    }
  }

  return {
    /** Register the worker, which also receives shares, without asking for anything. */
    async prepare(): Promise<void> {
      if ('serviceWorker' in win.navigator && win.isSecureContext) await registration()
    },
    getSnapshot: () => snapshot,
    subscribe(listener: () => void): () => void {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    /**
     * On load: when permission was already granted, make sure the worker is
     * registered and the host still knows this subscription.
     */
    async resume(publicKey: string): Promise<void> {
      if (support !== 'supported' || Notification.permission !== 'granted') return
      try {
        const reg = await win.navigator.serviceWorker.getRegistration('/')
        const subscription = await reg?.pushManager.getSubscription()
        if (subscription === null || subscription === undefined) return
        await subscribeWith(publicKey)
      } catch (error) {
        publish({ error: (error as Error).message })
      }
    },
    /** Must run from a user gesture: it asks for notification permission. */
    enable(publicKey: string): Promise<void> {
      return run(async () => {
        const permission = await Notification.requestPermission()
        publish({ permission })
        if (permission !== 'granted') throw new Error('Notification permission was not granted.')
        await subscribeWith(publicKey)
      })
    },
    disable(): Promise<void> {
      return run(async () => {
        const reg = await win.navigator.serviceWorker.getRegistration('/')
        const subscription = await reg?.pushManager.getSubscription()
        if (subscription) {
          await api.unsubscribeDevice({ endpoint: subscription.endpoint })
          await subscription.unsubscribe()
        }
        publish({ id: undefined })
      })
    },
  }
}

/**
 * Open sessions named by a notification: from the launch URL, then from the
 * service worker when an already-open window is focused.
 * @returns the stop function.
 */
export function watchSessionLinks(win: Window, open: (sessionId: string) => void): () => void {
  const url = new URL(win.location.href)
  const fromUrl = url.searchParams.get(SESSION_PARAM)
  if (fromUrl !== null) {
    url.searchParams.delete(SESSION_PARAM)
    win.history.replaceState(win.history.state, '', url.pathname + url.search + url.hash)
    open(fromUrl)
  }
  if (!('serviceWorker' in win.navigator)) return () => {}
  const onMessage = (event: MessageEvent) => {
    const data = event.data as { type?: unknown, sessionId?: unknown } | null
    if (data?.type === 'notify:open-session' && typeof data.sessionId === 'string') open(data.sessionId)
  }
  win.navigator.serviceWorker.addEventListener('message', onMessage)
  return () => { win.navigator.serviceWorker.removeEventListener('message', onMessage) }
}
