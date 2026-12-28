import '../helpers/client-render.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { accountCoolingFamilies, isQuotaBenched } from '../../src/common/quota-bench.ts'
import { argonSharesGoogleGroup, sharedArgonPeerFamily, type ManagedAccount } from '../../src/common/pool-types.ts'
import { AccountPoolManager } from '../../src/host/pool.ts'
import { SessionStore } from '../../src/host/sessions.ts'
import { stickyAccount } from '../../src/provider/account-selection.ts'
import { createLiveQuotaController } from '../../src/provider/quota-failover.ts'
import { refreshAccountQuotaPipeline } from '../../src/features/quota/refresh.ts'
import { AccountsPanel } from '../../src/client/sections/AccountsPanel.ts'

const SHARED_GEMINI_DESC =
  'Models within this group: Gemini 4 Neon, Gemini 4 Carbon, Gemini 4 Argon, Gemini 4 Hydrogen, Orchestrator (Neon), Orchestrator (Carbon), Orchestrator (Argon), Gemini 3.8 Flash'
const FLASH_ONLY_DESC = 'Models within this group: Gemini 3.8 Flash'

const noopHandlers = {
  moveAccount: async () => {},
  setActiveAccount: async () => {},
  beginReauth: async () => {},
  removeAccount: async () => {},
  toggleAccountEnabled: async () => {},
  refreshQuota: async () => {},
  warmupAccount: async () => {},
  saveProxy: async () => {},
  saveAlias: async () => {},
  clearCooldown: async () => {},
}

const PRIMARY = 'acc_primary'

function makeSharedPool() {
  const dir = mkdtempSync(join(tmpdir(), 'agy-shared-argon-'))
  const pool = new AccountPoolManager(dir)
  const now = Date.now()
  const reset5h = new Date(now + 4 * 3_600_000).toISOString()
  const reset7d = new Date(now + 6 * 86_400_000).toISOString()
  pool.updateAccountQuotas(PRIMARY, {
    google: {
      remainingFraction: 0.9,
      resetTime: reset5h,
      weeklyFraction: 0.85,
      weeklyResetTime: reset7d,
      description: SHARED_GEMINI_DESC,
      updatedAt: now,
    },
  })
  return { dir, pool, reset5h, reset7d }
}

test('Gap 3: catalog propagation lets explainIneligibility/selectAccount/getPoolData recognize discovered Argon without quotas', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-argon-cat-'))
  try {
    const pool = new AccountPoolManager(dir)
    const argonCatalog = {
      source: 'discovered',
      models: [
        { id: 'gemini-4-argon' },
        { id: 'gemini-pro-orchestrator-argon' },
        { id: 'gemini-3.8-flash' },
      ],
    }
    pool.setCatalog({
      get: () => ({ source: 'fallback', models: [] }),
      getAccountCatalog: (id?: string) => (id === PRIMARY ? argonCatalog : undefined),
    })

    assert.equal(pool.explainIneligibility(pool.getAccount(PRIMARY)!, 'argon'), null)
    assert.equal(pool.selectAccount('argon', 'gemini-pro-orchestrator-argon')?.id, PRIMARY)
    assert.equal(pool.getPoolData().resolvedActiveAccountIds?.argon, PRIMARY)

    pool.updateAccountQuotas(PRIMARY, {
      google: {
        weeklyFraction: 1,
        models: [{ modelId: 'gemini-3.8-flash', remainingFraction: 1 }],
        updatedAt: Date.now(),
      },
    })
    assert.equal(
      pool.explainIneligibility(pool.getAccount(PRIMARY)!, 'argon'),
      'unsupported',
      'explicit non-Argon per-model breakdown must still reject even if catalog lists Argon',
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('Gap 1: shared-group google/argon cooldowns, countdowns, clearCooldown, and UI stay bidirectionally linked', () => {
  const { dir, pool, reset5h, reset7d } = makeSharedPool()
  try {
    const futureIso = new Date(Date.now() + 2 * 3_600_000).toISOString()

    // 1. google 429 cools BOTH google and argon
    pool.recordFailure(PRIMARY, 'google', 'RESOURCE_EXHAUSTED (code 429)', futureIso)
    assert.equal(pool.explainIneligibility(pool.getAccount(PRIMARY)!, 'argon'), 'cooldown')
    assert.equal(pool.explainIneligibility(pool.getAccount(PRIMARY)!, 'google'), 'cooldown')
    assert.equal(pool.selectAccount('argon', 'gemini-pro-orchestrator-argon'), null)

    const resetArgon = pool.getEarliestResetCountdown('argon')
    const availArgon = pool.getEarliestAvailableCountdown('argon')
    assert.ok(resetArgon !== null && resetArgon > 0, `expected >0 argon reset countdown, got ${resetArgon}`)
    assert.ok(availArgon !== null && availArgon > 0, `expected >0 argon available countdown, got ${availArgon}`)

    // UI/readout hygiene: shared-group cooling reports ['google'] (no duplicate argon), and AccountsPanel hides phantom Argon bar
    const cooled = pool.getAccount(PRIMARY)!
    assert.deepEqual(accountCoolingFamilies(cooled, Date.now()), ['google'])
    const panelTree = JSON.stringify(AccountsPanel({
      t: ((k: string) => k) as never,
      pool: pool.getPoolData(),
      accounts: [cooled],
      loadingAction: null,
      proxyInputs: {},
      setProxyInputs: () => {},
      editingProxyId: null,
      setEditingProxyId: () => {},
      aliasInputs: {},
      setAliasInputs: () => {},
      editingAliasId: null,
      setEditingAliasId: () => {},
      expandedModels: {},
      toggleExpand: () => {},
      optimisticActiveByFamily: {},
      warmupState: null,
      handlers: noopHandlers,
    }))
    assert.equal(panelTree.includes('"Argon"'), false, 'shared-group cooling must not render a phantom Argon bar')

    // 2. recordSuccess clears both peers, and the reverse direction links too
    pool.recordSuccess(PRIMARY, 'google')
    assert.equal(pool.explainIneligibility(pool.getAccount(PRIMARY)!, 'google'), null)
    assert.equal(pool.explainIneligibility(pool.getAccount(PRIMARY)!, 'argon'), null)

    pool.recordFailure(PRIMARY, 'argon', 'RESOURCE_EXHAUSTED (code 429)', futureIso)
    assert.equal(pool.explainIneligibility(pool.getAccount(PRIMARY)!, 'argon'), 'cooldown')
    assert.equal(pool.explainIneligibility(pool.getAccount(PRIMARY)!, 'google'), 'cooldown')
    pool.recordSuccess(PRIMARY, 'argon')
    assert.equal(pool.explainIneligibility(pool.getAccount(PRIMARY)!, 'argon'), null)
    assert.equal(pool.explainIneligibility(pool.getAccount(PRIMARY)!, 'google'), null)

    // 3. clearCooldown(id, 'argon', true) lifts both cooldown and quota bench for BOTH argon and google
    const now = Date.now()
    pool.updateAccountQuotas(PRIMARY, {
      google: {
        remainingFraction: 0.02,
        resetTime: reset5h,
        weeklyFraction: 0.5,
        weeklyResetTime: reset7d,
        description: SHARED_GEMINI_DESC,
        updatedAt: now,
      },
    })
    pool.recordFailure(PRIMARY, 'google', 'RESOURCE_EXHAUSTED (code 429)', futureIso)
    assert.equal(isQuotaBenched(pool.getAccount(PRIMARY)!, 'google', now), true)
    assert.equal(isQuotaBenched(pool.getAccount(PRIMARY)!, 'argon', now), true)

    pool.clearCooldown(PRIMARY, 'argon', true)
    assert.equal(isQuotaBenched(pool.getAccount(PRIMARY)!, 'google', now), false)
    assert.equal(isQuotaBenched(pool.getAccount(PRIMARY)!, 'argon', now), false)
    assert.equal(pool.explainIneligibility(pool.getAccount(PRIMARY)!, 'google'), null)
    assert.equal(pool.explainIneligibility(pool.getAccount(PRIMARY)!, 'argon'), null)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('Gap 1b: createLiveQuotaController records both families for shared-group subagent 429 when !alt', () => {
  const { dir, pool } = makeSharedPool()
  try {
    let killed = false
    const ctrl = createLiveQuotaController({
      pool,
      account: pool.getAccount(PRIMARY)!,
      inputFamily: 'argon',
      activeModel: 'gemini-pro-orchestrator-argon',
      emitNotice: () => {},
      onTriggerKill: () => { killed = true },
    })

    ctrl.handleQuotaExhausted({
      source: 'subagent-transcript',
      role: 'Worker',
      model: 'gemini-4-hydrogen',
      errorText: 'RESOURCE_EXHAUSTED (code 429): Individual quota reached. Resets in 2h0m0s.',
    })

    assert.equal(killed, false)
    assert.equal(ctrl.cooledFamilies().has('google'), true)
    assert.equal(ctrl.cooledFamilies().has('argon'), true)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('Gap 1c: steady-state shared-group CLI /usage refresh preserves active 429 cooldown', async () => {
  const { dir, pool } = makeSharedPool()
  try {
    const futureIso = new Date(Date.now() + 2 * 3_600_000).toISOString()
    pool.recordFailure(PRIMARY, 'google', 'RESOURCE_EXHAUSTED (code 429)', futureIso)
    assert.equal(pool.hasDedicatedGroup(PRIMARY, 'argon'), false)

    await refreshAccountQuotaPipeline(
      {
        pool,
        readCliUsageFamilies: async () => ({
          google: {
            remainingFraction: 0.9,
            resetTime: futureIso,
            weeklyFraction: 0.9,
            weeklyResetTime: futureIso,
            description: SHARED_GEMINI_DESC,
            updatedAt: Date.now(),
          },
        }),
        detectEmailFromLogs: () => undefined,
      },
      pool.getAccount(PRIMARY)!,
      true,
    )

    assert.equal(pool.explainIneligibility(pool.getAccount(PRIMARY)!, 'google'), 'cooldown')
    assert.equal(pool.explainIneligibility(pool.getAccount(PRIMARY)!, 'argon'), 'cooldown')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('Gap 2: setActiveAccount, markAccountActive, and stickyAccount link google <-> argon on a shared-group account', () => {
  const { dir, pool } = makeSharedPool()
  try {
    const store = new SessionStore(join(dir, 'sessions.json'))

    assert.equal(pool.setActiveAccount(PRIMARY, 'argon'), true)
    let data = pool.getPoolData()
    assert.equal(data.activeAccountIds?.argon, PRIMARY)
    assert.equal(data.activeAccountIds?.google, PRIMARY)
    assert.equal(data.lastActiveAccountId, PRIMARY)
    assert.ok((data.manualPinAtByFamily?.google ?? 0) > 0)

    pool.resetActivePointersForPolicyChange()
    pool.markAccountActive(PRIMARY, 'argon')
    data = pool.getPoolData()
    assert.equal(data.activeAccountIds?.argon, PRIMARY)
    assert.equal(data.activeAccountIds?.google, PRIMARY, 'an argon run on a shared group also moves the google pointer')
    assert.equal(data.lastActiveAccountId, PRIMARY)

    store.set(`sess-shared:${PRIMARY}`, {
      conversationId: 'conv-shared',
      lastMessageCount: 1,
      updatedAt: Date.now() + 10,
      model: 'gemini-pro-orchestrator-argon',
    })
    assert.equal(stickyAccount({ pool, store }, 'google', 'sess-shared', 'gemini-4-hydrogen')?.id, PRIMARY)
    assert.equal(stickyAccount({ pool, store }, 'argon', 'sess-shared', 'gemini-pro-orchestrator-argon')?.id, PRIMARY)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('Dedicated Argon isolation remains intact when quotas.argon exists', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-ded-argon-'))
  try {
    const pool = new AccountPoolManager(dir)
    const now = Date.now()
    const reset5h = new Date(now + 4 * 3_600_000).toISOString()
    const reset7d = new Date(now + 6 * 86_400_000).toISOString()
    pool.updateAccountQuotas(PRIMARY, {
      google: { remainingFraction: 1, resetTime: reset5h, weeklyFraction: 1, weeklyResetTime: reset7d, updatedAt: now },
      argon: { weeklyFraction: 1, weeklyResetTime: reset7d, updatedAt: now },
    })

    pool.markAccountActive(PRIMARY, 'argon')
    assert.equal(pool.getPoolData().activeAccountIds?.google, undefined, 'a dedicated argon run never moves the google pointer')
    assert.equal(pool.getPoolData().activeAccountIds?.argon, PRIMARY)

    pool.recordFailure(PRIMARY, 'argon', 'RESOURCE_EXHAUSTED (code 429)', reset5h)
    assert.equal(pool.explainIneligibility(pool.getAccount(PRIMARY)!, 'argon'), 'cooldown')
    assert.equal(pool.explainIneligibility(pool.getAccount(PRIMARY)!, 'google'), null)

    pool.recordFailure(PRIMARY, 'google', 'RESOURCE_EXHAUSTED (code 429)', reset5h)
    pool.recordSuccess(PRIMARY, 'argon')
    assert.equal(pool.explainIneligibility(pool.getAccount(PRIMARY)!, 'argon'), null)
    assert.equal(pool.explainIneligibility(pool.getAccount(PRIMARY)!, 'google'), 'cooldown')

    const store = new SessionStore(join(dir, 'sessions.json'))
    store.set(`sess-ded:${PRIMARY}`, {
      conversationId: 'conv-ded',
      lastMessageCount: 1,
      updatedAt: Date.now() + 20,
      model: 'gemini-pro-orchestrator-argon',
    })
    assert.equal(stickyAccount({ pool, store }, 'google', 'sess-ded', 'gemini-4-hydrogen'), undefined)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// Incident (2026-11-25): the primary account card showed TWO buckets — "Gemini
// 5h 63% / weekly 0%" and a second "Argon weekly 0%" row with the SAME reset
// instant. Upstream (agy 1.5.15+) reports the merged Gemini group under both
// keys: `quotas.google.description` enumerates "Gemini 4 Argon" as a member, and
// the extra `quotas.argon` row is the same physical bucket broken out per model.
// Presence of the argon row alone must not flip the account back to "independent
// ledgers" — the group's own membership list is the authoritative signal.
test('REGRESSION: a per-model argon row does not un-merge the shared Gemini group', () => {
  const now = Date.now()
  const weeklyReset = new Date(now + 6 * 86_400_000).toISOString()
  const merged = {
    id: 'acc_merged',
    alias: 'Merged',
    dir: '/tmp/merged',
    enabled: true,
    createdAt: now,
    lastUsedAt: now,
    quotas: {
      google: {
        remainingFraction: 0.63,
        resetTime: new Date(now + 3 * 3_600_000).toISOString(),
        weeklyFraction: 0,
        weeklyResetTime: weeklyReset,
        description: SHARED_GEMINI_DESC,
        updatedAt: now,
      },
      // Same bucket, reported again under the argon key (no 5h row of its own).
      argon: {
        weeklyFraction: 0,
        weeklyResetTime: weeklyReset,
        description: SHARED_GEMINI_DESC,
        updatedAt: now,
      },
    },
  } as unknown as ManagedAccount

  assert.equal(
    argonSharesGoogleGroup(merged),
    true,
    'google.description naming Argon proves one shared pool; the extra argon row is a per-model view of it',
  )
  assert.equal(sharedArgonPeerFamily(merged, 'google'), 'argon')
  assert.equal(sharedArgonPeerFamily(merged, 'argon'), 'google')

  // An account whose Gemini group does NOT name Argon keeps independent ledgers.
  const independent = {
    ...merged,
    quotas: {
      google: { remainingFraction: 0.63, weeklyFraction: 0.4, weeklyResetTime: weeklyReset, description: FLASH_ONLY_DESC, updatedAt: now },
      argon: { weeklyFraction: 0.9, weeklyResetTime: weeklyReset, updatedAt: now },
    },
  } as unknown as ManagedAccount
  assert.equal(argonSharesGoogleGroup(independent), false, 'a group that does not list Argon stays a separate ledger')

  // The card must show ONE bucket for the merged account…
  const renderCard = (acc: ManagedAccount): string => JSON.stringify(AccountsPanel({
    t: ((k: string) => k) as never,
    pool: undefined,
    accounts: [acc],
    loadingAction: null,
    proxyInputs: {},
    setProxyInputs: () => {},
    editingProxyId: null,
    setEditingProxyId: () => {},
    aliasInputs: {},
    setAliasInputs: () => {},
    editingAliasId: null,
    setEditingAliasId: () => {},
    expandedModels: {},
    toggleExpand: () => {},
    optimisticActiveByFamily: {},
    warmupState: null,
    handlers: noopHandlers,
  }))
  const mergedTree = renderCard(merged)
  assert.equal(
    (mergedTree.match(/"data-family":"google"/g) ?? []).length,
    1,
    'the merged account must render exactly one Gemini bucket',
  )
  assert.equal(
    (mergedTree.match(/"data-family":"argon"/g) ?? []).length,
    0,
    'no phantom Argon bucket when the Gemini group already contains Argon',
  )
  const independentTree = renderCard(independent)
  assert.equal(
    (independentTree.match(/"data-family":"argon"/g) ?? []).length,
    1,
    'an independent Argon ledger must keep its own bucket row',
  )

})
