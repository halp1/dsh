import test from 'node:test'
import assert from 'node:assert/strict'
import { startupSettled } from '../src/host/startup.mjs'

test('companion startup waits for DSH plugins, but not past the cap or its own disposal', async () => {
  const { promise, resolve } = Promise.withResolvers()
  let settled = false
  const waiting = startupSettled({ await: () => promise }, new AbortController().signal).then(value => { settled = true; return value })
  await new Promise(done => setImmediate(done))
  assert.equal(settled, false)
  resolve()
  assert.equal(await waiting, true)

  const stuck = { await: () => new Promise(() => {}) }
  assert.equal(await startupSettled(stuck, new AbortController().signal, 5), true)
  const lifetime = new AbortController()
  const disposed = startupSettled(stuck, lifetime.signal)
  lifetime.abort()
  assert.equal(await disposed, false)
  assert.equal(await startupSettled(undefined, new AbortController().signal), true)
})
