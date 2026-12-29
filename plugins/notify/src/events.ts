/**
 * Host event observers. Every waterfall listener passes the request on and
 * returns the first answer, from the host's own chain or from a device.
 *
 * - Approvals, questions, and plan reviews are reported once they have waited
 *   `graceMs` without an answer, so an answerer that settles them on its own
 *   (auto-review, ACP) never buzzes the phone.
 * - A finished turn is reported `debounceMs` after its agent goes idle. A new
 *   turn inside that window (a goal round, a queued message) replaces it, so a
 *   chain of turns reports once.
 * @module dsh-plugin-notify/events
 */
import { callDetail, clampBytes, createCallIndex, DETAIL_LIMIT } from './detail.ts'
import { approvalOutcome, questionOutcome, questionViews, type Interactions, type InteractionView, type QuestionItem } from './interactions.ts'
import { truncate, type NotifyEvent } from './policy.ts'
import type { StatusTracker } from './status.ts'

const DETAIL_MAX = 140

/** The slice of a host Session these observers read. */
export interface SessionLike {
  readonly id: string
  readonly header?: { readonly origin?: string, readonly delegationDepth?: number }
}

interface AgentLike { readonly session?: SessionLike }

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
  readonly interactions: Interactions
  readonly status: Pick<StatusTracker, 'started' | 'stopped' | 'observe'>
  /** A pushed notification no longer applies: its request was settled or its session moved on. */
  readonly onSettled?: (event: NotifyEvent) => void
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

/** Classify a `user-questions/request`. A fixed allow or reject question is an approval. */
export function questionKind(questions: readonly QuestionItem[] | undefined): 'approval' | 'plan' | 'question' {
  const kind = questions?.length === 1 ? questions[0]?.intent?.kind : undefined
  return kind === 'plan-review' ? 'plan' : kind === 'approval' ? 'approval' : 'question'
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
  const { graceMs, debounceMs, label, dispatch, interactions: open, status } = options
  const settled = options.onSettled ?? (() => {})
  const now = options.now ?? Date.now
  const log = options.log ?? (() => {})

  const calls = createCallIndex()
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

  /** Tracks a request until it is settled, accepting an answer from a device meanwhile. */
  const observe = async <T>(
    session: SessionLike | undefined,
    request: { signal?: AbortSignal },
    describe: (session: SessionLike) => { view: Omit<InteractionView, 'id' | 'sessionId' | 'label' | 'at'>, detail?: string | undefined },
    resolve: Parameters<Interactions['race']>[2],
    next: () => Promise<T>,
  ): Promise<T> => {
    let described: { view: Omit<InteractionView, 'id'>, detail?: string | undefined }
    try {
      if (session === undefined) return next()
      const { view, detail } = describe(session)
      described = { view: { ...view, sessionId: session.id, label: label(session), at: now() }, detail }
    } catch (error) {
      log(`notify: could not observe a request: ${(error as Error).message}`)
      return next()
    }
    const { view, detail } = described
    let entry: Tracked | undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      return await open.race(view, request, resolve, next, (id) => {
        const { kind, sessionId, at } = view
        const tracked: Tracked = {
          event: { kind, sessionId, label: view.label, ...(detail === undefined ? {} : { detail }), interaction: { ...view, id }, at },
          state: 'waiting',
        }
        entry = tracked
        interactions.add(tracked)
        timer = later(graceMs, () => fire(tracked))
      })
    } finally {
      cancel(timer)
      if (entry !== undefined) {
        interactions.delete(entry)
        if (entry.state === 'sent' || entry.state === 'dispatching') settled(entry.event)
      }
    }
  }

  const clamped = (detail: string | undefined) => {
    if (detail === undefined) return {}
    const { text, truncated } = clampBytes(detail, DETAIL_LIMIT)
    return { detail: text, ...(truncated ? { detailTruncated: true as const } : {}) }
  }

  ctx.on('approval/request', (
    request: { agent?: AgentLike, toolName?: unknown, reason?: unknown, callId?: unknown, signal?: AbortSignal },
    next: () => Promise<unknown>,
  ) => observe(request?.agent?.session, request, (session) => {
    const tool = typeof request.toolName === 'string' ? request.toolName : undefined
    const reason = typeof request.reason === 'string' && request.reason.trim() !== '' ? request.reason : undefined
    return {
      view: {
        kind: 'approval',
        ...(tool === undefined ? {} : { tool }),
        ...(reason === undefined ? {} : { reason }),
        ...clamped(callDetail(calls.arguments(session.id, request.callId))),
      },
      detail: tool === undefined ? undefined : truncate(reason === undefined ? tool : `${tool}, ${reason}`, DETAIL_MAX),
    }
  }, approvalOutcome, next), { prepend: true })

  ctx.on('user-questions/request', (
    request: { agent?: AgentLike, questions?: readonly QuestionItem[], signal?: AbortSignal },
    next: () => Promise<unknown>,
  ) => {
    const questions = request?.questions ?? []
    return observe(request?.agent?.session, request, () => {
      const kind = questionKind(questions)
      const first = questions[0]
      const detail = typeof first?.detail === 'string' && questions.length === 1 ? first.detail : undefined
      return {
        view: {
          kind,
          ...clamped(detail),
          ...(kind === 'question' ? { questions: questionViews(questions) } : {}),
        },
        detail: kind !== 'plan' && typeof first?.question === 'string' ? truncate(first.question, DETAIL_MAX) : undefined,
      }
    }, body => questionOutcome(questions, body), next)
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
      calls.observe(session.id, event)
      if (isChild(session)) return
      status.observe(session.id, event)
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
      status.started(session.id)
      cancel(endTimers.get(session.id))
      endTimers.delete(session.id)
      const tracked = ends.get(session.id)
      // A new turn makes an unreported end stale. One already pushed stays for dedupe only.
      if (tracked !== undefined && tracked.state !== 'dispatching') {
        ends.delete(session.id)
        if (tracked.state === 'sent') settled(tracked.event)
      }
    } else if (payload.status === 'idle') {
      running.delete(session.id)
      status.stopped(session.id)
      if (ends.get(session.id)?.state === 'waiting') scheduleEnd(session.id)
    }
  }, { global: true })

  ctx.on('agent/disposed', (payload: { agent?: AgentLike }) => {
    const session = payload?.agent?.session
    if (session === undefined) return
    calls.forget(session.id)
    running.delete(session.id)
    status.stopped(session.id)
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
