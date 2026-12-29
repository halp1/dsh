import { test } from 'node:test'
import assert from 'node:assert/strict'
import { installObservers } from '../src/events.ts'
import { createInteractions } from '../src/interactions.ts'

const tick = (ms) => new Promise(resolve => setTimeout(resolve, ms))

function harness({ graceMs = 20, debounceMs = 20, send = true } = {}) {
  const listeners = new Map()
  const dispatched = []
  const settled = []
  const interactions = createInteractions()
  const ctx = { on: (name, listener) => { listeners.set(name, listener) } }
  const observers = installObservers(ctx, {
    graceMs,
    debounceMs,
    label: session => `label:${session.id}`,
    dispatch: async (event) => { dispatched.push(event); return send },
    interactions,
    status: { started() {}, stopped() {}, observe() {} },
    onSettled: event => settled.push(event),
  })
  const emit = (name, ...args) => listeners.get(name)(...args)
  const session = (id, header) => ({ id, ...(header ? { header } : {}) })
  return { emit, session, dispatched, settled, interactions, observers }
}

test('interactions answered inside the grace period send nothing and pass the answer through', async () => {
  const { emit, session, dispatched } = harness()
  const answer = await emit('approval/request', { agent: { session: session('s') }, toolName: 'bash' }, async () => 'allowed-once')
  assert.equal(answer, 'allowed-once')
  await tick(40)
  assert.equal(dispatched.length, 0)

  await assert.rejects(
    emit('user-questions/request', { agent: { session: session('s') }, questions: [] }, async () => { throw Object.assign(new Error('x'), { code: 'ASK_ABORTED' }) }),
    { code: 'ASK_ABORTED' },
  )
})

test('an unanswered interaction is classified and sent once', async () => {
  const { emit, session, dispatched } = harness()
  const plan = { agent: { session: session('p') }, questions: [{ question: 'Approve?', intent: { kind: 'plan-review' } }] }
  const question = { agent: { session: session('q') }, questions: [{ question: 'Which   database?' }, { question: 'b' }] }
  const answers = Promise.all([
    emit('user-questions/request', plan, () => tick(50).then(() => 'plan-answer')),
    emit('user-questions/request', question, () => tick(50).then(() => 'q-answer')),
  ])
  await tick(35)
  assert.deepEqual(dispatched.map(e => [e.sessionId, e.kind, e.detail]), [['p', 'plan', undefined], ['q', 'question', 'Which database?']])
  assert.deepEqual(await answers, ['plan-answer', 'q-answer'])
})

test('a chain of turns reports one completion after the agent settles', async () => {
  const { emit, session, dispatched } = harness()
  const s = session('s')
  const agent = { session: s }
  const turn = (reason, text) => {
    emit('agent/status', { agent, status: 'running' })
    if (text) emit('session/event', s, { type: 'assistant/message', data: { message: { content: [{ type: 'text', text }] } } })
    emit('session/event', s, { type: 'turn/end', data: { reason } })
  }
  turn({ kind: 'completed' }, 'first')
  emit('agent/status', { agent, status: 'idle' })
  await tick(5)
  turn({ kind: 'completed' }, 'second')
  emit('agent/status', { agent, status: 'idle' })
  await tick(40)
  assert.deepEqual(dispatched.map(e => [e.kind, e.detail]), [['completed', 'second']])

  turn({ kind: 'aborted', reason: { kind: 'user' } })
  emit('agent/status', { agent, status: 'idle' })
  turn({ kind: 'error', error: { message: 'rate limited' } })
  emit('agent/status', { agent, status: 'idle' })
  await tick(40)
  assert.deepEqual(dispatched.slice(1).map(e => [e.kind, e.detail]), [['failed', 'rate limited']])
})

test('subagent sessions never report turn ends', async () => {
  const { emit, session, dispatched } = harness()
  const child = session('c', { origin: 'subagent', delegationDepth: 1 })
  emit('session/event', child, { type: 'turn/end', data: { reason: { kind: 'completed' } } })
  emit('agent/status', { agent: { session: child }, status: 'idle' })
  await tick(40)
  assert.equal(dispatched.length, 0)
})

test('an answer from a device settles the request, closes the browsers, and withdraws the notification', async () => {
  const { emit, session, dispatched, settled, interactions } = harness()
  const s = session('s')
  const command = `rm -rf build && ${'x'.repeat(400)}`
  emit('session/event', s, { type: 'tool/call', data: { callId: 'c1', name: 'bash', arguments: JSON.stringify({ command }) } })
  const caller = new AbortController()
  const request = { agent: { session: s }, toolName: 'bash', reason: 'escalate', callId: 'c1', signal: caller.signal }
  let browser
  const outcome = emit('approval/request', request, () => new Promise((_, reject) => {
    browser = request.signal
    browser.addEventListener('abort', () => reject(browser.reason))
  }))
  await tick(35)
  const [view] = interactions.list()
  assert.equal(view.detail, command, 'the whole command is shown')
  assert.equal(dispatched[0].interaction.id, view.id)

  assert.match(interactions.answer(view.id, { text: 'sure' }).error, /decision/)
  assert.deepEqual(interactions.answer(view.id, { decision: 'approve' }), { status: 'answered' })
  assert.equal(await outcome, 'allowed-once')
  assert.equal(browser.aborted, true)
  assert.equal(caller.signal.aborted, false, 'the tool call itself keeps running')
  assert.deepEqual(interactions.answer(view.id, { decision: 'deny' }), { status: 'gone' })
  assert.deepEqual(settled.map(event => event.interaction.id), [view.id])
})

test('a cancelled turn cannot be approved afterwards', async () => {
  const { emit, session, interactions } = harness()
  const caller = new AbortController()
  const outcome = emit('approval/request', { agent: { session: session('s') }, toolName: 'bash', signal: caller.signal }, () => tick(60).then(() => 'cancelled'))
  const [{ id }] = interactions.list()
  caller.abort()
  assert.deepEqual(interactions.answer(id, { decision: 'approve' }), { status: 'gone' })
  assert.equal(await outcome, 'cancelled')
})

test('events the mode held back are offered to the catch-up once', async () => {
  const { emit, session, observers } = harness({ send: false })
  const pending = emit('approval/request', { agent: { session: session('a') }, toolName: 'bash' }, () => tick(80).then(() => 'rejected'))
  emit('session/event', session('b'), { type: 'turn/end', data: { reason: { kind: 'completed' } } })
  await tick(40)
  const held = observers.held(60_000)
  assert.deepEqual(held.map(e => [e.sessionId, e.kind]).sort(), [['a', 'approval'], ['b', 'completed']])
  observers.markSent(held)
  assert.equal(observers.held(60_000).length, 0)
  await pending
  observers.dispose()
})
