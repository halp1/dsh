/**
 * The host calls: list the registered workspaces, read one workspace's
 * status, and run one pull and push.
 * @module
 */
import type { PushStore, WorkspaceStatus } from './store.ts'

const STATUS_ROUTE = 'push/status'
const RUN_ROUTE = 'push/run'

export type Fetcher = (input: string, init?: RequestInit) => Promise<Response>

async function getJson(fetcher: Fetcher, url: string): Promise<Record<string, unknown> | undefined> {
  try {
    const response = await fetcher(url, { headers: { accept: 'application/json' } })
    if (!response.ok) return undefined
    const payload: unknown = await response.json()
    return typeof payload === 'object' && payload !== null ? payload as Record<string, unknown> : undefined
  } catch {
    return undefined
  }
}

/**
 * Read which workspaces the host knows. Runs no git on the host.
 * @returns false when the host could not answer.
 */
export async function refreshKnown(store: PushStore, fetcher: Fetcher): Promise<boolean> {
  const payload = await getJson(fetcher, STATUS_ROUTE)
  if (!Array.isArray(payload?.ids) || !payload.ids.every(id => typeof id === 'string')) return false
  store.setKnown(payload.ids)
  return true
}

/**
 * Read one workspace's git status into the store.
 * @returns false when the host could not answer.
 */
export async function refreshOne(store: PushStore, fetcher: Fetcher, workspaceId: string): Promise<boolean> {
  const payload = await getJson(fetcher, `${STATUS_ROUTE}?workspace=${encodeURIComponent(workspaceId)}`)
  const status = Array.isArray(payload?.workspaces) ? payload.workspaces[0] as WorkspaceStatus | undefined : undefined
  if (status?.workspaceId !== workspaceId) return false
  store.setOne(status)
  return true
}

/**
 * Debounced per-workspace status reads: a row hovered again within `minGapMs`
 * of its last read, or while a read is in flight, does not read again.
 * @param store - browser state.
 * @param fetcher - document-relative fetch.
 * @param minGapMs - minimum time between two reads of one workspace.
 * @param now - clock, injectable for tests.
 * @returns a function to call whenever a row is hovered.
 */
export function createHoverRefresher(store: PushStore, fetcher: Fetcher, minGapMs: number, now: () => number = Date.now) {
  const lastRead = new Map<string, number>()
  const inflight = new Set<string>()
  return {
    hovered(workspaceId: string): void {
      const last = lastRead.get(workspaceId)
      if (inflight.has(workspaceId) || (last !== undefined && now() - last < minGapMs)) return
      inflight.add(workspaceId)
      lastRead.set(workspaceId, now())
      void refreshOne(store, fetcher, workspaceId).finally(() => { inflight.delete(workspaceId) })
    },
    /** Forget a workspace's last read so the next hover reads again. */
    invalidate(workspaceId: string): void {
      lastRead.delete(workspaceId)
    },
  }
}

/**
 * Run one pull and push, reporting the outcome through the store.
 * @param store - browser state.
 * @param fetcher - document-relative fetch.
 * @param workspaceId - workspace to push.
 */
export async function runPush(store: PushStore, fetcher: Fetcher, workspaceId: string): Promise<void> {
  if (store.button(workspaceId).running) return
  store.setRunning(workspaceId, true)
  try {
    const response = await fetcher(RUN_ROUTE, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ workspaceId }),
    })
    const payload = await response.json().catch(() => ({})) as {
      ok?: boolean
      step?: 'pull' | 'push'
      message?: string
      status?: Omit<WorkspaceStatus, 'workspaceId' | 'running'>
    }
    if (payload.status !== undefined) store.setOne({ ...payload.status, workspaceId, running: false } as WorkspaceStatus)
    if (response.ok && payload.ok === true) {
      store.notify('success', 'Pushed')
      return
    }
    const step = payload.step === 'pull' ? 'git pull failed' : payload.step === 'push' ? 'git push failed' : 'Push failed'
    store.notify('error', `${step}: ${payload.message ?? `HTTP ${response.status}`}`)
  } catch (error) {
    store.notify('error', `Push failed: ${error instanceof Error ? error.message : String(error)}`)
  } finally {
    store.setRunning(workspaceId, false)
  }
}
