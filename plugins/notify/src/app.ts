/**
 * What the Android app asks the host for: a summary, a readable transcript,
 * and the actions behind its buttons.
 * @module dsh-plugin-notify/app
 */
import { clampBytes } from './detail.ts'
import { parseAnswer, type Interactions, type InteractionView } from './interactions.ts'
import type { RunningSession, StatusTracker } from './status.ts'

export const APP_PATHS = {
  summary: '/notify/app/summary',
  transcript: '/notify/app/transcript',
  answer: '/notify/app/answer',
  stop: '/notify/app/stop',
  pause: '/notify/app/pause',
  prompt: '/notify/app/prompt',
} as const

const RECENT_SESSIONS = 30
const TRANSCRIPT_MESSAGES = 60
const MESSAGE_BYTES = 12_000
const TRANSCRIPT_BYTES = 200_000
const MAX_ATTACHMENTS = 10
const PROMPT_TIMEOUT_MS = 60_000
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])

type PromptPart =
  | { type: 'text', text: string }
  | { type: 'image', mediaType: string, data: string, name?: string }
  | { type: 'file', receiptId: string }

interface SummaryRow {
  readonly sessionId: string
  readonly updatedAt: number
  readonly running: boolean
  readonly blank: boolean
  readonly origin?: string
  readonly projections?: { readonly asOfSeq?: number, readonly values?: { readonly title?: unknown } }
}

/** The slice of the host's Session Controller this module calls. */
export interface SessionControllerLike {
  list(request: object, signal: AbortSignal): Promise<{ items: readonly SummaryRow[] }>
  events(request: { address: { kind: 'session', sessionId: string }, maxMessages: number }, signal: AbortSignal): Promise<{
    records: readonly { event: { type: string, seq: number, time: number, data: any } }[]
    hasMore: boolean
  }>
  create(request: { sessionId: string, workspaceId?: string }): Promise<{ sessionId: string }>
  prompt(request: {
    requestId: string, sessionId: string, mode: 'queue' | 'steer', content: readonly PromptPart[], clientTimeZone?: string
  }, signal: AbortSignal): Promise<unknown>
  cancel(request: { sessionId: string }): unknown
  resolveAgent(sessionId: string): Promise<{ agent: unknown } | { error: unknown }>
}

interface WorkspaceLike { readonly id: string, readonly title: string, readonly sessionIds: readonly string[] }

export interface AppDeps {
  readonly interactions: Interactions
  readonly status: Pick<StatusTracker, 'list' | 'ids'>
  controller(): SessionControllerLike | undefined
  uploads(): { upload(agent: unknown, request: { data: string, name?: string }, signal: AbortSignal): Promise<{ receiptId: string }> } | undefined
  workspaces(): { list(): readonly WorkspaceLike[], readonly archivedSessionIds: readonly string[] } | undefined
  pauser(): { isPaused(id: string): boolean, pause(id: string): boolean, resume(id: string): void } | undefined
  /** Whether a Session is stored or live under this id. */
  exists(sessionId: string): Promise<boolean>
}

/** An outcome the app can act on, carried to it as an HTTP status. */
export class AppError extends Error {
  readonly status: number

  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

export interface AppSummary {
  readonly at: number
  readonly running: readonly RunningSession[]
  readonly pending: readonly InteractionView[]
  readonly recent: readonly {
    sessionId: string
    title: string
    workspaceId?: string
    /** Last user activity. Replies do not move it. */
    updatedAt: number
    /** Log position, which any new event moves. */
    revision?: number
    running: boolean
  }[]
  readonly workspaces: readonly { id: string, title: string }[]
  readonly canPause: boolean
}

const textOf = (content: unknown): string => {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content.flatMap(part => part?.type === 'text' && typeof part.text === 'string' ? [part.text] : []).join('\n').trim()
}

/** The person's and the model's words, newest last, within a byte budget. */
export function transcriptMessages(records: readonly { event: { type: string, seq: number, time: number, data: any } }[]) {
  const messages: { seq: number, role: 'user' | 'assistant', text: string, at: number, truncated?: true }[] = []
  let budget = TRANSCRIPT_BYTES
  for (const { event } of [...records].reverse()) {
    const fromUser = event.type === 'user/message' && event.data?.source?.kind === 'user'
    if (!fromUser && event.type !== 'assistant/message') continue
    const full = textOf(fromUser ? event.data.content : event.data?.message?.content)
    if (full === '') continue
    const { text, truncated } = clampBytes(full, Math.min(MESSAGE_BYTES, budget))
    if (text === '') break
    budget -= Buffer.byteLength(text, 'utf8')
    messages.push({ seq: event.seq, role: fromUser ? 'user' : 'assistant', text, at: event.time, ...(truncated ? { truncated } : {}) })
  }
  return messages.reverse()
}

const PERMANENT = new Map([
  ['session/not-found', 404],
  ['workspace/not-found', 404],
  ['session/migration-required', 409],
  ['session/model-unavailable', 409],
  ['session/attachment-invalid', 422],
  ['gateway/bad-request', 422],
])

/** Host errors no retry can fix become 4xx. Everything else stays a 503, which the app's outbox retries. */
function toAppError(error: unknown): AppError {
  if (error instanceof AppError) return error
  const { code, message } = (error ?? {}) as { code?: unknown, message?: unknown }
  return new AppError(PERMANENT.get(String(code)) ?? 503, typeof message === 'string' ? message : String(error))
}

export function createAppService(deps: AppDeps) {
  /** Prompts being delivered, so a retry that overlaps its first attempt joins it. */
  const inflight = new Map<string, Promise<{ sessionId: string }>>()

  const controller = () => {
    const found = deps.controller()
    if (found === undefined) throw new AppError(503, 'the session service is not ready')
    return found
  }
  const attempt = async <T>(task: () => T | Promise<T>): Promise<T> => {
    try {
      return await task()
    } catch (error) {
      throw toAppError(error)
    }
  }

  const targetSession = async (requestId: string, sessionId: string | undefined, workspaceId: string | undefined): Promise<string> => {
    if (sessionId !== undefined) return sessionId
    // Named after the request, so a retry finds the session its first attempt made.
    const named = `session-${requestId}`
    if (await deps.exists(named)) return named
    const created = await controller().create({ sessionId: named, ...(workspaceId === undefined ? {} : { workspaceId }) })
    return created.sessionId
  }

  const deliver = async (body: Record<string, unknown>, requestId: string): Promise<{ sessionId: string }> => {
    const text = typeof body.text === 'string' ? body.text : ''
    const attachments = body.attachments ?? []
    if (!Array.isArray(attachments) || attachments.length > MAX_ATTACHMENTS) throw new AppError(422, `at most ${MAX_ATTACHMENTS} attachments`)
    if (text.trim() === '' && attachments.length === 0) throw new AppError(422, 'the message is empty')
    const signal = AbortSignal.timeout(PROMPT_TIMEOUT_MS)
    const optional = (key: string) => typeof body[key] === 'string' && body[key] !== '' ? body[key] as string : undefined
    const sessionId = await targetSession(requestId, optional('sessionId'), optional('workspaceId'))
    const content: PromptPart[] = text.trim() === '' ? [] : [{ type: 'text', text }]
    let agent: unknown
    for (const item of attachments as Record<string, unknown>[]) {
      if (typeof item?.data !== 'string') throw new AppError(422, 'every attachment needs "data"')
      const name = typeof item.name === 'string' && item.name !== '' ? { name: item.name } : {}
      if (typeof item.mediaType === 'string' && IMAGE_TYPES.has(item.mediaType)) {
        content.push({ type: 'image', mediaType: item.mediaType, data: item.data, ...name })
        continue
      }
      const uploads = deps.uploads()
      if (uploads === undefined) throw new AppError(422, 'this host cannot accept files')
      if (agent === undefined) {
        const resolved = await controller().resolveAgent(sessionId)
        if ('error' in resolved) throw resolved.error
        agent = resolved.agent
      }
      content.push({ type: 'file', receiptId: (await uploads.upload(agent, { data: item.data, ...name }, signal)).receiptId })
    }
    const clientTimeZone = optional('clientTimeZone')
    await controller().prompt({
      requestId,
      sessionId,
      mode: body.mode === 'steer' ? 'steer' : 'queue',
      content,
      ...(clientTimeZone === undefined ? {} : { clientTimeZone }),
    }, signal)
    return { sessionId }
  }

  return {
    summary: (signal: AbortSignal): Promise<AppSummary> => attempt(async () => {
      const registry = deps.workspaces()
      const workspaces = registry?.list() ?? []
      const archived = new Set(registry?.archivedSessionIds ?? [])
      const { items } = await controller().list({}, signal)
      return {
        at: Date.now(),
        running: deps.status.list(),
        pending: deps.interactions.list(),
        recent: items
          .filter(row => !row.blank && row.origin !== 'subagent' && !archived.has(row.sessionId))
          .slice(0, RECENT_SESSIONS)
          .map((row) => {
            const workspace = workspaces.find(entry => entry.sessionIds.includes(row.sessionId))
            const title = row.projections?.values?.title
            return {
              sessionId: row.sessionId,
              title: typeof title === 'string' && title !== '' ? title : workspace?.title ?? 'Untitled',
              ...(workspace === undefined ? {} : { workspaceId: workspace.id }),
              updatedAt: row.updatedAt,
              ...(row.projections?.asOfSeq === undefined ? {} : { revision: row.projections.asOfSeq }),
              running: row.running,
            }
          }),
        workspaces: workspaces.map(({ id, title }) => ({ id, title })),
        canPause: deps.pauser() !== undefined,
      }
    }),

    transcript: (sessionId: string | null, signal: AbortSignal) => attempt(async () => {
      if (sessionId === null || sessionId === '') throw new AppError(400, 'name a session')
      const page = await controller().events({ address: { kind: 'session', sessionId }, maxMessages: TRANSCRIPT_MESSAGES }, signal)
      return { sessionId, messages: transcriptMessages(page.records), hasMore: page.hasMore }
    }),

    answer(body: Record<string, unknown>): { status: 'answered' | 'gone' } {
      if (typeof body.id !== 'string') throw new AppError(400, '"id" is required')
      const answer = parseAnswer(body)
      if (typeof answer === 'string') throw new AppError(400, answer)
      const result = deps.interactions.answer(body.id, answer)
      if ('error' in result) throw new AppError(422, result.error)
      return result
    },

    stop: (body: Record<string, unknown>) => attempt(() => {
      if (typeof body.sessionId !== 'string') throw new AppError(400, '"sessionId" is required')
      controller().cancel({ sessionId: body.sessionId })
      return { stopped: true }
    }),

    /** Pause or resume one session, or every running one when no session is named. */
    pause(body: Record<string, unknown>): { paused: string[] } {
      const pauser = deps.pauser()
      if (pauser === undefined) throw new AppError(501, 'pausing needs dsh-plugin-pause')
      if (typeof body.paused !== 'boolean') throw new AppError(400, '"paused" must be true or false')
      const targets = typeof body.sessionId === 'string' ? [body.sessionId] : deps.status.ids()
      for (const id of targets) {
        if (body.paused) pauser.pause(id)
        else pauser.resume(id)
      }
      return { paused: targets.filter(id => pauser.isPaused(id)) }
    },

    prompt(body: Record<string, unknown>): Promise<{ sessionId: string }> {
      const { requestId } = body
      if (typeof requestId !== 'string' || !UUID.test(requestId)) return Promise.reject(new AppError(400, '"requestId" must be a UUID'))
      const running = inflight.get(requestId)
      if (running !== undefined) return running
      const task = attempt(() => deliver(body, requestId)).finally(() => { inflight.delete(requestId) })
      inflight.set(requestId, task)
      return task
    },
  }
}

export type AppService = ReturnType<typeof createAppService>
