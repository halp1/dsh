import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync, utimesSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { getAccountHealth, modelFamilyOf, shouldPollAccount } from '../../src/common/pool-types.ts'
import { parseResetDurationMs } from '../../src/common/types.ts'
import { sweepOldAgyLogs } from '../../src/domain/accounts/countdown.ts'
import { AccountPoolManager } from '../../src/host/pool.ts'

test('modelFamilyOf correctly categorizes models', () => {
  assert.equal(modelFamilyOf('gemini-3.7-flash'), 'google')
  assert.equal(modelFamilyOf('gemini-3.6-flash'), 'google')
  assert.equal(modelFamilyOf('gemini-3.1-pro'), 'google')
  assert.equal(modelFamilyOf('gemma-2-9b'), 'google')
  // Gemini 4 Argon bills its own weekly pool — never the plain Gemini family.
  assert.equal(modelFamilyOf('gemini-4-argon'), 'argon')
  assert.equal(modelFamilyOf('gemini-4-argon-low'), 'argon')
  assert.equal(modelFamilyOf('gemini-4-argon-medium'), 'argon')
  assert.equal(modelFamilyOf('gemini-4-argon-high'), 'argon')
  assert.equal(modelFamilyOf('claude-sonnet-4-6'), 'anthropic')
  assert.equal(modelFamilyOf('claude-3-7-sonnet'), 'anthropic')
  assert.equal(modelFamilyOf('claude-opus-4-6-thinking'), 'anthropic')
  assert.equal(modelFamilyOf('gpt-oss-120b-medium'), 'openai')
  assert.equal(modelFamilyOf('openai/gpt-4o'), 'openai')
  assert.equal(modelFamilyOf('custom-other-model'), 'unknown')
  assert.equal(modelFamilyOf(undefined), 'unknown')
})

test('load() falls back to the last-good snapshot when pool.json is torn', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-pool-lastgood-'))
  const pool = new AccountPoolManager(dir)
  const ids = pool.getAccounts().map((a) => a.id)
  pool.markAccountActive(ids[0]!) // force a persist so pool.json.last-good exists
  // A concurrent host process truncating the file used to leave the user with
  // an empty account pool; the last good snapshot must win instead.
  writeFileSync(join(dir, 'pool.json'), '{"accounts":[{"id":"a1')
  const reloaded = new AccountPoolManager(dir)
  assert.deepEqual(reloaded.getAccounts().map((a) => a.id), ids)
  assert.ok(existsSync(join(dir, 'pool.json.last-good')), 'a last-good snapshot is kept next to pool.json')
})

test('persist never reuses the fixed .pool.json.tmp name', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-pool-tmp-'))
  const pool = new AccountPoolManager(dir)
  writeFileSync(join(dir, '.pool.json.tmp'), 'sentinel')
  pool.markAccountActive(pool.getAccounts()[0]!.id)
  assert.equal(readFileSync(join(dir, '.pool.json.tmp'), 'utf8'), 'sentinel', 'a foreign fixed-name tmp is never written')
  assert.deepEqual(readdirSync(dir).filter((f) => f.endsWith('.tmp')), ['.pool.json.tmp'], 'no tmp litter is left behind')
})

test('markAccountActive records the in-use account and persists it', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-pool-active-'))
  const pool = new AccountPoolManager(dir)
  const a = pool.getAccount('acc_primary')!
  assert.equal(pool.getPoolData().lastActiveAccountId, undefined, 'nothing in use before the first spawn')

  pool.markAccountActive(a.id)
  assert.equal(pool.getPoolData().lastActiveAccountId, a.id)

  // A reload from disk must see the same single pointer.
  const reloaded = new AccountPoolManager(dir)
  assert.equal(reloaded.getPoolData().lastActiveAccountId, a.id)
})

test('AccountPoolManager bootstraps the system-HOME primary and persists slot config', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-pool-test-'))
  const pool = new AccountPoolManager(dir)

  const accounts = pool.getAccounts()
  assert.deepEqual(accounts.map((a) => a.id), ['acc_primary'])
  // Primary rides the real system HOME: no isolated dir, Keychain keeps agy signed in.
  assert.equal(accounts[0]?.systemHome, true)
  assert.equal(accounts[0]?.dir, '')
  assert.ok(existsSync(join(dir, 'pool.json')))
  const seeded = JSON.parse(readFileSync(join(dir, 'pool.json'), 'utf8')) as { primarySeeded?: boolean; primaryAccountId?: string }
  assert.equal(seeded.primarySeeded, true)
  assert.equal(seeded.primaryAccountId, 'acc_primary')

  pool.setAccountProxy('acc_primary', 'http://127.0.0.1:7890')
  assert.equal(new AccountPoolManager(dir).getAccount('acc_primary')?.proxyUrl, 'http://127.0.0.1:7890')
})

test('ensurePrimaryAccount reuses the existing primary row instead of creating another', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-primary-ensure-'))
  const pool = new AccountPoolManager(dir)
  const primary = pool.ensurePrimaryAccount('http://127.0.0.1:7890', 'Me')
  assert.equal(primary.id, 'acc_primary')
  assert.equal(primary.systemHome, true)
  assert.equal(primary.proxyUrl, 'http://127.0.0.1:7890')
  assert.equal(primary.alias, 'Me')
  assert.equal(primary.defaultAlias, false)
  const reloaded = new AccountPoolManager(dir)
  assert.deepEqual(reloaded.getAccounts().map((a) => a.id), ['acc_primary'])
  assert.equal(reloaded.getAccount('acc_primary')?.alias, 'Me')
})

test('loading legacy primary aliases never rewrites account data for localization', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-pool-primary-alias-'))
  writeFileSync(join(dir, 'pool.json'), JSON.stringify({
    version: 1, mode: 'sequential', defaultCooldownMs: 900000, maxCooldownMs: 3600000,
    primaryAccountId: 'acc_primary', accounts: [{ id: 'acc_primary', alias: '主账号 (系统登录)', dir: '', systemHome: true, enabled: true, createdAt: 1, cooldowns: {}, quotas: {} }],
  }), 'utf8')
  const before = readFileSync(join(dir, 'pool.json'), 'utf8')
  const pool = new AccountPoolManager(dir)
  const primary = pool.getAccount('acc_primary')!
  assert.equal(primary.alias, '主账号 (系统登录)')
  assert.equal(primary.defaultAlias, undefined)
  assert.equal(readFileSync(join(dir, 'pool.json'), 'utf8'), before)
  pool.setAccountAlias('acc_primary', 'Primary account (system sign-in)')
  const reloaded = new AccountPoolManager(dir).getAccount('acc_primary')!
  assert.equal(reloaded.alias, 'Primary account (system sign-in)')
  assert.equal(reloaded.defaultAlias, false)
})

test('family-scoped rate limit: a Claude 429 leaves Gemini on the same account', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-pool-drain-'))
  const pool = new AccountPoolManager(dir)
  const acc = pool.getAccount('acc_primary')!

  assert.equal(pool.selectAccount('anthropic')?.id, acc.id)
  assert.equal(pool.selectAccount('google')?.id, acc.id)

  pool.recordFailure(acc.id, 'anthropic', '429 Rate Limit', new Date(Date.now() + 300_000).toISOString())
  assert.equal(pool.selectAccount('anthropic'), null)
  assert.equal(pool.selectAccount('google')?.id, acc.id, 'family isolation')
  const countdown = pool.getEarliestResetCountdown('anthropic')
  assert.ok(typeof countdown === 'number' && countdown > 0)

  pool.clearCooldown(acc.id, 'anthropic')
  assert.equal(pool.selectAccount('anthropic')?.id, acc.id)
})

test('a corrupt or isolated-only pool.json comes back as the single primary', () => {
  const corruptDir = mkdtempSync(join(tmpdir(), 'agy-pool-corrupt-'))
  writeFileSync(join(corruptDir, 'pool.json'), '{ broken json', 'utf8')
  const corrupt = new AccountPoolManager(corruptDir)
  assert.deepEqual(corrupt.getAccounts().map((a) => a.id), ['acc_primary'])
  assert.equal(corrupt.selectAccount('google')?.id, 'acc_primary')
  assert.ok(readdirSync(corruptDir).some((f) => f.startsWith('pool.json.corrupt-')), 'the torn file is kept for forensics')

  // An upstream pool whose primary was deleted only holds isolated accounts: those are never routed to.
  const legacyDir = mkdtempSync(join(tmpdir(), 'agy-primary-legacy-'))
  const orphan = {
    id: 'acc_1787000000000_xx',
    alias: 'orphan',
    dir: join(legacyDir, 'acc_1787000000000_xx'),
    enabled: true,
    createdAt: 1787000000000,
    cooldowns: {},
    quotas: {},
    email: 'old.pool.account@gmail.com',
  }
  writeFileSync(
    join(legacyDir, 'pool.json'),
    JSON.stringify({ version: 1, mode: 'sequential', defaultCooldownMs: 900000, maxCooldownMs: 3600000, accounts: [orphan], primaryAccountId: orphan.id, primaryDismissed: true }),
    'utf8',
  )
  const legacy = new AccountPoolManager(legacyDir)
  assert.deepEqual(legacy.getAccounts().map((a) => a.id), ['acc_primary'])
  assert.equal(legacy.getPoolData().primaryAccountId, 'acc_primary')
  const persisted = JSON.parse(readFileSync(join(legacyDir, 'pool.json'), 'utf8')) as { accounts: { id: string }[] }
  assert.deepEqual(persisted.accounts.map((a) => a.id), ['acc_primary'])
})

test('parseResetDurationMs parses various rate limit durations', () => {
  // Compact durations
  assert.equal(parseResetDurationMs('RESOURCE_EXHAUSTED (code 429): Individual quota reached. Resets in 21m25s.'), 1285000)
  assert.equal(parseResetDurationMs('Rate limited. Resets in 2h26m6s.'), 8766000)
  assert.equal(parseResetDurationMs('Resets in 3m30s'), 210000)
  assert.equal(parseResetDurationMs('resets in 45s'), 45000)
  assert.equal(parseResetDurationMs('Resets in 1h'), 3600000)

  // Word-based durations
  assert.equal(parseResetDurationMs('Resets in 15 minutes'), 900000)
  assert.equal(parseResetDurationMs('retry after 30 seconds'), 30000)
  assert.equal(parseResetDurationMs('resets in 2 hours'), 7200000)

  // Invalid / empty
  assert.equal(parseResetDurationMs(undefined), undefined)
  assert.equal(parseResetDurationMs(''), undefined)
  assert.equal(parseResetDurationMs('regular error message without reset info'), undefined)
})

test('recordFailure parses reset duration from error text and sets safety buffer', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-pool-reset-'))
  const pool = new AccountPoolManager(dir)
  const accA = pool.getAccounts()[0]!

  // Record failure with reset text
  const errText = 'RESOURCE_EXHAUSTED (code 429): Individual quota reached. Resets in 21m25s.'
  const t0 = Date.now()
  pool.recordFailure(accA.id, 'google', errText)

  const cd = pool.getAccount(accA.id)?.cooldowns.google
  assert.ok(cd)
  // Expected cooldown = now + 1285s + 10s buffer
  const expectedMin = t0 + 1295 * 1000 - 500
  const expectedMax = t0 + 1295 * 1000 + 5000
  assert.ok(cd.cooldownUntil >= expectedMin && cd.cooldownUntil <= expectedMax)
})

test('resetAccountIdentity clears identity-bound state on external re-login', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-identity-reset-'))
  const pool = new AccountPoolManager(dir)
  const id = 'acc_primary'

  // Simulate the old account going down hard before the user re-logged in:
  pool.recordFailure(id, 'google', 'RESOURCE_EXHAUSTED (code 429): quota reached. Resets in 2h26m6s.')
  pool.markAuthRequired(id, 'invalid_grant')
  pool.updateAccountQuotas(id, { google: { remainingFraction: 0, updatedAt: Date.now() } }, 'old.account@gmail.com')
  const flagged = pool.getAccount(id)!
  assert.equal(flagged.email, 'old.account@gmail.com')
  assert.equal(flagged.authRequired, true)
  assert.ok(flagged.cooldowns.google)
  assert.ok(flagged.quotas.google)
  assert.equal(shouldPollAccount(flagged), false)

  // External re-login detected from logs -> full identity reset.
  pool.resetAccountIdentity(id, 'new.account@gmail.com')
  const fresh = pool.getAccount(id)!
  assert.equal(fresh.email, 'new.account@gmail.com')
  assert.equal(fresh.authRequired, undefined)
  assert.equal(fresh.authError, undefined)
  assert.deepEqual(fresh.cooldowns, {})
  assert.deepEqual(fresh.quotas, {})
  assert.equal(fresh.enabled, true)
  assert.equal(shouldPollAccount(fresh), true)
  assert.equal(pool.selectAccount('google')?.id, id)
})

test('issue #114: a terminal TOS quarantine survives automatic clearAuthRequired', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-tos-quarantine-'))
  const pool = new AccountPoolManager(dir)
  const acc = pool.getAccounts()[0]!
  const tos = 'HTTP 403: TOS_VIOLATION This service has been disabled. Appeal: https://forms.gle/x'
  pool.markAuthRequired(acc.id, tos)
  assert.equal(pool.getAccount(acc.id)?.authRequired, true)

  // The quota pipeline (and boot hygiene) clear the flag after any successful
  // OAuth refresh. A TOS-banned account still has a VALID refresh token, so
  // that success must NOT resurrect it.
  pool.clearAuthRequired(acc.id)
  assert.equal(pool.getAccount(acc.id)?.authRequired, true, 'terminal ban must be sticky')
  assert.equal(pool.getAccount(acc.id)?.authError, tos, 'appeal reason stays visible')

  // Only an explicit user action (re-login / import) may lift it.
  pool.clearAuthRequired(acc.id, true)
  assert.equal(pool.getAccount(acc.id)?.authRequired, undefined)

  pool.markAuthRequired(acc.id, 'invalid_grant: token expired')
  pool.clearAuthRequired(acc.id)
  assert.equal(pool.getAccount(acc.id)?.authRequired, undefined, 'ordinary auth failures still self-heal')
})

test('markAuthRequired quarantines a broken account from selectAccount until cleared', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-pool-auth-'))
  const pool = new AccountPoolManager(dir)
  const id = 'acc_primary'
  assert.equal(pool.selectAccount('google')?.id, id)

  pool.markAuthRequired(id, 'invalid_grant: Token expired')
  const flagged = pool.getAccount(id)!
  assert.equal(flagged.authRequired, true)
  assert.equal(getAccountHealth(flagged, 'google').status, 'auth_required')
  assert.equal(pool.selectAccount('google'), null)

  pool.clearAuthRequired(id)
  assert.equal(pool.getAccount(id)?.authRequired, undefined)
  assert.equal(pool.selectAccount('google')?.id, id)
})

test('sweepOldAgyLogs sweeps cli/acp log files older than retention days', () => {
  const home = mkdtempSync(join(tmpdir(), 'agy-pool-logs-'))
  const logDir = join(home, '.gemini', 'antigravity-cli', 'log')
  mkdirSync(logDir, { recursive: true })
  const oldLog = join(logDir, 'cli-old.log')
  const freshLog = join(logDir, 'cli-fresh.log')
  const unrelated = join(logDir, 'other-old.log')
  for (const f of [oldLog, freshLog, unrelated]) writeFileSync(f, 'log data', 'utf8')
  const tenDaysAgo = new Date(Date.now() - 10 * 86_400_000)
  utimesSync(oldLog, tenDaysAgo, tenDaysAgo)
  utimesSync(unrelated, tenDaysAgo, tenDaysAgo)

  assert.equal(sweepOldAgyLogs([], home, 7), 1)
  assert.equal(existsSync(oldLog), false)
  assert.equal(existsSync(freshLog), true)
  assert.equal(existsSync(unrelated), true, 'only agy cli-/acp- logs are swept')
})
