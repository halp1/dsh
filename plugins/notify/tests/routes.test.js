import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import webpush from 'web-push'
import { apply, PATHS } from '../src/index.ts'

test('routes: login fence, live status, and the public worker', async (t) => {
  let pushed
  const statuses = []
  t.mock.method(webpush, 'sendNotification', async (_subscription, body) => {
    const message = JSON.parse(body)
    if (message.type === 'status') { statuses.push(message.running.map(run => run.sessionId)); pushed?.() }
  })
  const nextStatus = () => new Promise((resolve) => { pushed = resolve })
  process.env.DSH_HOME = mkdtempSync(join(tmpdir(), 'notify-home-'))
  const routes = new Map()
  const effects = []
  const ctx = {
    webServer: { register: (route) => { routes.set(route.path, route.handler); return () => routes.delete(route.path) } },
    connection: { admit: (req) => req.headers.authorization === 'ok' ? { peer: { principal: { kind: 'owner' } } } : { rejection: 401 } },
    get: name => name === 'agents' ? { list: () => [{ id: 's1', status: 'running', session: {} }] } : undefined,
    logger: () => ({ info() {}, warn() {} }),
    on() {},
    effect: (fn) => { effects.push(fn()) },
  }
  apply(ctx, { presencePollMs: 60_000 })

  const server = createServer((req, res) => {
    const handler = routes.get(new URL(req.url, 'http://x').pathname)
    if (handler) void handler(req, res)
    else { res.statusCode = 404; res.end() }
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => {
    server.close()
    for (const dispose of effects) if (typeof dispose === 'function') dispose()
  })
  const base = `http://127.0.0.1:${server.address().port}`
  const auth = { authorization: 'ok' }

  assert.equal((await fetch(base + PATHS.state)).status, 401)
  const state = await (await fetch(base + PATHS.state, { headers: auth })).json()
  assert.equal(state.mode, 'auto')
  assert.equal(typeof state.vapidPublicKey, 'string')

  assert.equal((await fetch(base + PATHS.settings, { method: 'POST', headers: auth, body: '{}' })).status, 415)
  const post = (path, body) => fetch(base + path, {
    method: 'POST',
    headers: { ...auth, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })

  // Auto shows the live status with the Mac open and unlocked. Off withdraws it.
  let status = nextStatus()
  const subscription = { endpoint: 'https://push.example/x', keys: { p256dh: 'p', auth: 'a' } }
  assert.equal((await post(PATHS.subscribe, { subscription, label: 'Phone', kind: 'app', live: true })).status, 200)
  await status
  status = nextStatus()
  assert.equal((await (await post(PATHS.settings, { mode: 'off' })).json()).mode, 'off')
  await status
  assert.deepEqual(statuses, [['s1'], []])

  const worker = await fetch(base + PATHS.worker)
  assert.equal(worker.status, 200)
  assert.equal(worker.headers.get('service-worker-allowed'), '/')
  assert.match(await worker.text(), /notificationclick/)
})
