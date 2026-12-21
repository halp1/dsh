/**
 * Pure decisions: whether an event is sent, what a notification says, and the
 * single catch-up notification sent when the Mac becomes unattended.
 * @module dsh-plugin-notify/policy
 */

export const MODES = ['off', 'auto', 'always'] as const
export type Mode = typeof MODES[number]

export const EVENT_KINDS = ['approval', 'plan', 'question', 'completed', 'failed'] as const
export type EventKind = typeof EVENT_KINDS[number]
export type EventToggles = Readonly<Record<EventKind, boolean>>

export const DEFAULT_EVENTS: EventToggles = Object.freeze({
  approval: true,
  plan: true,
  question: true,
  completed: true,
  failed: true,
})

export const HEADINGS: Readonly<Record<EventKind, string>> = {
  approval: 'Approval needed',
  plan: 'Plan ready for review',
  question: 'Question',
  completed: 'Finished',
  failed: 'Turn failed',
}

export interface Presence {
  /** Whether lid and lock state could be read on this host. */
  readonly supported: boolean
  readonly lidClosed: boolean
  readonly screenLocked: boolean
}

export const isAway = (presence: Presence): boolean =>
  presence.supported && (presence.lidClosed || presence.screenLocked)

/** One thing worth telling the user about. */
export interface NotifyEvent {
  readonly kind: EventKind
  readonly sessionId: string
  /** Session or workspace title. */
  readonly label: string
  /** Event detail, such as the tool name or question text. */
  readonly detail?: string
  readonly at: number
}

/** What the service worker receives. */
export interface Payload {
  readonly title: string
  readonly body: string
  readonly tag: string
  readonly url: string
  readonly kind: EventKind | 'catch-up' | 'test'
}

/**
 * Decide whether an event is pushed now.
 * @param presence - only read in auto mode.
 */
export function shouldSend(mode: Mode, events: EventToggles, kind: EventKind, presence: () => Presence): boolean {
  if (mode === 'off' || !events[kind]) return false
  if (mode === 'always') return true
  return isAway(presence())
}

export const sessionUrl = (sessionId: string): string => `/?notify-session=${encodeURIComponent(sessionId)}`

export function truncate(text: string, max: number): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length <= max ? flat : `${flat.slice(0, max - 1).trimEnd()}…`
}

export function toPayload(event: NotifyEvent): Payload {
  const heading = HEADINGS[event.kind]
  return {
    title: event.label,
    body: event.detail ? `${heading}: ${event.detail}` : heading,
    tag: `session:${event.sessionId}`,
    url: sessionUrl(event.sessionId),
    kind: event.kind,
  }
}

/**
 * Fold everything still waiting into at most one notification.
 * @param items - waiting interactions and recent turn ends not yet pushed.
 * @returns undefined when nothing is waiting.
 */
export function catchUp(items: readonly NotifyEvent[], events: EventToggles): Payload | undefined {
  const wanted = items.filter(item => events[item.kind])
  if (wanted.length === 0) return undefined
  const sessions = new Map<string, NotifyEvent>()
  for (const item of [...wanted].sort((a, b) => a.at - b.at)) sessions.set(item.sessionId, item)
  if (sessions.size === 1) return toPayload([...sessions.values()][0]!)
  const labels = [...sessions.values()].map(item => item.label)
  return {
    title: `${sessions.size} sessions need you`,
    body: truncate(labels.join(', '), 200),
    tag: 'catch-up',
    url: '/',
    kind: 'catch-up',
  }
}

/**
 * Suppresses repeats of the same kind for the same session inside a window,
 * so a burst of approvals in one turn buzzes once.
 */
export function createDeduper(windowMs: number) {
  const last = new Map<string, number>()
  return {
    admit(event: NotifyEvent): boolean {
      const key = `${event.sessionId}\u0000${event.kind}`
      const previous = last.get(key)
      if (previous !== undefined && event.at - previous < windowMs) return false
      last.set(key, event.at)
      for (const [entry, at] of last) if (event.at - at >= windowMs) last.delete(entry)
      return true
    },
  }
}
