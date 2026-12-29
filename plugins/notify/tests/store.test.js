import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createSender } from '../src/sender.ts'
import { createStore, parseSubscription } from '../src/store.ts'

const keys = () => ({ publicKey: 'pub', privateKey: 'priv' })
const sub = (n) => ({ endpoint: `https://fcm.googleapis.com/fcm/send/${n}`, keys: { p256dh: 'p', auth: 'a' } })

test('devices upsert by endpoint, persist privately, and survive corrupt siblings', () => {
  const dir = mkdtempSync(join(tmpdir(), 'notify-'))
  const store = createStore({ dir, generateKeys: keys })
  const first = store.upsert(sub(1), 'Android app')
  assert.equal(store.upsert(sub(1), 'Renamed'), first)
  store.upsert(sub(2), '')
  assert.deepEqual(store.devices().map(d => d.label), ['Renamed', 'Device'])
  assert.equal(statSync(join(dir, 'subscriptions.json')).mode & 0o777, 0o600)
  assert.equal('subscription' in store.deviceViews()[0], false, 'endpoint stays on the host')

  writeFileSync(join(dir, 'state.json'), '{not json')
  const reopened = createStore({ dir, generateKeys: () => assert.fail('keys must be reused') })
  assert.equal(reopened.devices().length, 2)
  assert.equal(reopened.settings().mode, 'auto')
  assert.equal(typeof reopened.updateSettings({ mode: 'loud' }), 'string')
  assert.equal(reopened.updateSettings({ mode: 'always', events: { completed: false } }).events.completed, false)
  assert.equal(JSON.parse(readFileSync(join(dir, 'state.json'), 'utf8')).mode, 'always')

  writeFileSync(join(dir, 'vapid.json'), '{}')
  assert.throws(() => createStore({ dir, generateKeys: keys }), /not a VAPID key pair/)
})

test('parseSubscription rejects non-https endpoints and missing keys', () => {
  assert.equal(typeof parseSubscription({ endpoint: 'http://x', keys: { p256dh: 'p', auth: 'a' } }), 'string')
  assert.equal(typeof parseSubscription({ endpoint: 'https://x' }), 'string')
  assert.deepEqual(parseSubscription(sub(1)), sub(1))
})

test('sender removes expired subscriptions and keeps transient failures', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'notify-'))
  const store = createStore({ dir, generateKeys: keys })
  const gone = store.upsert(sub('gone'), 'old phone')
  const flaky = store.upsert(sub('flaky'), 'tablet')
  const ok = store.upsert(sub('ok'), 'phone')
  const transport = {
    async sendNotification(subscription) {
      if (subscription.endpoint.endsWith('gone')) throw Object.assign(new Error('Gone'), { statusCode: 410 })
      if (subscription.endpoint.endsWith('flaky')) throw Object.assign(new Error('Busy'), { statusCode: 503 })
    },
  }
  const sender = createSender({ transport, sink: store, vapid: store.vapid, subject: 'mailto:a@b.c' })
  const web = { title: 't', body: 'b', tag: 't', url: '/', kind: 'test' }
  const results = await sender.send({ web })
  assert.deepEqual(results.map(r => [r.id, r.ok, r.removed ?? false]), [[gone, false, true], [flaky, false, false], [ok, true, false]])
  assert.deepEqual(store.devices().map(d => d.id), [flaky, ok])
  assert.equal(typeof store.devices().find(d => d.id === ok).lastOkAt, 'number')

  store.upsert(sub('app'), 'native', { kind: 'app', live: true, credentialId: 'cred' })
  assert.equal((await sender.send({ web })).length, 2, 'the app never receives a browser payload')
  assert.equal((await sender.send({ app: { type: 'test' } }, { liveOnly: true })).length, 1)
  assert.equal(store.remove({ id: 'none' }), false)
  assert.equal(store.remove({ credentialId: 'cred' }), true, 'revoking the credential ends its pushes')
  assert.deepEqual(store.devices().map(d => d.id), [flaky, ok])
})
