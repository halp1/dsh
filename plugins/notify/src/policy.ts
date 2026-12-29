/**
 * Pure decisions: whether an event is sent, what a notification says, and the
 * single catch-up notification sent when the Mac becomes unattended.
 * @module dsh-plugin-notify/policy
 */

import { clampBytes } from './detail.ts'
import type { InteractionView, QuestionView } from './interactions.ts'
import type { RunningSession } from './status.ts'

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
  /** The request behind an approval, plan, or question that can be answered from a device. */
  readonly interaction?: InteractionView
  readonly at: number
}

/** What the service worker receives. */
export interface Payload {
  readonly title: string
  readonly body: string
  readonly tag: string
  readonly url: string
  readonly kind: EventKind | 'catch-up' | 'test' | 'offline'
  /** Present when the notification may answer the request itself. */
  readonly interactionId?: string
  readonly actions?: readonly { readonly action: 'approve' | 'deny', readonly title: string }[]
}

/** What the Android app receives. */
export type AppPayload =
  | {
    readonly type: 'event'
    readonly kind: EventKind
    readonly sessionId: string
    readonly title: string
    readonly body: string
    readonly at: number
    /** Part of a burst that already alerted. */
    readonly quiet?: true
    readonly interaction?: AppInteraction
  }
  /** Withdraw a request's notification, or a session's finished-turn notification. */
  | { readonly type: 'clear', readonly interactionId?: string, readonly sessionId?: string }
  | { readonly type: 'status', readonly at: number, readonly running: readonly RunningSession[], readonly more: number }
  | { readonly type: 'offline', readonly count: number }
  | { readonly type: 'test' }

export interface AppInteraction {
  readonly id: string
  readonly tool?: string
  readonly reason?: string
  readonly detail?: string
  readonly detailTruncated?: true
  readonly questions?: readonly QuestionView[]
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

const WEB_DETAIL_BYTES = 700

const bodyOf = (event: NotifyEvent): string => {
  const heading = HEADINGS[event.kind]
  return event.detail ? `${heading}: ${event.detail}` : heading
}

/**
 * The browser notification. An approval offers Approve only when the
 * notification shows the whole call, so nothing unseen can be approved.
 */
export function toPayload(event: NotifyEvent): Payload {
  const base = {
    title: event.label,
    body: bodyOf(event),
    tag: `session:${event.sessionId}`,
    url: sessionUrl(event.sessionId),
    kind: event.kind,
  }
  const request = event.interaction
  if (event.kind !== 'approval' || request === undefined) return base
  const deny = { action: 'deny', title: 'Deny' } as const
  if (request.detail === undefined || request.detailTruncated) return { ...base, interactionId: request.id, actions: [deny] }
  const shown = clampBytes(request.detail, WEB_DETAIL_BYTES)
  return {
    ...base,
    body: `${base.body}\n${shown.text}${shown.truncated ? '…' : ''}`,
    interactionId: request.id,
    actions: shown.truncated ? [deny] : [{ action: 'approve', title: 'Approve' }, deny],
  }
}

/** Push services cap a message near 4096 bytes, encryption included. */
export const MAX_PAYLOAD_BYTES = 3600

const sizeOf = (payload: AppPayload): number => Buffer.byteLength(JSON.stringify(payload), 'utf8')

/** The app notification, with its detail cut until the message fits. */
export function toAppPayload(event: NotifyEvent, quiet = false): AppPayload {
  const base = {
    type: 'event',
    kind: event.kind,
    sessionId: event.sessionId,
    title: event.label,
    body: event.detail ?? HEADINGS[event.kind],
    at: event.at,
    ...(quiet ? { quiet: true as const } : {}),
  } as const
  const request = event.interaction
  if (request === undefined) return base
  const { id, tool, detail, detailTruncated } = request
  const reason = request.reason === undefined ? undefined : truncate(request.reason, 300)
  const build = (limit: number, questions: boolean): AppPayload => {
    const shown = detail === undefined ? undefined : clampBytes(detail, limit)
    return {
      ...base,
      interaction: {
        id,
        ...(tool === undefined ? {} : { tool }),
        ...(reason === undefined ? {} : { reason }),
        ...(shown === undefined ? {} : { detail: shown.text }),
        ...(shown?.truncated || detailTruncated ? { detailTruncated: true as const } : {}),
        ...(questions && request.questions !== undefined ? { questions: request.questions } : {}),
      },
    }
  }
  for (let limit = 3000; limit >= 100; limit = Math.floor(limit / 2)) {
    const payload = build(limit, true)
    if (sizeOf(payload) <= MAX_PAYLOAD_BYTES) return payload
  }
  return build(100, false)
}

const STATUS_SESSIONS = 6

export const statusPayload = (running: readonly RunningSession[], at: number): AppPayload => ({
  type: 'status',
  at,
  running: running.slice(0, STATUS_SESSIONS).map(session => ({ ...session, label: truncate(session.label, 60) })),
  more: Math.max(0, running.length - STATUS_SESSIONS),
})

export const offlinePayload = (count: number): Payload => ({
  title: 'Mac went offline',
  body: count === 1 ? '1 session was running' : `${count} sessions were running`,
  tag: 'offline',
  url: '/',
  kind: 'offline',
})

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
