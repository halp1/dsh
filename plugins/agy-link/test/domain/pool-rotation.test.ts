import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { needsAuthReverify } from '../../src/common/pool-types.ts'
import { AccountPoolManager } from '../../src/host/pool.ts'

test('a 429 or a low-quota refresh benches the only account: selection returns null and getActiveAccountId falls back to it', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-pool-single-bench-'))
  const pool = new AccountPoolManager(dir)
  const acc = pool.getAccount('acc_primary')!

  assert.equal(pool.getActiveAccountId('google'), acc.id)
  assert.equal(pool.getPoolData().lastActiveAccountId, acc.id)

  pool.recordFailure(acc.id, 'google', '429 Rate Limit')
  assert.equal(pool.explainIneligibility(pool.getAccount(acc.id)!, 'google'), 'cooldown')
  assert.equal(pool.selectAccount('google'), null)
  assert.equal(pool.getActiveAccountId('google'), acc.id, 'no eligible account: fall back to the enabled primary instead of throwing')
  pool.recordSuccess(acc.id, 'google')
  assert.equal(pool.selectAccount('google')?.id, acc.id)

  // 2026-10-17 incident: 4% remaining must be benched proactively, not served until it dies.
  const futureReset = new Date(Date.now() + 13.5 * 3600_000).toISOString()
  pool.updateAccountQuotas(acc.id, {
    google: { remainingFraction: 0.040659066, resetTime: futureReset, weeklyFraction: 0.040659066, weeklyResetTime: futureReset, models: [] },
  })
  assert.equal(pool.isAccountEligible(pool.getAccount(acc.id)!, 'google'), false)
  assert.equal(pool.selectAccount('google'), null)
})

test('explainIneligibility separates quota rotation from cooldown, and clear-cooldown can lift it', () => {
  // Regression: every ineligible account used to be reported as "in cooldown",
  // and the advertised remedy `/agy clear-cooldown` only deleted cooldowns — so
  // a quota-benched account produced the same error forever.
  const dir = mkdtempSync(join(tmpdir(), 'agy-pool-quota-bench-'))
  const pool = new AccountPoolManager(dir)
  const acc = pool.getAccounts()[0]!
  const reset = new Date(Date.now() + 2 * 3600_000).toISOString()

  pool.updateAccountQuotas(acc.id, {
    google: {
      remainingFraction: 0.093,
      resetTime: reset,
      weeklyFraction: 0.5,
      weeklyResetTime: reset,
      updatedAt: Date.now(),
    },
  })

  const benched = pool.getAccount(acc.id)!
  assert.equal(pool.explainIneligibility(benched, 'google'), 'quota', 'a low-quota bench is not a cooldown')
  assert.equal(pool.isAccountEligible(benched, 'google'), false)
  const countdown = pool.getEarliestAvailableCountdown('google')
  assert.ok(countdown !== null && countdown > 1.9 * 3600_000 && countdown <= 2 * 3600_000)

  // A real 429 is a different reason, so the adapter can word its hint correctly.
  pool.recordFailure(acc.id, 'anthropic', '429 Rate Limit', reset)
  assert.equal(pool.explainIneligibility(pool.getAccount(acc.id)!, 'anthropic'), 'cooldown')

  // An account without Argon access reports 'unsupported', never 'quota' or 'cooldown'
  assert.equal(pool.explainIneligibility(acc, 'argon'), 'unsupported')

  // The user-facing clear also lifts the low-quota bench for the cached snapshot.
  pool.clearCooldown(acc.id, 'google', true)
  assert.equal(pool.isAccountEligible(pool.getAccount(acc.id)!, 'google'), true)
  assert.equal(pool.getEarliestAvailableCountdown('google'), null)

  // It only bridges the snapshot it overrode: fresh data re-arms the gate.
  pool.updateAccountQuotas(acc.id, {
    google: {
      remainingFraction: 0.093,
      resetTime: reset,
      weeklyFraction: 0.5,
      weeklyResetTime: reset,
      updatedAt: Date.now() + 1,
    },
  })
  assert.equal(pool.isAccountEligible(pool.getAccount(acc.id)!, 'google'), false)

  // Internal callers (orphan release, CLI quota cleanup) must not disable the gate.
  pool.clearCooldown(acc.id, 'google')
  assert.equal(pool.isAccountEligible(pool.getAccount(acc.id)!, 'google'), false)
})

test('lastActiveAccountId is cleared when the active account is disabled or requires auth', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-pool-cleanup-active-'))
  const pool = new AccountPoolManager(dir)
  const id = 'acc_primary'

  pool.markAccountActive(id)
  assert.equal(pool.getPoolData().lastActiveAccountId, id)

  pool.setAccountEnabled(id, false)
  assert.equal(pool.getPoolData().lastActiveAccountId, undefined)

  pool.setAccountEnabled(id, true)
  pool.markAccountActive(id)
  pool.markAuthRequired(id, 'revoked')
  assert.equal(pool.getPoolData().lastActiveAccountId, undefined)
})

test('getPoolData exposes authoritative activeAccountId, purges ghost abort cooldowns, and drops isolated accounts', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-pool-ghost-cd-'))
  const rawPool = {
    version: 1,
    accounts: [
      {
        id: 'acc_primary',
        alias: 'Primary',
        systemHome: true,
        dir: '',
        enabled: true,
        cooldowns: {
          google: {
            cooldownUntil: Date.now() + 600_000,
            reason: 'agy run aborted by caller',
          },
        },
        quotas: {},
      },
      {
        id: 'acc_sec',
        alias: 'Secondary',
        systemHome: false,
        dir: join(dir, 'acc_sec'),
        enabled: true,
        cooldowns: {},
        quotas: {},
      },
    ],
  }
  writeFileSync(join(dir, 'pool.json'), JSON.stringify(rawPool), 'utf8')

  const pool = new AccountPoolManager(dir)
  // Ghost cooldown on primary was purged
  assert.equal(pool.getAccount('acc_primary')?.cooldowns.google, undefined)
  // getPoolData exposes activeAccountId
  const data = pool.getPoolData()
  assert.equal(data.activeAccountId, 'acc_primary')
  // Isolated pool accounts from an upstream pool.json are dropped on load.
  assert.deepEqual(pool.getAccounts().map((a) => a.id), ['acc_primary'])
})

test('advanceAccount returns null when no other account is eligible', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-pool-advance-none-'))
  const pool = new AccountPoolManager(dir)
  const a = pool.getAccounts()[0]!
  pool.markAccountActive(a.id)
  // Only the account we are rotating away from exists: no move, no throw.
  assert.equal(pool.advanceAccount(a.id, 'google'), null)
  assert.equal(pool.getPoolData().lastActiveAccountId, a.id)
})

test('getEarliestAvailableCountdown reports quota-window resets, not just cooldowns', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-pool-eta-'))
  const pool = new AccountPoolManager(dir)
  const iso = (ms: number): string => new Date(ms).toISOString()
  const now = Date.now()
  // A fully quota-drained pool knows exactly when it comes back; the old
  // cooldown-only countdown reported "no ETA" for it.
  pool.updateAccountQuotas('acc_primary', {
    google: { remainingFraction: 0, resetTime: iso(now + 30 * 60_000), weeklyFraction: 0.5, weeklyResetTime: iso(now + 5 * 86_400_000) },
  })
  const eta = pool.getEarliestAvailableCountdown('google')
  assert.ok(eta !== null && eta > 25 * 60_000 && eta <= 31 * 60_000, `expected ~30m ETA, got ${String(eta)}`)
  assert.equal(pool.getEarliestResetCountdown('google'), null, 'the cooldown-only view still sees nothing')
})

test('a partial pool.json (missing cooldowns/quotas/enabled) is normalized instead of throwing', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-pool-partial-'))
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'pool.json'), JSON.stringify({
    version: 1,
    accounts: [{ id: 'acc_primary', alias: 'Primary', dir: '', systemHome: true, createdAt: Date.now() }],
  }), 'utf8')
  const pool = new AccountPoolManager(dir)
  // Before normalization `acc.cooldowns[family]` threw a TypeError inside
  // selectAccount, so EVERY turn failed with an opaque internal error.
  assert.equal(pool.selectAccount('google')?.id, 'acc_primary', 'a partial record must still be selectable')
  assert.equal(pool.getAccount('acc_primary')?.enabled, true, 'enabled defaults to true')
  assert.deepEqual(pool.getAccount('acc_primary')?.cooldowns, {})
  assert.deepEqual(pool.getAccount('acc_primary')?.quotas, {})
})

test('disabled account handling: needsAuthReverify skips disabled, nothing selects a disabled account, setPrimaryAccount re-enables', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-pool-disabled-'))
  const pool = new AccountPoolManager(dir)
  const primary = pool.getAccount('acc_primary')!

  primary.authRequired = true
  primary.authMarkedAt = Date.now() - 20 * 60_000
  primary.enabled = false
  assert.equal(needsAuthReverify(primary), false, 'disabled account must never be polled for reverification')
  primary.enabled = true
  assert.equal(needsAuthReverify(primary), true, 'enabled account is eligible for reverification')
  pool.clearAuthRequired(primary.id, true)

  pool.setAccountEnabled(primary.id, false)
  assert.equal(pool.getActiveAccountId('google'), undefined)
  assert.equal(pool.selectAccount('google'), null)
  assert.equal(pool.advanceAccount(primary.id, 'google'), null)

  pool.setPrimaryAccount(primary.id)
  assert.equal(pool.getAccount(primary.id)?.enabled, true)
  assert.equal(pool.getActiveAccountId('google'), primary.id)
})

test('getPoolData exposes systemProxy when defaultProxy is provided or system proxy is detected', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-system-proxy-'))
  const pool = new AccountPoolManager(dir)
  const poolData = pool.getPoolData('http://127.0.0.1:17891')
  assert.equal(poolData.systemProxy, 'http://127.0.0.1:17891')
})
