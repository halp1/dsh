/**
 * Host event observers. They only watch: every waterfall listener passes the
 * request on and returns the answer it got, unchanged.
 *
 * - Approvals, questions, and plan reviews are reported once they have waited
 *   `graceMs` without an answer, so an answerer that settles them on its own
 *   (auto-review, ACP) never buzzes the phone.
 * - A finished turn is reported `debounceMs` after its agent goes idle. A new
 *   turn inside that window (a goal round, a queued message) replaces it, so a
 *   chain of turns reports once.
 * @module dsh-plugin-notify/events
 */
import { truncate, type EventKind, type NotifyEvent } from './policy.ts'

const DETAIL_MAX = 140

/** The slice of a host Session these observers read. */
export interface SessionLike {
  readonly id: string
  readonly header?: { readonly origin?: string, readonly delegationDepth?: number }
}

interface AgentLike { readonly session?: SessionLike }

interface QuestionItem { readonly question?: unknown, readonly intent?: { readonly kind?: unknown } }

export interface ObserverCtx {
  on(name: string, listener: (...args: any[]) => any, options?: { prepend?: boolean, global?: boolean }): unknown
}

export interface ObserverOptions {
  readonly graceMs: number
  readonly debounceMs: number
  /** Display label for a session. */
  readonly label: (session: SessionLike) => string
  /** Push one event if the mode allows it. Resolves whether it was sent. */
  readonly dispatch: (event: NotifyEvent) => Promise<boolean>
  readonly now?: () => number
  readonly log?: (message: string) => void
}

/**
 * `held`: due, but the mode declined to send it, so a later catch-up may.
 * `waiting`: still inside the grace or debounce window.
 */
type State = 'waiting' | 'dispatching' | 'sent' | 'held'

interface Tracked {
  event: NotifyEvent
  state: State
}

const isChild = (session: SessionLike | undefined): boolean =>
  session?.header?.origin === 'subagent' || (session?.header?.delegationDepth ?? 0) > 0

function textOf(content: unknown): string | undefined {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return undefined
  const text = content
    .filter((part): part is { type: 'text', text: string } => part?.type === 'text' && typeof part.text === 'string')
    .map(part => part.text)
    .join('\n')
  return text.trim() === '' ? undefined : text
}

/** Classify a `user-questions/request` as a plan review or a question. */
export function questionKind(questions: readonly QuestionItem[] | undefined): 'plan' | 'question' {
  return questions?.length === 1 && questions[0]?.intent?.kind === 'plan-review' ? 'plan' : 'question'
}

/** Map a `turn/end` reason to what gets reported. */
export function endOutcome(reason: { kind?: unknown } | undefined): 'completed' | 'failed' | undefined {
  switch (reason?.kind) {
    case 'completed': return 'completed'
    case 'error':
    case 'max-tokens': return 'failed'
    default: return undefined
  }
}

function failureDetail(reason: { kind?: unknown, error?: { message?: unknown } } | undefined): string | undefined {
  if (reason?.kind === 'max-tokens') return 'hit the output token limit'
  return typeof reason?.error?.message === 'string' ? truncate(reason.error.message, DETAIL_MAX) : undefined
}

export type Observers = ReturnType<typeof installObservers>

export function installObservers(ctx: ObserverCtx, options: ObserverOptions) {
  const { graceMs, debounceMs, label, dispatch } = options
  const now = options.now ?? Date.now
  const log = options.log ?? (() => {})

  const interactions = new Set<Tracked>()
  const ends = new Map<string, Tracked>()
  const lastText = new Map<string, string>()
  const endTimers = new Map<string, ReturnType<typeof setTimeout>>()
  const running = new Set<string>()
  const timers = new Set<ReturnType<typeof setTimeout>>()

  const later = (ms: number, fn: () => void) => {
    const timer = setTimeout(() => {
      timers.delete(timer)
      fn()
    }, ms)
    timer.unref?.()
    timers.add(timer)
    return timer
  }
  const cancel = (timer: ReturnType<typeof setTimeout> | undefined) => {
    if (timer === undefined) return
    clearTimeout(timer)
    timers.delete(timer)
  }

  const fire = (tracked: Tracked) => {
    tracked.state = 'dispatching'
    dispatch(tracked.event).then(
      (sent) => { if (tracked.state === 'dispatching') tracked.state = sent ? 'sent' : 'held' },
      (error: unknown) => {
        tracked.state = 'held'
        log(`notify: dispatch failed: ${(error as Error)?.message ?? error}`)
      },
    )
  }

  const observe = async <T>(kind: EventKind, session: SessionLike | undefined, detail: string | undefined, next: () => Promise<T>): Promise<T> => {
    let tracked: Tracked | undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      if (session !== undefined) {
        const event: NotifyEvent = {
          kind,
          sessionId: session.id,
          label: label(session),
          ...(detail === undefined ? {} : { detail }),
          at: now(),
        }
        const entry: Tracked = { event, state: 'waiting' }
        tracked = entry
        interactions.add(entry)
        timer = later(graceMs, () => fire(entry))
      }
    } catch (error) {
      log(`notify: could not observe a ${kind} request: ${(error as Error).message}`)
    }
    try {
      return await next()
    } finally {
      cancel(timer)
      if (tracked !== undefined) interactions.delete(tracked)
    }
  }

  ctx.on('approval/request', (request: { agent?: AgentLike, toolName?: unknown, reason?: unknown }, next: () => Promise<unknown>) => {
    const tool = typeof request?.toolName === 'string' ? request.toolName : undefined
    const reason = typeof request?.reason === 'string' && request.reason.trim() !== '' ? request.reason : undefined
    const detail = tool === undefined ? undefined : truncate(reason === undefined ? tool : `${tool}, ${reason}`, DETAIL_MAX)
    return observe('approval', request?.agent?.session, detail, next)
  }, { prepend: true })

  ctx.on('user-questions/request', (request: { agent?: AgentLike, questions?: readonly QuestionItem[] }, next: () => Promise<unknown>) => {
    const kind = questionKind(request?.questions)
    const text = request?.questions?.[0]?.question
    const detail = kind === 'question' && typeof text === 'string' ? truncate(text, DETAIL_MAX) : undefined
    return observe(kind, request?.agent?.session, detail, next)
  }, { prepend: true })

  const scheduleEnd = (sessionId: string) => {
    cancel(endTimers.get(sessionId))
    endTimers.set(sessionId, later(debounceMs, () => {
      endTimers.delete(sessionId)
      const tracked = ends.get(sessionId)
      if (tracked === undefined || tracked.state !== 'waiting' || running.has(sessionId)) return
      fire(tracked)
    }))
  }

  ctx.on('session/event', (session: SessionLike, event: { type?: string, data?: any }) => {
    try {
      if (isChild(session)) return
      if (event?.type === 'assistant/message') {
        const text = textOf(event.data?.message?.content)
        if (text !== undefined) lastText.set(session.id, text)
        return
      }
      if (event?.type !== 'turn/end') return
      const reason = event.data?.reason
      const outcome = endOutcome(reason)
      if (outcome === undefined) {
        ends.delete(session.id)
        cancel(endTimers.get(session.id))
        return
      }
      const text = outcome === 'completed' ? lastText.get(session.id) : failureDetail(reason)
      lastText.delete(session.id)
      ends.set(session.id, {
        state: 'waiting',
        event: {
          kind: outcome,
          sessionId: session.id,
          label: label(session),
          ...(text === undefined ? {} : { detail: truncate(text, DETAIL_MAX) }),
          at: now(),
        },
      })
      scheduleEnd(session.id)
    } catch (error) {
      log(`notify: could not observe a session event: ${(error as Error).message}`)
    }
  })

  ctx.on('agent/status', (payload: { agent?: AgentLike, status?: string }) => {
    const session = payload?.agent?.session
    if (session === undefined || isChild(session)) return
    if (payload.status === 'running') {
      running.add(session.id)
      cancel(endTimers.get(session.id))
      endTimers.delete(session.id)
      const tracked = ends.get(session.id)
      // A new turn makes an unreported end stale. One already pushed stays for dedupe only.
      if (tracked !== undefined && tracked.state !== 'dispatching') ends.delete(session.id)
    } else if (payload.status === 'idle') {
      running.delete(session.id)
      if (ends.get(session.id)?.state === 'waiting') scheduleEnd(session.id)
    }
  }, { global: true })

  return {
    /**
     * Everything due that the mode held back: unanswered interactions past
     * their grace period, and turn ends within `windowMs`.
     */
    held(windowMs: number): NotifyEvent[] {
      const cutoff = now() - windowMs
      return [
        ...[...interactions].filter(entry => entry.state === 'held').map(entry => entry.event),
        ...[...ends.values()].filter(entry => entry.state === 'held' && entry.event.at >= cutoff).map(entry => entry.event),
      ]
    },
    /** Record that a catch-up covered these events. */
    markSent(events: readonly NotifyEvent[]): void {
      const covered = new Set(events)
      for (const entry of [...interactions, ...ends.values()]) {
        if (covered.has(entry.event)) entry.state = 'sent'
      }
    },
    dispose(): void {
      for (const timer of timers) clearTimeout(timer)
      timers.clear()
    },
  }
}
