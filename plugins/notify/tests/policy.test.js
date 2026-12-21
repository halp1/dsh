import { test } from 'node:test'
import assert from 'node:assert/strict'
import { catchUp, createDeduper, DEFAULT_EVENTS, shouldSend } from '../src/policy.ts'
import { createNotifier } from '../src/index.ts'
import { parseClamshell, parseConsoleLock, readPresence } from '../src/presence.ts'

const present = { supported: true, lidClosed: false, screenLocked: false }
const lid = { ...present, lidClosed: true }
const locked = { ...present, screenLocked: true }
const unsupported = { supported: false, lidClosed: true, screenLocked: true }

test('shouldSend across mode, presence, and toggles', () => {
  const cases = [
    ['off', DEFAULT_EVENTS, lid, false],
    ['always', DEFAULT_EVENTS, present, true],
    ['always', { ...DEFAULT_EVENTS, approval: false }, lid, false],
    ['auto', DEFAULT_EVENTS, present, false],
    ['auto', DEFAULT_EVENTS, lid, true],
    ['auto', DEFAULT_EVENTS, locked, true],
    ['auto', DEFAULT_EVENTS, unsupported, false],
    ['auto', { ...DEFAULT_EVENTS, approval: false }, lid, false],
  ]
  for (const [mode, events, presence, expected] of cases) {
    assert.equal(shouldSend(mode, events, 'approval', () => presence), expected, `${mode} ${JSON.stringify(presence)}`)
  }
})

test('catchUp folds waiting items into one notification', () => {
  const event = (sessionId, kind, at, label = sessionId) => ({ sessionId, kind, at, label })
  assert.equal(catchUp([], DEFAULT_EVENTS), undefined)
  assert.equal(catchUp([event('a', 'completed', 1)], { ...DEFAULT_EVENTS, completed: false }), undefined)

  const one = catchUp([event('a', 'question', 1, 'Fix parser')], DEFAULT_EVENTS)
  assert.equal(one.tag, 'session:a')
  assert.equal(one.url, '/?notify-session=a')

  const sameSession = catchUp([event('a', 'approval', 1), event('a', 'completed', 2)], DEFAULT_EVENTS)
  assert.equal(sameSession.kind, 'completed', 'latest event of a session wins')

  const many = catchUp([event('a', 'approval', 1, 'Alpha'), event('b', 'failed', 2, 'Beta')], DEFAULT_EVENTS)
  assert.equal(many.kind, 'catch-up')
  assert.equal(many.url, '/')
  assert.match(many.body, /Alpha.*Beta/)
})

test('deduper admits one per session and kind per window', () => {
  const dedupe = createDeduper(1000)
  const event = (sessionId, kind, at) => ({ sessionId, kind, at, label: '' })
  assert.equal(dedupe.admit(event('a', 'approval', 0)), true)
  assert.equal(dedupe.admit(event('a', 'approval', 500)), false)
  assert.equal(dedupe.admit(event('a', 'question', 500)), true)
  assert.equal(dedupe.admit(event('b', 'approval', 500)), true)
  assert.equal(dedupe.admit(event('a', 'approval', 1000)), true)
})

test('notifier reports held events and only reads presence in auto', async () => {
  let mode = 'auto'
  let presence = present
  let reads = 0
  const sent = []
  const notify = createNotifier({
    store: { settings: () => ({ mode, events: DEFAULT_EVENTS }), devices: () => [{}] },
    presence: { sample: async () => { reads += 1; return presence } },
    send: async payload => { sent.push(payload) },
    dedupeMs: 0,
  })
  const event = { kind: 'question', sessionId: 's', label: 'S', at: 0 }
  assert.equal(await notify(event), false)
  presence = lid
  assert.equal(await notify(event), true)
  mode = 'always'
  assert.equal(await notify(event), true)
  assert.equal(reads, 2)
  assert.equal(sent.length, 2)
})

test('ioreg parsing and presence reading', async () => {
  const clamshell = (state) => `+-o IOPMrootDomain  <class IOPMrootDomain>\n  {\n    "AppleClamshellCausesSleep" = Yes\n    "AppleClamshellState" = ${state}\n  }`
  assert.equal(parseClamshell(clamshell('No')), false)
  assert.equal(parseClamshell(clamshell('Yes')), true)
  assert.equal(parseClamshell('+-o IOPMrootDomain  <class IOPMrootDomain>\n  {\n  }'), undefined)

  const users = (extra) => `  "IOConsoleUsers" = ({"kCGSSessionOnConsoleKey"=Yes,"kCGSSessionUserNameKey"="halp"${extra},"kCGSessionLoginDoneKey"=Yes})`
  assert.equal(parseConsoleLock(users('')), false)
  assert.equal(parseConsoleLock(users(',"CGSSessionScreenIsLocked"=Yes,"CGSSessionScreenLockedTime"=1797')), true)

  const run = async (args) => args.includes('AppleClamshellState') ? clamshell('Yes') : users('')
  assert.deepEqual(await readPresence(run, 'darwin'), { supported: true, lidClosed: true, screenLocked: false })
  assert.equal((await readPresence(async () => { throw new Error('no ioreg') }, 'darwin')).supported, false)
  assert.equal((await readPresence(run, 'linux')).supported, false)
})
