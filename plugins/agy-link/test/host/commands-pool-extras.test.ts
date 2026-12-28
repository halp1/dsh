import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { defaultConfig, type PluginConfig } from '../../src/common/types.ts'
import type { ManagedAccount } from '../../src/common/pool-types.ts'
import { RoutingChangeBus } from '../../src/common/routing-bus.ts'
import { agyCommandDefinition } from '../../src/host/commands.ts'
import { AccountPoolManager } from '../../src/host/pool.ts'

test('/agy credits and /agy reset-card cover global/account toggles, credit balance check, ACP eviction, and banked reset listing', async (t) => {
  const tmpHome = mkdtempSync(join(tmpdir(), 'agy-cmd-extras-'))
  t.after(() => rmSync(tmpHome, { recursive: true, force: true }))

  const pool = new AccountPoolManager(tmpHome)
  const acc = pool.ensurePrimaryAccount(undefined, 'Primary')
  const bus = new RoutingChangeBus()
  const cfg: PluginConfig = { ...defaultConfig() }
  const configWrites: Array<[string, unknown]> = []
  const evicted: string[] = []
  let pickerCalls = 0
  let nextBalance: number | null = 420

  const quotaStub = {
    refreshAccountCredits: async (a: ManagedAccount) => {
      if (nextBalance !== null) a.aiCreditsBalance = nextBalance
      return nextBalance
    },
  }

  const def = agyCommandDefinition({
    cfg: () => cfg,
    bin: () => null,
    version: () => '1.5.18',
    auth: () => null,
    catalog: () => ({ get: () => ({ source: 'fallback', models: [] }) }) as never,
    store: () => ({ all: () => ({}) }) as never,
    pool: () => pool,
    quota: () => quotaStub as never,
    routingBus: () => bus,
    setOverride: (k, v) => { (cfg as unknown as Record<string, unknown>)[k] = v },
    onConfigWritten: (k, v) => { configWrites.push([k, v]) },
    notifyPicker: () => { pickerCalls++ },
    evictAcpAccount: (id) => { evicted.push(id) },
    lastRun: () => null,
    runDoctor: async () => '',
  })

  // /agy credits overview + global on/off
  assert.ok((await def.handler({ rawInput: 'credits' } as never)).text?.includes('Primary'))
  assert.equal((await def.handler({ rawInput: 'credits on' } as never)).kind, 'success')
  assert.equal(cfg.useG1Credits, true)
  assert.deepEqual(configWrites.at(-1), ['useG1Credits', true])

  // per-account inspect + override + eviction + balance check
  assert.ok((await def.handler({ rawInput: `credits ${acc.id}` } as never)).text?.includes('inherit global'))
  assert.equal((await def.handler({ rawInput: `credits ${acc.id} off` } as never)).kind, 'success')
  assert.equal(pool.getAccount(acc.id)?.useG1Credits, false)
  assert.ok(evicted.includes(acc.id))

  assert.equal((await def.handler({ rawInput: `credits ${acc.id} default` } as never)).kind, 'success')
  assert.equal(pool.getAccount(acc.id)?.useG1Credits, undefined)

  const busBeforeBal = bus.currentVersion
  const balRes = await def.handler({ rawInput: `credits ${acc.id} balance` } as never)
  assert.equal(balRes.kind, 'success')
  assert.ok(balRes.text?.includes('420'))
  assert.ok(bus.currentVersion > busBeforeBal)

  nextBalance = null
  assert.equal((await def.handler({ rawInput: `credits ${acc.id} check` } as never)).kind, 'error')
  assert.equal((await def.handler({ rawInput: 'credits unknown on' } as never)).kind, 'error')

  // /agy reset-card list
  assert.ok((await def.handler({ rawInput: `reset-card ${acc.id}` } as never)).text?.includes('No banked quota reset cards'))
  pool.getAccount(acc.id)!.bankedResets = [
    { resetId: 'rc-1', displayLabel: 'Bonus Reset', remainingCount: 2, claimable: true },
    { resetId: 'rc-2', displayLabel: 'Locked', ineligibleReason: 'cooldown active' },
  ]
  const listRes = await def.handler({ rawInput: `reset-card ${acc.id}` } as never)
  assert.ok(listRes.text?.includes('rc-1'))
  assert.ok(listRes.text?.includes('cooldown active'))
  assert.ok(pickerCalls > 0)

  // No-pool / no-quota error paths
  const bareDef = agyCommandDefinition({
    cfg: () => cfg,
    bin: () => null,
    version: () => null,
    auth: () => null,
    catalog: () => ({ get: () => ({ source: 'fallback', models: [] }) }) as never,
    store: () => ({ all: () => ({}) }) as never,
    setOverride: () => {},
    lastRun: () => null,
    runDoctor: async () => '',
  })
  assert.equal((await bareDef.handler({ rawInput: 'credits acc-1 off' } as never)).kind, 'error')
  assert.equal((await bareDef.handler({ rawInput: 'reset-card' } as never)).kind, 'error')
})
