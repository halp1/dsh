import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { Context } from '@deepseek-ai/cordis'
import { createHostServices } from '../../src/host/services.ts'
import { register as registerStatus } from '../../src/transport/http/routes/status.ts'
import { removeTempDir } from '../helpers/temp.ts'

function createSandbox(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'agy-status-sandbox-'))
  const saved: Record<string, string | undefined> = {}
  for (const k of Object.keys(process.env)) saved[k] = process.env[k]
  process.env.HOME = root
  process.env.USERPROFILE = root
  process.env.DSH_HOME = root
  process.env.DSH_STATE_DIR = root
  process.env.DSH_AGY_ACCOUNTS_DIR = root
  t.after(() => {
    for (const k of Object.keys(process.env)) {
      if (!(k in saved)) delete process.env[k]
    }
    for (const [k, v] of Object.entries(saved)) {
      if (v !== undefined) process.env[k] = v
    }
    removeTempDir(root)
  })
  return root
}

function mockRes() {
  let statusCode = 0
  let bodyStr = ''
  return {
    writeHead(code: number) { statusCode = code },
    end(data?: string) { if (data) bodyStr += data },
    get status() { return statusCode },
    json() { return JSON.parse(bodyStr) },
  }
}

test('status route filters catalogModels based on the active account capabilities', async (t) => {
  createSandbox(t)
  const fakeCtx = {
    logger: { info: () => {} },
    emit: () => {},
  } as unknown as Context
  const services = createHostServices(fakeCtx, { enabled: true })
  const routes = new Map<string, (req: any, res: any) => void>()
  registerStatus((route) => routes.set(route.path, route.handler), services)
  const statusHandler = routes.get('/plugins/agy-link/status')!
  const readStatus = async () => {
    const res = mockRes()
    statusHandler({ method: 'GET' }, res)
    await new Promise((r) => setTimeout(r, 10))
    return res.json()
  }

  const pool = services.pool
  const acc = pool.ensurePrimaryAccount()
  pool.setActiveAccount(acc.id)

  pool.updateAccountQuotas(acc.id, {
    google: { remainingFraction: 1 },
    argon: { remainingFraction: 1, models: [{ modelId: 'gemini-4-argon', displayName: 'Gemini 4 Argon' }] },
  })
  const withArgon = (await readStatus()).catalogModels as Array<{ id: string }>
  assert.ok(withArgon.some((m) => m.id.includes('argon')), 'an argon-capable account sees argon in catalogModels')

  pool.clearQuotaFamily(acc.id, 'argon')
  pool.updateAccountQuotas(acc.id, {
    google: { remainingFraction: 1, models: [{ modelId: 'gemini-3.8-pro', displayName: 'Gemini 3.8 Pro' }] },
    anthropic: { remainingFraction: 1 },
  })
  const data = await readStatus()
  const withoutArgon = data.catalogModels as Array<{ id: string }>
  assert.equal(withoutArgon.some((m) => m.id.includes('argon')), false, 'without argon quota the account must not offer argon')
  assert.equal((data.catalog as { count: number }).count, withoutArgon.length, 'catalog.count tracks active supported models count')

  const accCatMap = (services.catalog as unknown as { accountCatalogs: Map<string, unknown> }).accountCatalogs
  accCatMap.set(acc.id, {
    source: 'discovered',
    models: [
      { id: 'gemini-4-argon', name: 'Gemini 4 Argon', efforts: ['low', 'high'] },
      { id: 'gemini-3.8-flash', name: 'Gemini 3.8 Flash', efforts: ['low'] },
    ],
    discoveredAt: Date.now(),
  })
  const discovered = (await readStatus()) as { accountModels: Record<string, Array<{ id: string }>> }
  assert.deepEqual(discovered.accountModels[acc.id]?.map((m) => m.id), ['gemini-4-argon', 'gemini-3.8-flash'])
})

test('issue #131: status offers quota-derived models and echoes the selectedModels whitelist', async (t) => {
  createSandbox(t)
  const fakeCtx = {
    logger: { info: () => {} },
    emit: () => {},
  } as unknown as Context

  // No agy binary in the sandbox: the CLI catalog is the fallback rows, so any
  // model reachable only through the quota snapshot proves the merge happened.
  const services = createHostServices(fakeCtx, { enabled: true })
  const routes = new Map<string, (req: any, res: any) => void>()
  registerStatus((route) => routes.set(route.path, route.handler), services)

  const pool = services.pool
  const acc = pool.ensurePrimaryAccount()
  pool.updateAccountQuotas(acc.id, {
    google: {
      remainingFraction: 1,
      models: [
        { modelId: 'gemini-4-neon-low', displayName: 'Gemini 4 Neon (Low)' },
        { modelId: 'gemini-4-neon-high', displayName: 'Gemini 4 Neon (High)' },
        { modelId: 'gemini-9-quota-only', displayName: 'Gemini 9 Quota Only' },
      ],
    },
  })
  pool.setActiveAccount(acc.id)

  services.setOverride('selectedModels', ['gemini-4-hydrogen'])

  const res = mockRes()
  routes.get('/plugins/agy-link/status')!({ method: 'GET' }, res)
  await new Promise((r) => setTimeout(r, 20))

  const body = res.json()
  const ids = (body.catalogModels as Array<{ id: string }>).map((m) => m.id)
  assert.ok(ids.includes('gemini-9-quota-only'), 'a quota-only model must be selectable in the panel')
  assert.ok(ids.includes('gemini-4-neon'), 'effort variants fold into one selectable row')
  assert.deepEqual(body.selectedModels, ['gemini-4-hydrogen'], 'the panel needs the current whitelist')
  // The panel list is the full selectable set on purpose: a deselected model
  // must stay clickable or the user could never re-enable it.
  assert.ok(ids.includes('gemini-4-hydrogen'), 'the whitelisted model is present')
  assert.equal(ids.length >= 3, true)
})
