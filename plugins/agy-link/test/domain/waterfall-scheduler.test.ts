import test from 'node:test'
import assert from 'node:assert/strict'
import { defaultPoolData, type AccountPoolData, type ManagedAccount } from '../../src/common/pool-types.ts'
import { PoolAdmin } from '../../src/domain/accounts/admin.ts'
import {
  recordCreditsFailureInData,
  recordCreditsSuccessInData,
  resetActivePointersInData,
} from '../../src/domain/accounts/pool-extra-ops.ts'
import {
  collectBankedResetHints,
  isAccountCreditsEligible,
  resolveWaterfallRoute,
  type WaterfallConfigView,
} from '../../src/domain/accounts/waterfall.ts'

function acc(id: string, over: Partial<ManagedAccount> = {}): ManagedAccount {
  return {
    id,
    alias: id,
    dir: '',
    enabled: true,
    createdAt: 1,
    cooldowns: {},
    quotas: {
      google: {
        remainingFraction: 0.8,
        weeklyFraction: 0.9,
        resetTime: new Date(Date.now() + 3_600_000).toISOString(),
        weeklyResetTime: new Date(Date.now() + 5 * 86_400_000).toISOString(),
        updatedAt: Date.now(),
      },
    },
    ...over,
  }
}

function baseCfg(over: Partial<WaterfallConfigView> = {}): WaterfallConfigView {
  return {
    authMode: 'google_pool',
    useG1Credits: true,
    poolFallbackOrder: 'credits_then_key',
    poolSelectionPolicy: 'expiry_first',
    ...over,
  }
}

test('resolveWaterfallRoute strictly prefers L1 pool_free over L2 credits', () => {
  const a1 = acc('a1', { useG1Credits: true, aiCreditsBalance: 500 })
  const data: AccountPoolData = { ...defaultPoolData(), accounts: [a1] }
  const decision = resolveWaterfallRoute({
    cfg: baseCfg(),
    poolData: data,
    family: 'google',
    model: 'gemini-4-hydrogen',
  })
  assert.equal(decision.kind, 'selected')
  if (decision.kind === 'selected') {
    assert.equal(decision.tier, 'pool_free')
    assert.equal(decision.fallback, false)
    assert.equal(decision.account.id, 'a1')
  }
})

test('L1 exhausted falls through to L2 pool_credits (exempt from L1 cooldown/bench), then unavailable, and auto-recovers to L1', () => {
  const now = 1_750_000_000_000
  const a1 = acc('a1', {
    cooldowns: { google: { cooldownUntil: now + 600_000, reason: 'quota', consecutiveFailures: 1 } },
    quotas: { google: { remainingFraction: 0.02, resetTime: new Date(now + 600_000).toISOString(), updatedAt: now } },
    useG1Credits: true,
    aiCreditsBalance: 200,
    bankedResets: [{ resetId: 'rc-1', displayLabel: 'Reset Pass', remainingCount: 2, claimable: true }],
  })
  const data: AccountPoolData = { ...defaultPoolData(), accounts: [a1] }
  const route = (at: number) => resolveWaterfallRoute({ cfg: baseCfg(), poolData: data, family: 'google', model: 'gemini-4-hydrogen', now: at })

  // Credits tier bypasses L1 cooldown + bench and surfaces banked reset hints.
  const l2 = route(now)
  assert.equal(l2.kind, 'selected')
  assert.equal(l2.tier, 'pool_credits')
  if (l2.kind === 'selected' && l2.tier === 'pool_credits') {
    assert.equal(l2.account.id, 'a1')
    assert.equal(l2.fallback, true)
  }
  assert.deepEqual(l2.bankedResetHints, [{ accountId: 'a1', alias: 'a1', count: 2 }])

  // Depleting AI credits leaves the L1 cooldown untouched and nothing else can serve.
  recordCreditsFailureInData(data, undefined, 'a1', 'Your AI credits balance is too low', { depleted: true, now })
  assert.equal(a1.aiCreditsBalance, 0)
  assert.ok(a1.cooldowns.google)
  assert.equal(isAccountCreditsEligible(a1, 'google', now, undefined, { useG1Credits: true }), false)
  assert.equal(route(now).kind, 'unavailable')

  // Once L1 resets and cooldown expires, L1 automatically recovers on the very next turn.
  a1.cooldowns = {}
  a1.quotas.google = { remainingFraction: 1, resetTime: new Date(now + 18_000_000).toISOString(), updatedAt: now + 700_000 }
  const recovered = route(now + 700_000)
  assert.equal(recovered.kind, 'selected')
  if (recovered.kind === 'selected') {
    assert.equal(recovered.tier, 'pool_free')
    assert.equal(recovered.fallback, false)
  }
})

test('poolSelectionPolicy honours expiry_first vs manual_order, policy switch pointer reset, and concurrent-pin guard', () => {
  const now = 1_750_000_000_000
  const laterReset = acc('acc_first_in_list', {
    quotas: {
      google: {
        remainingFraction: 0.9,
        resetTime: new Date(now + 4 * 3_600_000).toISOString(),
        weeklyResetTime: new Date(now + 6 * 86_400_000).toISOString(),
        updatedAt: now,
      },
    },
  })
  const soonReset = acc('acc_second_expiring', {
    quotas: {
      google: {
        remainingFraction: 0.9,
        resetTime: new Date(now + 1800_000).toISOString(),
        weeklyResetTime: new Date(now + 2 * 86_400_000).toISOString(),
        updatedAt: now,
      },
    },
  })
  const data: AccountPoolData = {
    ...defaultPoolData(),
    activeAccountIds: { google: 'acc_first_in_list' },
    lastActiveAccountId: 'acc_first_in_list',
    accounts: [laterReset, soonReset],
  }

  // Pinned stays sticky even under expiry_first until cleared or switched.
  const pinnedFirst = resolveWaterfallRoute({
    cfg: baseCfg({ authMode: 'google_pool', poolSelectionPolicy: 'expiry_first' }),
    poolData: data,
    family: 'google',
    model: 'gemini-4-hydrogen',
    now,
  })
  assert.equal(pinnedFirst.kind === 'selected' && pinnedFirst.tier !== 'gemini_api_key' && pinnedFirst.account.id, 'acc_first_in_list')

  // Switching policy clears stale pointers so expiry_first immediately picks soonReset.
  resetActivePointersInData(data)
  assert.deepEqual(data.activeAccountIds, {})
  assert.equal(data.lastActiveAccountId, undefined)

  const byExpiry = resolveWaterfallRoute({
    cfg: baseCfg({ authMode: 'google_pool', poolSelectionPolicy: 'expiry_first' }),
    poolData: data,
    family: 'google',
    model: 'gemini-4-hydrogen',
    now,
  })
  assert.equal(byExpiry.kind === 'selected' && byExpiry.tier !== 'gemini_api_key' && byExpiry.account.id, 'acc_second_expiring')

  // Clear pointer again -> manual_order strictly follows list order (acc_first_in_list).
  resetActivePointersInData(data)
  const byManual = resolveWaterfallRoute({
    cfg: baseCfg({ authMode: 'google_pool', poolSelectionPolicy: 'manual_order' }),
    poolData: data,
    family: 'google',
    model: 'gemini-4-hydrogen',
    now,
  })
  assert.equal(byManual.kind === 'selected' && byManual.tier !== 'gemini_api_key' && byManual.account.id, 'acc_first_in_list')

  // Concurrent manual-pin guard: advanceAccount must NOT clobber active pin moved elsewhere.
  const a3 = acc('acc_third')
  data.accounts.push(a3)
  data.activeAccountIds = { google: 'acc_third' }
  let persisted = 0
  const admin = new PoolAdmin({
    baseDir: '/tmp/unused',
    authStrikes: new Map(),
    getData: () => data,
    persist: () => { persisted += 1 },
    markKnown: () => undefined,
    pool: { hasDedicatedGroup: () => false },
    selectAccount: () => a3,
    getPolicy: () => 'manual_order',
  })
  const adv = admin.advanceAccount('acc_first_in_list', 'google')
  assert.equal(adv, 'acc_third')
  assert.equal(data.activeAccountIds.google, 'acc_third')
  assert.equal(persisted, 0, 'concurrent manual pin already valid -> no overwrite needed')
})

test('critical auth (TOS_VIOLATION) blocks L2 credits and recordCreditsSuccess keeps L1 cooldown intact', () => {
  const now = 1_750_000_000_000
  const tosAcc = acc('tos', {
    authRequired: true,
    authError: 'TOS_VIOLATION',
    useG1Credits: true,
    aiCreditsBalance: 999,
  })
  assert.equal(isAccountCreditsEligible(tosAcc, 'google', now, undefined, { useG1Credits: true }), false)

  const okAcc = acc('ok', {
    cooldowns: { google: { cooldownUntil: now + 900_000, reason: 'quota', consecutiveFailures: 2 } },
    creditsCooldown: { cooldownUntil: now - 10, reason: 'transient', consecutiveFailures: 1 },
    useG1Credits: true,
  })
  const data: AccountPoolData = { ...defaultPoolData(), accounts: [okAcc] }
  recordCreditsSuccessInData(data, 'ok', now)
  assert.equal(okAcc.creditsCooldown, undefined)
  assert.ok(okAcc.cooldowns.google, 'L2 credit success must preserve L1 family cooldown')
  assert.deepEqual(collectBankedResetHints([tosAcc, okAcc]), [])
})

