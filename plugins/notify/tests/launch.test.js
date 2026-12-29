import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createSessionOpener } from '../src/client/launch.ts'

function sessionList() {
  let state = { phase: 'pending', byId: {} }
  const listeners = new Set()
  return {
    getSnapshot: () => state,
    subscribe: (fn) => { listeners.add(fn); return () => listeners.delete(fn) },
    publish(byId) { state = { phase: 'ready', byId }; for (const fn of [...listeners]) fn() },
  }
}
const settle = () => new Promise(resolve => setImmediate(resolve))

test('a session link waits for the session list, and only the latest one opens', async () => {
  const list = sessionList()
  const opened = []
  const opener = createSessionOpener(list, id => opened.push(id))
  opener.open('old')
  opener.open('new')
  await settle()
  assert.deepEqual(opened, [])
  list.publish({ old: {}, new: {} })
  list.publish({ old: {}, new: {} })
  await settle()
  opener.open('old')
  await settle()
  assert.deepEqual(opened, ['new', 'old'])

  opener.open('new')
  opener.dispose()
  await settle()
  assert.deepEqual(opened, ['new', 'old'])
})

test('a linked session wins over the one DSH restores during the same list update', async () => {
  const list = sessionList()
  let shown
  // DSH retains the saved session, which publishes the list, and only then shows it.
  let restored = false
  list.subscribe(() => {
    if (restored) return
    restored = true
    list.publish(list.getSnapshot().byId)
    shown = 'saved'
  })
  createSessionOpener(list, (id) => { shown = id }).open('linked')
  list.publish({ saved: {}, linked: {} })
  await settle()
  assert.equal(shown, 'linked')
})
