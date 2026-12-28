// /pool contract: account listing and the surviving per-account mutations.
//
// Pins parameter forwarding, 400/500 mapping and the current "accept and answer
// 200" behaviour of the mutation routes.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { POOL_DATA, fakeReq, invoke, poolDouble, setup } from './http-contract-helpers.ts'

test('/pool returns pool data and /pool/enable maps failure to 400', async () => {
  let notified = 0
  const s = setup({
    pool: {
      getPoolData: () => POOL_DATA,
      getAccounts: () => [],
      getAccount: () => undefined,
      setAccountEnabled: () => false,
    },
    notifyPicker: () => {
      notified++
    },
  })
  const list = await invoke(s.route('/plugins/agy-link/pool'), fakeReq('GET'))
  assert.equal(list.status(), 200)
  assert.deepEqual(list.json(), POOL_DATA)

  const enable = await invoke(s.route('/plugins/agy-link/pool/enable'), fakeReq('POST', '/', { id: 'missing', enabled: false }))
  assert.equal(enable.status(), 400)
  assert.deepEqual(enable.json(), { ok: false, pool: POOL_DATA })
  assert.equal(notified, 0, 'a failed enable must not announce a picker update')

  const wrongMethod = await invoke(s.route('/plugins/agy-link/pool/enable'), fakeReq('GET'))
  assert.equal(wrongMethod.status(), 405)
  assert.deepEqual(wrongMethod.json(), { error: 'POST only' })
})

test('/pool mutation routes forward ids/params and always answer 200', async () => {
  const seen: Record<string, unknown[][]> = {}
  const rec = (name: string, ret: (args: unknown[]) => unknown) => (...args: unknown[]): unknown => {
    ;(seen[name] ??= []).push(args)
    return ret(args)
  }
  const pool = poolDouble({
    setAccountEnabled: rec('setAccountEnabled', (args) => args[0] === 'known'),
  })
  let notified = 0
  const quotaRefreshes: unknown[][] = []
  const s = setup({
    pool: pool.pool,
    notifyPicker: () => {
      notified++
    },
    catalog: {
      get: () => ({ source: 'fallback', models: [], lastError: null }),
      getAllKnownModels: () => [],
      forceRefresh: async () => undefined,
    },
    quota: {
      refreshAccountQuota: async (...args: unknown[]) => {
        quotaRefreshes.push(['account', ...args])
      },
      refreshAllQuotas: async (...args: unknown[]) => {
        quotaRefreshes.push(['all', ...args])
      },
    },
  })

  const enableOk = await invoke(s.route('/plugins/agy-link/pool/enable'), fakeReq('POST', '/', { id: 'known', enabled: true }))
  assert.equal(enableOk.status(), 200)
  assert.deepEqual(enableOk.json(), { ok: true, pool: POOL_DATA })
  assert.deepEqual(seen.setAccountEnabled, [['known', true]])

  // Missing `enabled` defaults to true (no 400).
  const enableDefault = await invoke(s.route('/plugins/agy-link/pool/enable'), fakeReq('POST', '/', { id: 'known' }))
  assert.equal(enableDefault.status(), 200)
  assert.deepEqual(seen.setAccountEnabled?.[1], ['known', true])

  const proxy = await invoke(s.route('/plugins/agy-link/pool/proxy'), fakeReq('POST', '/', { id: 'known', proxyUrl: 'http://p:1' }))
  assert.equal(proxy.status(), 200)
  assert.deepEqual(pool.callsTo('setAccountProxy'), [['known', 'http://p:1']])

  // Missing id is NOT validated on /proxy (current contract: 200).
  const proxyMissing = await invoke(s.route('/plugins/agy-link/pool/proxy'), fakeReq('POST', '/', {}))
  assert.equal(proxyMissing.status(), 200)
  assert.deepEqual(pool.callsTo('setAccountProxy')[1], ['', undefined])

  const clear = await invoke(s.route('/plugins/agy-link/pool/clear-cooldown'), fakeReq('POST', '/', { id: 'known', family: 'gemini' }))
  assert.equal(clear.status(), 200)
  assert.deepEqual(pool.callsTo('clearCooldown'), [['known', 'gemini', true]])

  // No id/family is still accepted (current contract: no validation).
  const clearEmpty = await invoke(s.route('/plugins/agy-link/pool/clear-cooldown'), fakeReq('POST', '/', {}))
  assert.equal(clearEmpty.status(), 200)
  assert.deepEqual(pool.callsTo('clearCooldown')[1], [undefined, undefined, true])

  const refreshAll = await invoke(s.route('/plugins/agy-link/pool/refresh-quota'), fakeReq('POST', '/', {}))
  assert.equal(refreshAll.status(), 200)
  assert.deepEqual(quotaRefreshes, [['all', true]])

  const refreshOne = await invoke(s.route('/plugins/agy-link/pool/refresh-quota'), fakeReq('POST', '/', { id: 'known' }))
  assert.equal(refreshOne.status(), 200)
  // getAccount default is undefined, so no per-account refresh fires.
  assert.deepEqual(quotaRefreshes, [['all', true]])

  assert.ok(notified >= 2, 'enable and clear-cooldown announce the picker')
})

test('pool GET and POST routes mask embedded proxy credentials in returned snapshots', async () => {
  const secretProxy = 'http://alice:supersecret@proxy.internal:8080'
  const acc = {
    id: 'acc_secret',
    alias: 'secret',
    dir: '/tmp/secret',
    enabled: true,
    createdAt: 1,
    proxyUrl: secretProxy,
    cooldowns: {},
    quotas: {},
  }
  const poolData = {
    version: 1,
    mode: 'sequential',
    defaultCooldownMs: 900_000,
    maxCooldownMs: 3_600_000,
    systemProxy: 'http://bob:hunter2@sys.internal:3128',
    accounts: [acc],
  }
  const double = poolDouble({
    getPoolData: () => poolData,
    getAccount: () => acc,
    getAccounts: () => [acc],
    setAccountEnabled: () => true,
    setAccountProxy: () => true,
  })
  const s = setup({ pool: double.pool })

  for (const [path, body] of [
    ['/plugins/agy-link/pool', undefined],
    ['/plugins/agy-link/pool/enable', { id: 'acc_secret', enabled: true }],
    ['/plugins/agy-link/pool/proxy', { id: 'acc_secret', proxyUrl: secretProxy }],
    ['/plugins/agy-link/pool/clear-cooldown', { id: 'acc_secret', family: 'google' }],
  ] as const) {
    const req = body ? fakeReq('POST', '/', body) : fakeReq('GET')
    const res = await invoke(s.route(path), req)
    assert.equal(res.status(), 200)
    const serialized = JSON.stringify(res.json())
    assert.equal(serialized.includes('supersecret'), false, `${path} must mask account proxyUrl password`)
    assert.equal(serialized.includes('hunter2'), false, `${path} must mask systemProxy password`)
  }
})
