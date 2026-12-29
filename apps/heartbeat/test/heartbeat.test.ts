import { reset, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test'
import { exports } from 'cloudflare:workers'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { isAuthorized } from '../src/auth.ts'
import type { Heartbeat, Status } from '../src/heartbeat.ts'
import { InvalidBeat, MAX_BODY_BYTES, parseBeat } from '../src/validation.ts'

const GRACE_SECONDS = 60
const GRACE_MS = GRACE_SECONDS * 1000
const ENDPOINT = 'https://fcm.googleapis.com/fcm/send/device'

const pushRequest = (overrides = {}) => ({
  endpoint: ENDPOINT,
  headers: { TTL: '3600', Authorization: 'vapid t=signed', 'Content-Length': '3' },
  body: btoa('one'),
  ...overrides,
})

const beatBody = (overrides = {}) => ({
  graceSeconds: GRACE_SECONDS,
  expiresAt: Date.now() + 3_600_000,
  requests: [pushRequest()],
  ...overrides,
})

const call = (method: string, body?: unknown, token = 'test-token', path = '/beat') =>
  exports.default.fetch(`https://heartbeat.test${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  })

const status = async () => (await call('GET')).json<Status>()
const heartbeat = () => exports.Heartbeat.getByName('default')
const passTime = (ms: number) => vi.setSystemTime(Date.now() + ms)

const outbound = vi.fn<typeof fetch>()

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  outbound.mockReset().mockImplementation(async () => new Response(null, { status: 201 }))
  vi.stubGlobal('fetch', outbound)
})

afterEach(async () => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  await reset()
})

test('routes and authenticates before touching state', async () => {
  expect((await call('GET', undefined, 'test-token', '/')).status).toBe(404)
  expect((await call('POST', beatBody())).status).toBe(405)
  for (const method of ['GET', 'PUT', 'DELETE']) {
    const body = method === 'PUT' ? beatBody() : undefined
    expect((await call(method, body, 'wrong')).status).toBe(401)
  }
  expect(await status()).toEqual({ armed: false, lastBeatAt: null, firesAt: null, lastFiredAt: null })

  const bearer = (value: string) => new Request('https://heartbeat.test', { headers: { Authorization: value } })
  expect(await isAuthorized(bearer('Bearer '), '')).toBe(false)
  expect(await isAuthorized(bearer('Bearer undefined'), undefined)).toBe(false)
})

test.each([
  ['grace too short', { graceSeconds: 59 }],
  ['grace too long', { graceSeconds: 3601 }],
  ['expiry before the alarm', { expiresAt: Date.now() + 1000 }],
  ['no requests', { requests: [] }],
  ['too many requests', { requests: Array.from({ length: 21 }, () => pushRequest()) }],
  ['plain http', { requests: [pushRequest({ endpoint: 'http://fcm.googleapis.com/x' })] }],
  ['unknown host', { requests: [pushRequest({ endpoint: 'https://example.com/x' })] }],
  ['allowed host as prefix', { requests: [pushRequest({ endpoint: 'https://fcm.googleapis.com.evil.test/x' })] }],
  ['suffix without a dot', { requests: [pushRequest({ endpoint: 'https://evilpush.apple.com/x' })] }],
  ['allowed host as username', { requests: [pushRequest({ endpoint: 'https://fcm.googleapis.com@evil.test/x' })] }],
  ['custom port', { requests: [pushRequest({ endpoint: 'https://fcm.googleapis.com:8443/x' })] }],
  ['forbidden header', { requests: [pushRequest({ headers: { Cookie: 'a=b' } })] }],
  ['header injection', { requests: [pushRequest({ headers: { Topic: 'a\r\nCookie: b' } })] }],
  ['non-string header', { requests: [pushRequest({ headers: { TTL: 3600 } })] }],
  ['body not base64', { requests: [pushRequest({ body: '***' })] }],
])('rejects %s', (_label, overrides) => {
  expect(() => parseBeat(JSON.stringify(beatBody(overrides)), Date.now())).toThrow(InvalidBeat)
})

test('a rejected beat leaves the previous arming in place', async () => {
  await call('PUT', beatBody())
  const before = await status()
  passTime(1000)
  expect((await call('PUT', { graceSeconds: 1 })).status).toBe(400)
  expect((await call('PUT', beatBody({ padding: 'x'.repeat(MAX_BODY_BYTES) }))).status).toBe(413)
  expect(await status()).toEqual(before)
})

test('missed beats send every stored request once, verbatim', async () => {
  const apple = 'https://web.push.apple.com/device'
  outbound.mockRejectedValueOnce(new Error('network down'))
  const requests = Array.from({ length: 20 }, (_, i) => pushRequest({ endpoint: `${apple}/${i}`, body: btoa(`push ${i}`) }))
  expect((await call('PUT', beatBody({ requests }))).status).toBe(204)
  expect(await status()).toMatchObject({ armed: true, firesAt: Date.now() + GRACE_MS })

  passTime(GRACE_MS)
  expect(await runDurableObjectAlarm(heartbeat())).toBe(true)

  const sent = outbound.mock.calls.map(([url, init]) => ({
    url,
    method: init?.method,
    redirect: init?.redirect,
    headers: init?.headers,
    body: new TextDecoder().decode(init?.body as Uint8Array),
  }))
  const common = { method: 'POST', redirect: 'manual', headers: { ttl: '3600', authorization: 'vapid t=signed' } }
  expect(sent).toEqual(requests.map(({ endpoint, body }) => ({ ...common, url: endpoint, body: atob(body) })))
  expect(await status()).toMatchObject({ armed: false, firesAt: null, lastFiredAt: Date.now() })
  expect(await runDurableObjectAlarm(heartbeat())).toBe(false)
})

test('a beat postpones the alarm, and disarming or expiry prevents sending', async () => {
  await call('PUT', beatBody())
  passTime(GRACE_MS - 1000)
  await call('PUT', beatBody())
  passTime(1000)
  await runDurableObjectAlarm(heartbeat())
  expect(outbound).not.toHaveBeenCalled()
  expect(await status()).toMatchObject({ armed: true, firesAt: Date.now() + GRACE_MS - 1000 })

  expect((await call('DELETE')).status).toBe(204)
  expect(await runDurableObjectAlarm(heartbeat())).toBe(false)
  expect(await status()).toMatchObject({ armed: false, firesAt: null })

  await call('PUT', beatBody())
  passTime(3_600_000)
  expect(await runDurableObjectAlarm(heartbeat())).toBe(true)
  expect(outbound).not.toHaveBeenCalled()
  expect(await status()).toMatchObject({ armed: false, lastFiredAt: null })
})

test('during a send, a retried alarm sends nothing and a new beat survives', async () => {
  const response = Promise.withResolvers<Response>()
  outbound.mockReturnValueOnce(response.promise)
  await call('PUT', beatBody())
  passTime(GRACE_MS)

  const firing = runDurableObjectAlarm(heartbeat())
  await vi.waitFor(() => expect(outbound).toHaveBeenCalledOnce())
  await runInDurableObject(heartbeat(), (instance: Heartbeat) => instance.alarm())
  expect(outbound).toHaveBeenCalledOnce()

  await call('PUT', beatBody())
  const rearmed = await status()
  response.resolve(new Response(null, { status: 201 }))
  await firing
  expect(await status()).toEqual(rearmed)
  expect(rearmed.armed).toBe(true)

  passTime(GRACE_MS)
  await runDurableObjectAlarm(heartbeat())
  expect(outbound).toHaveBeenCalledTimes(2)
})
