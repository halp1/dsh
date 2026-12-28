import type { WorkspaceList } from './host.ts'

type Target =
  | { kind: 'session', id: string }
  | { kind: 'workspace', id: string, sessionId: string }
type SidebarRow = Pick<HTMLElement, 'getAttribute' | 'click' | 'scrollIntoView'>
type FindRow = (key: string) => SidebarRow | undefined

function folderPath(path: string): string {
  const windows = /^[A-Za-z]:[/\\]/.test(path) || path.startsWith('\\\\')
  return (windows ? path.replaceAll('\\', '/') : path).replace(/\/+$/, '')
}

/** One reveal step. A fold or Show more click needs a fresh render before the next step. */
export function revealStep(findRow: FindRow, target: Target, { items }: WorkspaceList): 'done' | 'retry' {
  const row = findRow(`${target.kind}:${target.id}`)
  if (row !== undefined) {
    row.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' })
    return 'done'
  }

  const workspace = items.find(item => target.kind === 'workspace'
    ? item.workspaceId === target.id
    : item.sessionIds.includes(target.id))
  const groupKey = workspace?.workspaceId ?? ''
  const groups = target.kind === 'session' ? [groupKey] : []
  if (workspace !== undefined) {
    const child = folderPath(workspace.path)
    const ancestors = items.map(item => ({ id: item.workspaceId, path: folderPath(item.path) }))
      .filter(({ path }) => child.startsWith(`${path}/`))
      .sort((a, b) => b.path.length - a.path.length)
    groups.push(...ancestors.map(({ id }) => id))
  }

  for (const key of groups) {
    const group = findRow(`workspace:${key}`)
    if (group === undefined) continue
    if (group.getAttribute('aria-expanded') === 'false') {
      group.click()
      return 'retry'
    }
    // A visible, expanded group means this isn't a collapsed ancestor path.
    break
  }

  if (target.kind === 'session') {
    const more = findRow(`overflow:${groupKey}`)
    if (more?.getAttribute('aria-expanded') === 'false') {
      more.click()
      return 'retry'
    }
  }
  // Flat mode has no workspace header, but shows the selected New Session.
  if (target.kind === 'workspace') {
    findRow(`session:${target.sessionId}`)?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' })
  }
  return 'done'
}

export function createSidebarReveal(doc: Document) {
  const view = doc.defaultView
  let frame: number | undefined
  const cancel = (): void => {
    if (frame !== undefined) view?.cancelAnimationFrame(frame)
    frame = undefined
  }

  const reveal = (target: Target, workspaces: WorkspaceList, isCurrent: () => boolean): void => {
    cancel()
    if (view === null) return
    const deadline = view.performance.now() + 1500
    const step = (now: number): void => {
      frame = undefined
      if (now > deadline || !isCurrent()) return
      // There is no public sidebar reveal action in the host. Limit the fallback
      // to the open workspace list and ignore inert copies used for row animations.
      const list = doc.querySelector('[data-sidebar-scrollport] [data-sidebar-list-area]')
      if (list === null || list.closest('[inert]') !== null) return
      const findRow: FindRow = key => list.querySelector<HTMLElement>(`[data-row-key="${CSS.escape(key)}"]:not([inert], [inert] *)`) ?? undefined
      if (revealStep(findRow, target, workspaces) === 'retry') frame = view.requestAnimationFrame(step)
    }
    frame = view.requestAnimationFrame(step)
  }

  return { reveal, cancel }
}
