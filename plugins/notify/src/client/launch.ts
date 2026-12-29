/**
 * Launches that start a chat: the installed app's New chat shortcut, and
 * content shared from another app, which the service worker left in a cache.
 * @module
 */
export const SHARE_CACHE = 'dsh-notify-share'

interface Snapshot<T> { getSnapshot(): T, subscribe(listener: () => void): () => void }
interface WorkspaceRow { readonly workspaceId: string, readonly sessionIds: readonly string[], readonly createdAt: string }
interface Attachment { readonly id: string }

interface Conversation {
  createDrafts(sessionId: string, files: readonly File[], uploadImages: boolean): readonly Attachment[]
  releaseDraftAttachments(attachments: readonly Attachment[]): void
  readonly input: {
    requestDraftInitialization(binding: unknown, options: { prompt: string, whenDraftExists: 'append' }): string
    for(scope: unknown): { addAttachments(ids: readonly string[]): boolean, notify?(level: 'info' | 'error', text: string): void }
  }
}

export interface LaunchServices {
  readonly uiWorkspace: { openWorkspace(id: string, beforeOpen?: (sessionId: string) => void): Promise<void> }
  readonly workspaces: { readonly list: Snapshot<{ readonly phase: string, readonly items: readonly WorkspaceRow[] }> }
  readonly sessions: {
    readonly list: Snapshot<{ readonly phase: string, readonly byId: Readonly<Record<string, { readonly updatedAt: number } | undefined>> }>
    binding(id: string): unknown
    scope(id: string): { get(name: string): unknown } | undefined
  }
}

export interface Shared { readonly text: string, readonly files: readonly File[] }

/** Read the shared content and empty the cache, so a reload does not attach it twice. */
export async function takeShared(storage: CacheStorage): Promise<Shared> {
  const cache = await storage.open(SHARE_CACHE)
  let text = ''
  const files: File[] = []
  for (const request of await cache.keys()) {
    const response = await cache.match(request)
    if (response === undefined) continue
    if (new URL(request.url).pathname.endsWith('/text')) {
      text = await response.text()
      continue
    }
    const name = decodeURIComponent(response.headers.get('x-name') ?? '') || 'shared'
    files.push(new File([await response.blob()], name, { type: response.headers.get('content-type') ?? '' }))
  }
  await storage.delete(SHARE_CACHE)
  return { text, files }
}

const ready = (store: Snapshot<{ readonly phase: string }>): Promise<void> => new Promise((resolve) => {
  const check = () => {
    if (store.getSnapshot().phase !== 'ready') return false
    resolve()
    return true
  }
  if (check()) return
  const off = store.subscribe(() => { if (check()) off() })
})

/**
 * Open sessions once the page knows them. A launch names its session before the
 * session list has arrived, and DSH throws on a session it does not list.
 * Only the latest request is kept.
 *
 * DSH restores the last session from inside a list update. Opening there would
 * be overwritten when the restore finishes, so opening waits for the update to end.
 */
export function createSessionOpener(
  list: LaunchServices['sessions']['list'],
  open: (sessionId: string) => void,
): { open(sessionId: string): void, dispose(): void } {
  let wanted: string | undefined
  const listed = () => wanted !== undefined && list.getSnapshot().byId[wanted] !== undefined
  const attempt = () => {
    if (!listed()) return
    queueMicrotask(() => {
      if (wanted === undefined || !listed()) return
      const sessionId = wanted
      wanted = undefined
      open(sessionId)
    })
  }
  const unsubscribe = list.subscribe(attempt)
  return {
    open(sessionId) {
      wanted = sessionId
      attempt()
    },
    dispose() {
      wanted = undefined
      unsubscribe()
    },
  }
}

/** The workspace with the latest activity, which is where New session starts too. */
export function latestWorkspace(rows: readonly WorkspaceRow[], updatedAt: (sessionId: string) => number | undefined): string | undefined {
  let best: { id: string, at: number } | undefined
  for (const row of rows) {
    const at = Math.max(Date.parse(row.createdAt) || 0, ...row.sessionIds.map(id => updatedAt(id) ?? 0))
    if (best === undefined || at > best.at) best = { id: row.workspaceId, at }
  }
  return best?.id
}

/** @param read - reads the shared content, once there is a workspace to put it in. */
async function startChat(services: LaunchServices, read?: () => Promise<Shared>): Promise<void> {
  const { uiWorkspace, workspaces, sessions } = services
  await Promise.all([ready(workspaces.list), ready(sessions.list)])
  const { byId } = sessions.list.getSnapshot()
  const target = latestWorkspace(workspaces.list.getSnapshot().items, id => byId[id]?.updatedAt)
  if (target === undefined) return
  const shared = await read?.()
  await uiWorkspace.openWorkspace(target, shared === undefined ? undefined : (sessionId) => {
    const scope = sessions.scope(sessionId)
    const conversation = scope?.get('conversation') as Conversation | undefined
    if (conversation === undefined) throw new Error('the composer is not available')
    const input = conversation.input.for(scope)
    if (shared.text === '' && shared.files.length === 0) {
      input.notify?.('error', 'Nothing arrived from the share. Try sharing again.')
      return
    }
    if (shared.text !== '') conversation.input.requestDraftInitialization(sessions.binding(sessionId), { prompt: shared.text, whenDraftExists: 'append' })
    if (shared.files.length === 0) return
    try {
      const drafts = conversation.createDrafts(sessionId, shared.files, true)
      if (!input.addAttachments(drafts.map(draft => draft.id))) conversation.releaseDraftAttachments(drafts)
    } catch (error) {
      input.notify?.('error', (error as Error).message)
    }
  })
}

/** Act on the launch URL once, then remove its parameters. */
export async function handleLaunch(win: Window & typeof globalThis, services: LaunchServices): Promise<void> {
  const url = new URL(win.location.href)
  const share = url.searchParams.get('notify-share')
  const fresh = url.searchParams.has('notify-new')
  if (share === null && !fresh) return
  url.searchParams.delete('notify-share')
  url.searchParams.delete('notify-new')
  win.history.replaceState(win.history.state, '', url.pathname + url.search + url.hash)
  await startChat(services, share === null ? undefined : () => takeShared(win.caches))
}
