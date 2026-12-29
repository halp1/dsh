import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createAppService, transcriptMessages } from '../src/app.ts'
import { callDetail, clampBytes } from '../src/detail.ts'
import { createHeartbeat } from '../src/heartbeat.ts'
import { createInteractions, questionOutcome } from '../src/interactions.ts'
import { MAX_PAYLOAD_BYTES, toAppPayload, toPayload } from '../src/policy.ts'
import { createStatusPusher, createStatusTracker } from '../src/status.ts'

const tick = ms => new Promise(resolve => setTimeout(resolve, ms))

test('question answers map to the options the host offered', () => {
  const plan = [{ id: 'p', intent: { kind: 'plan-review', approve: 'Approve' }, options: [{ label: 'Approve' }, { label: 'Keep planning' }] }]
  const grant = [{ id: 'g', intent: { kind: 'approval', approve: 'Allow', reject: 'No' }, options: [{ label: 'Allow' }, { label: 'No' }] }]
  const pick = [{ id: 'a', options: [{ label: 'x' }, { label: 'y' }] }, { id: 'b', multiSelect: true, options: [{ label: 'm' }, { label: 'n' }] }]
  const ok = [
    [plan, { decision: 'approve' }, [{ id: 'p', selected: ['Approve'] }]],
    [plan, { decision: 'deny' }, [{ id: 'p', selected: ['Keep planning'] }]],
    [plan, { decision: 'deny', text: 'smaller' }, [{ id: 'p', selected: [], custom: 'smaller' }]],
    [grant, { decision: 'deny' }, [{ id: 'g', selected: ['No'] }]],
    [pick, { answers: [{ id: 'a', selected: ['y'] }, { id: 'b', selected: ['m', 'n'] }] }, [{ id: 'a', selected: ['y'] }, { id: 'b', selected: ['m', 'n'] }]],
  ]
  for (const [questions, body, answers] of ok) assert.deepEqual(questionOutcome(questions, body), { value: { answers } })
  const refused = [
    [grant, { text: 'yes' }],
    [grant, { answers: [{ id: 'g', selected: ['Allow'] }] }],
    [plan, { decision: 'approve', text: 'but' }],
    [pick, { decision: 'approve' }],
    [pick, { answers: [{ id: 'a', selected: ['x'] }] }],
    [pick, { answers: [{ id: 'a', selected: ['x', 'y'] }, { id: 'b', selected: ['m'] }] }],
    [pick, { answers: [{ id: 'a', selected: ['forged'] }, { id: 'b', selected: ['m'] }] }],
  ]
  for (const [questions, body] of refused) assert.equal(typeof questionOutcome(questions, body).error, 'string', JSON.stringify(body))
})

test('a browser notification offers Approve only when it shows the whole call', () => {
  const event = detail => ({ kind: 'approval', sessionId: 's', label: 'S', at: 0, interaction: { id: 'i', kind: 'approval', sessionId: 's', label: 'S', at: 0, ...detail } })
  const actions = detail => toPayload(event(detail)).actions.map(entry => entry.action)
  assert.deepEqual(actions({ detail: 'ls' }), ['approve', 'deny'])
  assert.deepEqual(actions({ detail: 'x'.repeat(5000) }), ['deny'])
  assert.deepEqual(actions({ detail: 'ls', detailTruncated: true }), ['deny'])
  assert.deepEqual(actions({}), ['deny'])

  const big = toAppPayload(event({ detail: '"\n漢'.repeat(4000), reason: 'r'.repeat(5000) }))
  assert.ok(Buffer.byteLength(JSON.stringify(big)) <= MAX_PAYLOAD_BYTES)
  assert.equal(big.interaction.detailTruncated, true)
  assert.deepEqual(clampBytes('a漢b', 3), { text: 'a', truncated: true })
  assert.match(callDetail({ file_path: '/a.ts', old_string: 'one', new_string: 'two' }), /^\/a\.ts\n- one\n\+ two$/)
  assert.match(callDetail('{"url":"https://x","force":true}'), /"force": true/)
})

function service({ sessions = new Set(), prompt = async () => {} } = {}) {
  const calls = { create: [], prompt: [], upload: 0 }
  const app = createAppService({
    interactions: createInteractions(),
    status: { list: () => [], ids: () => ['r1', 'r2'] },
    controller: () => ({
      async create(request) { calls.create.push(request); sessions.add(request.sessionId); return { sessionId: request.sessionId } },
      async prompt(request) { calls.prompt.push(request); return prompt(request) },
      async resolveAgent() { return { agent: {} } },
    }),
    uploads: () => ({ async upload() { calls.upload += 1; return { receiptId: 'receipt' } } }),
    workspaces: () => undefined,
    pauser: () => undefined,
    exists: async id => sessions.has(id),
  })
  return { app, calls }
}

test('a retried prompt reuses its session and its request id', async () => {
  let fail = true
  const { app, calls } = service({ prompt: async () => { if (fail) throw new Error('model busy') } })
  const body = { requestId: randomUUID(), text: 'hi', workspaceId: 'w', attachments: [
    { name: 'a.png', mediaType: 'image/png', data: 'AA==' },
    { name: 'a.txt', mediaType: 'text/plain', data: 'AA==' },
  ] }
  await assert.rejects(app.prompt(body), { status: 503 })
  fail = false
  const [first, second] = await Promise.all([app.prompt(body), app.prompt(body)])
  assert.deepEqual(first, second)
  assert.equal(calls.create.length, 1)
  assert.equal(calls.prompt.length, 2, 'overlapping attempts are one delivery')
  assert.equal(new Set(calls.prompt.map(entry => entry.requestId)).size, 1)
  assert.deepEqual(calls.prompt[1].content.map(part => part.type), ['text', 'image', 'file'])
})

test('failures no retry can fix are told apart from ones it can', async () => {
  const { app } = service({ prompt: async () => { throw Object.assign(new Error('gone'), { code: 'session/not-found' }) } })
  await assert.rejects(app.prompt({ requestId: randomUUID(), sessionId: 's', text: 'x' }), { status: 404 })
  await assert.rejects(app.prompt({ requestId: 'nope', text: 'x' }), { status: 400 })
  await assert.rejects(app.prompt({ requestId: randomUUID(), text: ' ' }), { status: 422 })
  assert.throws(() => app.pause({ paused: true }), { status: 501 })
})

test('the summary lists real sessions with a position that moves on every event', async () => {
  const row = (sessionId, extra) => ({ sessionId, updatedAt: 1, running: false, blank: false, projections: { asOfSeq: 9, values: { title: 'T' } }, ...extra })
  const app = createAppService({
    interactions: createInteractions(),
    status: { list: () => [], ids: () => [] },
    controller: () => ({ list: async () => ({ items: [row('a'), row('b', { blank: true }), row('c', { origin: 'subagent' }), row('d'), row('e', { projections: undefined })] }) }),
    workspaces: () => ({ archivedSessionIds: ['d'], list: () => [{ id: 'w', title: 'Work', sessionIds: ['e'], secret: 1 }] }),
    pauser: () => undefined,
  })
  const summary = await app.summary(new AbortController().signal)
  assert.deepEqual(summary.recent.map(({ sessionId, title, revision }) => [sessionId, title, revision]), [['a', 'T', 9], ['e', 'Work', undefined]])
  assert.deepEqual(summary.workspaces, [{ id: 'w', title: 'Work' }])
})

test('transcripts keep the newest words and drop everything else', () => {
  const event = (seq, type, data) => ({ event: { seq, time: seq, type, data } })
  const messages = transcriptMessages([
    event(1, 'user/message', { source: { kind: 'user' }, content: [{ type: 'text', text: 'question' }] }),
    event(2, 'user/message', { source: { kind: 'reminder' }, content: [{ type: 'text', text: 'hidden' }] }),
    event(3, 'assistant/message', { message: { content: [{ type: 'reasoning', text: 'secret' }, { type: 'tool-call', id: 'x' }] } }),
    ...Array.from({ length: 30 }, (_, i) => event(i + 4, 'assistant/message', { message: { content: [{ type: 'text', text: 'y'.repeat(20_000) }] } })),
  ])
  assert.equal(messages.at(-1).seq, 33)
  assert.equal(messages.at(-1).truncated, true)
  assert.ok(Buffer.byteLength(messages.map(m => m.text).join('')) <= 200_000)
  assert.ok(!JSON.stringify(messages).includes('hidden'))
})

test('status tracks a run and spaces out its pushes', async () => {
  const changes = []
  const tracker = createStatusTracker({ label: id => id, isPaused: () => false, onChange: weight => changes.push(weight), now: () => 5 })
  tracker.started('s')
  tracker.observe('s', { type: 'step/start', data: { step: 2 } })
  tracker.observe('s', { type: 'todo/write', data: { todos: [{ status: 'completed', content: 'a' }, { status: 'in_progress', content: 'Fix it' }] } })
  assert.deepEqual(tracker.list(), [{ sessionId: 's', label: 's', startedAt: 5, step: 2, activity: 'Fix it', todos: { done: 1, total: 2 } }])
  tracker.stopped('s')
  assert.deepEqual(changes, ['major', 'major', 'major'])

  let pushes = 0
  const pusher = createStatusPusher({ push: async () => { pushes += 1; return false }, debounceMs: 5, majorMs: 60, minorMs: 5000 })
  for (let i = 0; i < 5; i += 1) pusher.changed('major')
  await tick(25)
  assert.equal(pushes, 1)
  pusher.changed('minor')
  pusher.changed('major')
  await tick(20)
  assert.equal(pushes, 1, 'the second push waits out the interval')
  await tick(60)
  assert.equal(pushes, 2, 'a major change does not wait for a minor one')
  pusher.dispose()
})

test('the heartbeat arms only while sessions run and disarms after an uncertain beat', async () => {
  let running = 1
  let status = 204
  const requests = []
  const heartbeat = createHeartbeat({
    config: { url: 'https://beat.example', tokenKeychain: 'k', intervalSeconds: 60, graceSeconds: 300 },
    token: () => 't',
    running: () => running,
    enabled: () => true,
    devices: () => [{ id: 'd', kind: 'app', label: 'P', createdAt: 0, subscription: { endpoint: 'https://fcm.googleapis.com/x', keys: { p256dh: 'p', auth: 'a' } } }],
    vapid: { publicKey: 'pub', privateKey: 'priv' },
    subject: 'mailto:a@b.c',
    sign: (subscription, payload) => ({ endpoint: subscription.endpoint, headers: { TTL: 3600 }, body: Buffer.from(payload) }),
    fetch: async (url, init) => { requests.push([init.method, init.body && JSON.parse(init.body)]); return new Response(null, { status }) },
    now: () => 0,
  })
  await heartbeat.sync()
  assert.equal(requests[0][0], 'PUT')
  assert.deepEqual(JSON.parse(Buffer.from(requests[0][1].requests[0].body, 'base64').toString()), { type: 'offline', count: 1 })
  assert.equal(requests[0][1].requests[0].headers.TTL, '3600')
  assert.ok(!JSON.stringify(requests).includes('priv'))
  running = 0
  status = 500
  await heartbeat.sync()
  status = 204
  await heartbeat.sync()
  await heartbeat.sync()
  assert.deepEqual(requests.map(([method]) => method), ['PUT', 'DELETE', 'DELETE'])
})
