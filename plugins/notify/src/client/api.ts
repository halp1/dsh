/**
 * Talks to the node half and keeps the last state for React. Polls only while
 * the page is visible, so presence in the settings stays current.
 * @module
 */

export type Mode = 'off' | 'auto' | 'always'
export type EventKind = 'approval' | 'plan' | 'question' | 'completed' | 'failed'

export interface DeviceView {
  readonly id: string
  readonly kind: 'web' | 'app'
  readonly label: string
  readonly createdAt: number
  readonly lastOkAt?: number
}

export interface NotifyState {
  readonly mode: Mode
  readonly events: Readonly<Record<EventKind, boolean>>
  readonly presence: { readonly supported: boolean, readonly lidClosed: boolean, readonly screenLocked: boolean }
  readonly vapidPublicKey: string
  readonly devices: readonly DeviceView[]
}

export interface Snapshot {
  readonly state?: NotifyState
  readonly error?: string
}

export type Fetcher = (input: string, init?: RequestInit) => Promise<Response>

const POLL_MS = 15_000

async function call<T>(fetcher: Fetcher, path: string, body?: unknown): Promise<T> {
  const response = await fetcher(path, body === undefined
    ? { credentials: 'same-origin' }
    : { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  const payload = await response.json().catch(() => ({})) as T & { message?: string }
  if (!response.ok) throw new Error(payload.message ?? `request failed (${response.status})`)
  return payload
}

export type Api = ReturnType<typeof createApi>

export function createApi(fetcher: Fetcher) {
  let snapshot: Snapshot = {}
  const listeners = new Set<() => void>()
  const publish = (next: Snapshot) => {
    snapshot = next
    for (const listener of listeners) listener()
  }
  const refresh = async (): Promise<void> => {
    try {
      publish({ state: await call<NotifyState>(fetcher, '/notify/state') })
    } catch (error) {
      publish({ ...snapshot, error: (error as Error).message })
    }
  }

  return {
    getSnapshot: () => snapshot,
    subscribe(listener: () => void): () => void {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    refresh,
    async update(patch: { mode?: Mode, events?: Partial<Record<EventKind, boolean>> }): Promise<void> {
      publish({ state: await call<NotifyState>(fetcher, '/notify/settings', patch) })
    },
    async subscribeDevice(subscription: PushSubscriptionJSON, label: string): Promise<string> {
      const { id } = await call<{ id: string }>(fetcher, '/notify/subscribe', { subscription, label })
      await refresh()
      return id
    },
    async unsubscribeDevice(key: { id?: string, endpoint?: string }): Promise<void> {
      await call(fetcher, '/notify/unsubscribe', key)
      await refresh()
    },
    async test(id?: string): Promise<{ id: string, ok: boolean, error?: string }[]> {
      const { results } = await call<{ results: { id: string, ok: boolean, error?: string }[] }>(fetcher, '/notify/test', id === undefined ? {} : { id })
      await refresh()
      return results
    },
    /** Poll while the document is visible. Returns the stop function. */
    start(doc: Document): () => void {
      let timer: ReturnType<typeof setInterval> | undefined
      const sync = () => {
        clearInterval(timer)
        timer = undefined
        if (doc.visibilityState !== 'visible') return
        void refresh()
        timer = setInterval(() => { void refresh() }, POLL_MS)
      }
      doc.addEventListener('visibilitychange', sync)
      sync()
      return () => {
        doc.removeEventListener('visibilitychange', sync)
        clearInterval(timer)
      }
    },
  }
}
