/**
 * Turns a tool call into the text a person needs to judge it on a phone.
 * @module dsh-plugin-notify/detail
 */

/** Longest detail kept on the host and served to the app. */
export const DETAIL_LIMIT = 16_000

const text = (value: unknown): string | undefined => typeof value === 'string' && value !== '' ? value : undefined
const prefixed = (mark: string, value: string): string => value.split('\n').map(line => `${mark} ${line}`).join('\n')

function parse(raw: unknown): unknown {
  if (typeof raw !== 'string') return raw
  try {
    return JSON.parse(raw)
  } catch {
    return raw
  }
}

/**
 * The exact effect of a call: its command, program, patch, or changed text.
 * Arguments of an unknown shape are shown whole rather than summarized.
 */
export function callDetail(rawArguments: unknown): string | undefined {
  const args = parse(rawArguments)
  if (typeof args === 'string') return text(args)
  if (typeof args !== 'object' || args === null || Array.isArray(args)) return undefined
  const record = args as Record<string, unknown>
  const path = text(record.file_path)
  if (path !== undefined && typeof record.old_string === 'string' && typeof record.new_string === 'string') {
    const all = record.replace_all === true ? ' (every match)' : ''
    return `${path}${all}\n${prefixed('-', record.old_string)}\n${prefixed('+', record.new_string)}`
  }
  if (path !== undefined && typeof record.content === 'string') return `${path}\n${prefixed('+', record.content)}`
  const program = text(record.command) ?? text(record.code) ?? text(record.input)
  if (program === undefined) return Object.keys(record).length === 0 ? undefined : JSON.stringify(record, null, 2)
  const workdir = text(record.workdir)
  return workdir === undefined ? program : `${program}\n\nin ${workdir}`
}

/** One line naming what a running call is doing. */
export function callActivity(name: string, rawArguments: unknown): string {
  const args = parse(rawArguments)
  const record = typeof args === 'object' && args !== null ? args as Record<string, unknown> : {}
  const description = text(record.description)
  if (description !== undefined) return description
  const path = text(record.file_path) ?? text(record.path)
  return path === undefined ? name : `${name} ${path.split('/').at(-1)}`
}

/** Cut `value` to at most `maxBytes` of UTF-8 without splitting a character. */
export function clampBytes(value: string, maxBytes: number): { text: string, truncated: boolean } {
  const bytes = Buffer.from(value, 'utf8')
  if (bytes.byteLength <= maxBytes) return { text: value, truncated: false }
  let end = maxBytes
  while (end > 0 && (bytes[end]! & 0xc0) === 0x80) end -= 1
  return { text: bytes.subarray(0, end).toString('utf8'), truncated: true }
}

/**
 * Arguments of calls that have started and not finished, by call id, so an
 * approval that names only its call id can show the call.
 */
export function createCallIndex() {
  const calls = new Map<string, Map<string, unknown>>()
  return {
    observe(sessionId: string, event: { type?: string, data?: any }): void {
      const { type, data } = event
      if (type === 'tool/call' || type === 'tool/ptc-dispatch-start') {
        const id = type === 'tool/call' ? data?.callId : data?.subCallId
        if (typeof id !== 'string') return
        let session = calls.get(sessionId)
        if (session === undefined) calls.set(sessionId, session = new Map())
        session.set(id, data.arguments)
      } else if (type === 'tool/result') {
        calls.get(sessionId)?.delete(data?.message?.source?.callId)
      } else if (type === 'tool/ptc-dispatch') {
        calls.get(sessionId)?.delete(data?.subCallId)
      } else if (type === 'turn/end') {
        calls.delete(sessionId)
      }
    },
    arguments: (sessionId: string, callId: unknown): unknown =>
      typeof callId === 'string' ? calls.get(sessionId)?.get(callId) : undefined,
    forget(sessionId: string): void { calls.delete(sessionId) },
  }
}

export type CallIndex = ReturnType<typeof createCallIndex>
