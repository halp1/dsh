/**
 * What every running top-level session is doing, and when a phone showing it
 * should hear about a change.
 * @module dsh-plugin-notify/status
 */
import { callActivity } from './detail.ts'
import { truncate } from './policy.ts'

export interface RunningSession {
  readonly sessionId: string
  readonly label: string
  readonly startedAt: number
  readonly step: number
  readonly activity?: string
  readonly todos?: { readonly done: number, readonly total: number }
  readonly paused?: true
}

interface Entry { startedAt: number, step: number, activity?: string, todos?: { done: number, total: number } }

const ACTIVITY_MAX = 80

/** `major` changes alter what the user would act on. `minor` ones only say what a step is doing. */
export type ChangeWeight = 'major' | 'minor'

export function createStatusTracker(options: {
  label: (sessionId: string) => string
  isPaused: (sessionId: string) => boolean
  onChange: (weight: ChangeWeight) => void
  now?: () => number
}) {
  const now = options.now ?? Date.now
  const running = new Map<string, Entry>()

  return {
    started(sessionId: string): void {
      if (running.has(sessionId)) return
      running.set(sessionId, { startedAt: now(), step: 0 })
      options.onChange('major')
    },
    stopped(sessionId: string): void {
      if (running.delete(sessionId)) options.onChange('major')
    },
    observe(sessionId: string, event: { type?: string, data?: any }): void {
      const entry = running.get(sessionId)
      if (entry === undefined) return
      if (event.type === 'step/start' && typeof event.data?.step === 'number') {
        entry.step = event.data.step
      } else if (event.type === 'tool/call' && typeof event.data?.name === 'string') {
        entry.activity = truncate(callActivity(event.data.name, event.data.arguments), ACTIVITY_MAX)
        options.onChange('minor')
      } else if (event.type === 'todo/write' && Array.isArray(event.data?.todos)) {
        const todos = event.data.todos as { status?: unknown, content?: unknown }[]
        entry.todos = { done: todos.filter(todo => todo.status === 'completed').length, total: todos.length }
        const current = todos.find(todo => todo.status === 'in_progress')?.content
        if (typeof current === 'string') entry.activity = truncate(current, ACTIVITY_MAX)
        options.onChange('major')
      }
    },
    ids: (): string[] => [...running.keys()],
    list: (): RunningSession[] => [...running].map(([sessionId, { todos, ...entry }]) => ({
      sessionId,
      label: options.label(sessionId),
      ...entry,
      ...(todos === undefined || todos.total === 0 ? {} : { todos: { ...todos } }),
      ...(options.isPaused(sessionId) ? { paused: true as const } : {}),
    })),
  }
}

export type StatusTracker = ReturnType<typeof createStatusTracker>

/**
 * Spaces out status pushes. A major change goes out after a short debounce, a
 * minor one waits for `minorMs`, and an unchanged status repeats every
 * `repeatMs` so the phone can drop a status that stops arriving.
 */
export function createStatusPusher(options: {
  /** Send the current status. Resolves whether a repeat is worth scheduling. */
  push: () => Promise<boolean>
  debounceMs?: number
  majorMs?: number
  minorMs?: number
  repeatMs?: number
  now?: () => number
}) {
  const { push, debounceMs = 1000, majorMs = 5000, minorMs = 20_000, repeatMs = 300_000, now = Date.now } = options
  let timer: ReturnType<typeof setTimeout> | undefined
  let dueAt = Infinity
  let lastAt = -Infinity
  let disposed = false

  const schedule = (at: number) => {
    if (disposed || at >= dueAt) return
    clearTimeout(timer)
    dueAt = at
    timer = setTimeout(() => { void run() }, Math.max(0, at - now()))
    timer.unref?.()
  }
  const run = async () => {
    dueAt = Infinity
    lastAt = now()
    if (await push().catch(() => false)) schedule(lastAt + repeatMs)
  }

  return {
    changed(weight: ChangeWeight): void {
      schedule(Math.max(now() + debounceMs, lastAt + (weight === 'major' ? majorMs : minorMs)))
    },
    dispose(): void {
      disposed = true
      clearTimeout(timer)
    },
  }
}
