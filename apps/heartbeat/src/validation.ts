export const MAX_BODY_BYTES = 256 * 1024

const MAX_REQUESTS = 20
const MIN_GRACE_SECONDS = 60
const MAX_GRACE_SECONDS = 3600

const PUSH_HOSTS = new Set(['fcm.googleapis.com', 'updates.push.services.mozilla.com'])
const PUSH_HOST_SUFFIXES = ['.push.apple.com', '.notify.windows.com']

const FORWARDED_HEADERS = new Set([
  'ttl',
  'authorization',
  'content-type',
  'content-encoding',
  'urgency',
  'topic',
  'crypto-key',
  'encryption',
])

export interface PushRequest {
  endpoint: string
  headers: Record<string, string>
  body: Uint8Array
}

export interface Beat {
  graceSeconds: number
  expiresAt: number
  requests: PushRequest[]
}

export class InvalidBeat extends Error {}

export class BodyTooLarge extends Error {}

export async function readBody(request: Request): Promise<string> {
  const decoder = new TextDecoder()
  let size = 0
  let text = ''
  for await (const chunk of request.body ?? []) {
    size += chunk.byteLength
    if (size > MAX_BODY_BYTES) throw new BodyTooLarge()
    text += decoder.decode(chunk, { stream: true })
  }
  return text + decoder.decode()
}

export function parseBeat(text: string, now: number): Beat {
  const { graceSeconds, expiresAt, requests } = asRecord(parseJson(text), 'body')

  if (!isInteger(graceSeconds) || graceSeconds < MIN_GRACE_SECONDS || graceSeconds > MAX_GRACE_SECONDS) {
    throw new InvalidBeat(`graceSeconds must be an integer from ${MIN_GRACE_SECONDS} to ${MAX_GRACE_SECONDS}`)
  }
  if (!isInteger(expiresAt) || expiresAt <= now + graceSeconds * 1000) {
    throw new InvalidBeat('expiresAt must be a millisecond timestamp after the grace period ends')
  }
  if (!Array.isArray(requests) || requests.length < 1 || requests.length > MAX_REQUESTS) {
    throw new InvalidBeat(`requests must contain 1 to ${MAX_REQUESTS} entries`)
  }
  return { graceSeconds, expiresAt, requests: requests.map(parsePushRequest) }
}

function parsePushRequest(value: unknown): PushRequest {
  const { endpoint, headers, body } = asRecord(value, 'request')
  return { endpoint: parseEndpoint(endpoint), headers: parseHeaders(headers), body: parseBase64(body) }
}

function parseEndpoint(value: unknown): string {
  const url = typeof value === 'string' ? URL.parse(value) : null
  const allowed =
    url?.protocol === 'https:' &&
    url.port === '' &&
    url.username === '' &&
    url.password === '' &&
    (PUSH_HOSTS.has(url.hostname) || PUSH_HOST_SUFFIXES.some((suffix) => url.hostname.endsWith(suffix)))
  if (!allowed) throw new InvalidBeat('endpoint must be an https URL on a known push service')
  return url.href
}

function parseHeaders(value: unknown): Record<string, string> {
  const headers: Record<string, string> = {}
  for (const [rawName, headerValue] of Object.entries(asRecord(value, 'headers'))) {
    const name = rawName.toLowerCase()
    // fetch computes its own length.
    if (name === 'content-length') continue
    if (!FORWARDED_HEADERS.has(name)) throw new InvalidBeat('headers contain a name that is not allowed')
    if (typeof headerValue !== 'string') throw new InvalidBeat('header values must be strings')
    headers[name] = headerValue
  }
  try {
    new Headers(headers)
  } catch {
    throw new InvalidBeat('headers contain an invalid value')
  }
  return headers
}

function parseBase64(value: unknown): Uint8Array {
  try {
    return Uint8Array.fromBase64(value as string)
  } catch {
    throw new InvalidBeat('body must be base64')
  }
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    throw new InvalidBeat('body must be JSON')
  }
}

function asRecord(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new InvalidBeat(`${label} must be an object`)
  }
  return value as Record<string, unknown>
}

const isInteger = (value: unknown): value is number => Number.isSafeInteger(value)
