import test from 'node:test'
import assert from 'node:assert/strict'
import { BASE_CONFIG, fakeReq, poolDouble, setup } from './http-contract-helpers.ts'

test('POST /plugins/agy-link/pool/credits validates input, toggles per-account override, refreshes credits, and evicts ACP', async () => {
  const acc = { id: 'acc-1', alias: 'Main', dir: '', enabled: true, createdAt: 1, quotas: {}, cooldowns: {} }
  const { pool, callsTo } = poolDouble({
    getAccount: (id: string) => (id === 'acc-1' ? acc : undefined),
    getPoolData: () => ({ accounts: [acc], mode: 'sequential', primaryAccountId: 'acc-1' }),
  })
  const evicted: string[] = []
  const s = setup({
    pool,
    acpPool: { status: () => ({ activeProcesses: 0, sessions: 0, keys: [] }), evictAccount: (id: string) => { evicted.push(id) } },
    quota: { refreshAccountCredits: async () => 512 },
  })

  assert.equal((await s.call('/plugins/agy-link/pool/credits', fakeReq('GET', '/'))).status(), 405)

  const missing = await s.call('/plugins/agy-link/pool/credits', fakeReq('POST', '/', { id: 'nope', useG1Credits: true }))
  assert.equal(missing.status(), 404)

  const badType = await s.call('/plugins/agy-link/pool/credits', fakeReq('POST', '/', { id: 'acc-1', useG1Credits: 'yes' }))
  assert.equal(badType.status(), 400)

  const okSet = await s.call('/plugins/agy-link/pool/credits', fakeReq('POST', '/', { id: 'acc-1', useG1Credits: false, refresh: true }))
  assert.equal(okSet.status(), 200)
  assert.deepEqual(callsTo('setAccountUseG1Credits'), [['acc-1', false]])
  assert.deepEqual(evicted, ['acc-1'])
  const body = okSet.json() as { ok: boolean; balance?: number }
  assert.equal(body.ok, true)
  assert.equal(body.balance, 512)

  const okClear = await s.call('/plugins/agy-link/pool/credits', fakeReq('POST', '/', { id: 'acc-1', useG1Credits: null }))
  assert.equal(okClear.status(), 200)
  assert.deepEqual(callsTo('setAccountUseG1Credits').slice(-1), [['acc-1', undefined]])
})

test('POST /config validates autoCompactOverride and rejects the removed Gemini API key settings', async () => {
  const cfg: Record<string, unknown> = { ...BASE_CONFIG }
  const s = setup({ getConfig: () => cfg, setOverride: (k: string, v: unknown) => { cfg[k] = v } })
  const post = (key: string, value: unknown) => s.call('/plugins/agy-link/config', fakeReq('POST', '/', { key, value }))

  assert.equal((await post('autoCompactOverride', 'bad-pct')).status(), 400)
  for (const ok of ['80%', '800K', '700000', '']) assert.equal((await post('autoCompactOverride', ok)).status(), 200, ok)
  assert.equal(cfg.autoCompactOverride, '')

  for (const [key, value] of [
    ['authMode', 'gemini_api_key'],
    ['poolFallbackOrder', 'key_then_credits'],
    ['poolSelectionPolicy', 'manual_order'],
    ['credentialOrder', ['gemini_api_key']],
    ['geminiBaseUrl', 'https://relay.example'],
  ] as const) {
    const res = await post(key, value)
    assert.equal(res.status(), 400, key)
    assert.deepEqual(res.json(), { error: 'key not settable' })
    assert.equal(key in cfg && cfg[key] === value, false, key + ' must not be written')
  }
})
