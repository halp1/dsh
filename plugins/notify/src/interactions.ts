/**
 * Requests waiting on a person, and answering them from another device.
 *
 * DSH shows a request in every open browser and takes the first answer. An
 * answer given here wins the same race: it settles the request and aborts the
 * signal the browsers were given, which closes their cards.
 * @module dsh-plugin-notify/interactions
 */
import { randomUUID } from 'node:crypto'

export interface QuestionOption { readonly label: string, readonly description?: string }

export interface QuestionIntent {
  readonly kind?: unknown
  readonly approve?: unknown
  readonly reject?: unknown
}

export interface QuestionItem {
  readonly id?: unknown
  readonly question?: unknown
  readonly header?: unknown
  readonly detail?: unknown
  readonly options?: readonly QuestionOption[]
  readonly multiSelect?: boolean
  readonly intent?: QuestionIntent
}

export interface QuestionView {
  readonly id: string
  readonly question: string
  readonly header?: string
  readonly options: readonly QuestionOption[]
  readonly multiSelect: boolean
}

export interface InteractionView {
  readonly id: string
  readonly kind: 'approval' | 'plan' | 'question'
  readonly sessionId: string
  readonly label: string
  readonly tool?: string
  readonly reason?: string
  /** The command, change, or plan being decided. */
  readonly detail?: string
  readonly detailTruncated?: true
  readonly questions?: readonly QuestionView[]
  readonly at: number
}

export interface AnswerItem { readonly id: string, readonly selected: string[], readonly custom?: string }

export type AnswerRequest =
  | { readonly decision: 'approve' | 'deny', readonly text?: string }
  | { readonly text: string }
  | { readonly answers: readonly AnswerItem[] }

/** `gone`: already answered elsewhere, or withdrawn. */
export type AnswerResult = { readonly status: 'answered' | 'gone' } | { readonly error: string }

interface Pending {
  readonly view: InteractionView
  readonly resolve: (body: AnswerRequest) => { value: unknown } | { error: string }
  readonly settle: (value: unknown) => void
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** Validate an answer body from the wire. */
export function parseAnswer(body: Record<string, unknown>): AnswerRequest | string {
  const text = typeof body.text === 'string' && body.text.trim() !== '' ? body.text.trim() : undefined
  if (body.decision !== undefined) {
    if (body.decision !== 'approve' && body.decision !== 'deny') return '"decision" must be approve or deny'
    return { decision: body.decision, ...(text === undefined ? {} : { text }) }
  }
  if (body.answers !== undefined) {
    if (!Array.isArray(body.answers)) return '"answers" must be a list'
    const answers: AnswerItem[] = []
    for (const item of body.answers) {
      if (!isObject(item) || typeof item.id !== 'string') return 'every answer needs an "id"'
      const selected = item.selected ?? []
      if (!Array.isArray(selected) || !selected.every(label => typeof label === 'string')) return '"selected" must list option labels'
      const custom = typeof item.custom === 'string' && item.custom.trim() !== '' ? item.custom.trim() : undefined
      answers.push({ id: item.id, selected, ...(custom === undefined ? {} : { custom }) })
    }
    return { answers }
  }
  return text === undefined ? 'send "decision", "text", or "answers"' : { text }
}

/** Map a decision on an approval to its outcome. */
export function approvalOutcome(body: AnswerRequest): { value: unknown } | { error: string } {
  if (!('decision' in body)) return { error: 'an approval takes a "decision"' }
  if (body.text !== undefined) return { error: 'an approval takes no text' }
  return { value: body.decision === 'approve' ? 'allowed-once' : 'rejected' }
}

/** Map an answer body to the batch `user-questions/request` returns. */
export function questionOutcome(questions: readonly QuestionItem[], body: AnswerRequest): { value: { answers: AnswerItem[] } } | { error: string } {
  const only = questions.length === 1 ? questions[0] : undefined
  const id = typeof only?.id === 'string' ? only.id : undefined
  const intent = only?.intent
  if ('decision' in body) {
    if (id === undefined || typeof intent?.approve !== 'string') return { error: 'this question takes an answer, not a decision' }
    if (body.decision === 'approve') {
      if (body.text !== undefined) return { error: 'an approval takes no text' }
      return { value: { answers: [{ id, selected: [intent.approve] }] } }
    }
    if (intent.kind === 'approval') {
      if (typeof intent.reject !== 'string') return { error: 'this question names no reject option' }
      return { value: { answers: [{ id, selected: [intent.reject] }] } }
    }
    if (body.text !== undefined) return { value: { answers: [{ id, selected: [], custom: body.text }] } }
    const decline = only?.options?.find(option => option.label !== intent.approve)?.label
    return { value: { answers: [{ id, selected: decline === undefined ? [] : [decline] }] } }
  }
  if (intent?.kind === 'approval') return { error: 'an approval takes a "decision"' }
  if ('text' in body) {
    if (id === undefined) return { error: 'answer each question by id' }
    return { value: { answers: [{ id, selected: [], custom: body.text }] } }
  }
  const byId = new Map(body.answers.map(answer => [answer.id, answer]))
  if (byId.size !== body.answers.length || byId.size !== questions.length) return { error: 'answer every question exactly once' }
  for (const question of questions) {
    const answer = byId.get(question.id as string)
    if (answer === undefined) return { error: 'answer every question exactly once' }
    const labels = new Set((question.options ?? []).map(option => option.label))
    if (!answer.selected.every(label => labels.has(label))) return { error: 'an answer names an option that was not offered' }
    if (question.multiSelect !== true && answer.selected.length + (answer.custom === undefined ? 0 : 1) > 1) {
      return { error: 'that question takes one answer' }
    }
    if (answer.selected.length === 0 && answer.custom === undefined) return { error: 'answer every question exactly once' }
  }
  return { value: { answers: [...body.answers] } }
}

export function questionViews(questions: readonly QuestionItem[]): QuestionView[] {
  return questions.filter(item => typeof item.id === 'string').map(item => ({
    id: item.id as string,
    question: typeof item.question === 'string' ? item.question : '',
    ...(typeof item.header === 'string' ? { header: item.header } : {}),
    options: (item.options ?? []).map(({ label, description }) => ({ label, ...(description === undefined ? {} : { description }) })),
    multiSelect: item.multiSelect === true,
  }))
}

/**
 * Give `request` a signal this module can abort as well. Every listener of a
 * waterfall receives the same request object, so replacing the field before
 * `next()` is what reaches the browsers.
 * @returns undefined when the host passed an object that cannot be changed.
 */
function linkSignal(request: { signal?: AbortSignal | undefined }): AbortController | undefined {
  const controller = new AbortController()
  const signal = request.signal === undefined ? controller.signal : AbortSignal.any([request.signal, controller.signal])
  return Reflect.set(request, 'signal', signal) ? controller : undefined
}

export function createInteractions(options: { onChange?: () => void } = {}) {
  const pending = new Map<string, Pending>()
  const changed = () => options.onChange?.()

  return {
    /**
     * Run the rest of the chain while also accepting an answer from `answer()`.
     * @returns whichever answer arrives first.
     */
    async race<T>(
      view: Omit<InteractionView, 'id'>,
      request: { signal?: AbortSignal | undefined },
      resolve: Pending['resolve'],
      next: () => Promise<T>,
      onOpen: (id: string) => void,
    ): Promise<T> {
      const caller = request.signal
      const controller = linkSignal(request)
      if (controller === undefined) return next()
      const id = randomUUID()
      const answered = Promise.withResolvers<T>()
      pending.set(id, { view: { ...view, id }, resolve, settle: value => answered.resolve(value as T) })
      const withdraw = () => { if (pending.delete(id)) changed() }
      caller?.addEventListener('abort', withdraw, { once: true })
      onOpen(id)
      changed()
      const chain = next()
      // Rejects once an answer here withdraws the request from the browsers.
      chain.catch(() => {})
      try {
        return await Promise.race([answered.promise, chain])
      } finally {
        caller?.removeEventListener('abort', withdraw)
        pending.delete(id)
        controller.abort(new Error('answered on another device'))
        changed()
      }
    },
    answer(id: string, body: AnswerRequest): AnswerResult {
      const entry = pending.get(id)
      if (entry === undefined) return { status: 'gone' }
      const outcome = entry.resolve(body)
      if ('error' in outcome) return outcome
      pending.delete(id)
      entry.settle(outcome.value)
      return { status: 'answered' }
    },
    get: (id: string): InteractionView | undefined => pending.get(id)?.view,
    list: (): InteractionView[] => [...pending.values()].map(entry => entry.view),
  }
}

export type Interactions = ReturnType<typeof createInteractions>
