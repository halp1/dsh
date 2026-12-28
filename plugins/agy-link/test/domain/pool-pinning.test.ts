import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { shouldPollAccount } from '../../src/common/pool-types.ts'
import { AccountPoolManager, defaultPoolDir } from '../../src/host/pool.ts'

test('selectAccount gates the single account by model support, argon capability, and learned unsupported models', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-pool-models-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const pool = new AccountPoolManager(dir)
  const primary = pool.getAccount('acc_primary')!
  pool.updateAccountQuotas(primary.id, {
    google: { remainingFraction: 1 },
    anthropic: {
      remainingFraction: 1,
      models: [
        { modelId: 'claude-opus-5-5-low' },
        { modelId: 'claude-opus-5-5-medium' },
        { modelId: 'claude-opus-5-5-high' },
      ],
    },
  })

  assert.equal(pool.selectAccount('google')?.id, primary.id)
  assert.equal(pool.selectAccount('argon'), null, 'an account without Argon evidence must not serve argon')
  assert.equal(pool.selectAccount('anthropic', 'claude-opus-5-5')?.id, primary.id)
  assert.equal(pool.selectAccount('anthropic', 'claude-opus-4-6-thinking'), null, 'a model missing from the account quota list is not served')

  pool.markModelUnsupported(primary.id, 'claude-opus-5-5')
  assert.equal(pool.selectAccount('anthropic', 'claude-opus-5-5'), null, 'a learned unsupported model is excluded')

  pool.updateAccountQuotas(primary.id, { argon: { remainingFraction: 1 } })
  assert.equal(pool.selectAccount('argon')?.id, primary.id)
})

test('defaultPoolDir recovers when home directory is inside an isolated account path', () => {
  const savedStateDir = process.env.DSH_STATE_DIR
  try {
    // An explicit home always wins: accounts spawned inside an isolated
    // HOME must resolve to that home, not the parent process's state dir.
    process.env.DSH_STATE_DIR = '/tmp/some-other-state'
    assert.equal(
      defaultPoolDir('C:\\Users\\kybco\\.dsh\\agy-accounts\\acc_1793341113485_51ytc'),
      join('C:\\Users\\kybco', '.dsh', 'agy-accounts'),
    )
    assert.equal(
      defaultPoolDir('/home/user/.dsh/agy-accounts/acc_1793341113485_51ytc'),
      join('/home/user', '.dsh', 'agy-accounts'),
    )
    assert.equal(
      defaultPoolDir('C:\\Users\\kybco'),
      join('C:\\Users\\kybco', '.dsh', 'agy-accounts'),
    )
    // With no explicit home the host's state dir is authoritative.
    assert.equal(defaultPoolDir(), join('/tmp/some-other-state', 'agy-accounts'))
  } finally {
    if (savedStateDir === undefined) delete process.env.DSH_STATE_DIR
    else process.env.DSH_STATE_DIR = savedStateDir
  }
})

test('shouldPollAccount polls until ALL known quota families are in active cooldown', () => {
  const now = Date.now()
  const base = {
    id: 'acc-poll',
    alias: 'poll',
    dir: '',
    enabled: true,
    createdAt: 1,
  }

  // Only Google is cooling, while Argon is healthy -> keep polling so healthy families refresh.
  assert.equal(shouldPollAccount({
    ...base,
    cooldowns: { google: { cooldownUntil: now + 60_000, reason: '429', consecutiveFailures: 1 } },
    quotas: {
      google: { remainingFraction: 0, updatedAt: now },
      argon: { weeklyFraction: 1, updatedAt: now },
    },
  }), true)

  // Every known family is in active cooldown -> skip unattended poll.
  assert.equal(shouldPollAccount({
    ...base,
    cooldowns: {
      google: { cooldownUntil: now + 60_000, reason: '429', consecutiveFailures: 1 },
      argon: { cooldownUntil: now + 60_000, reason: '429', consecutiveFailures: 1 },
    },
    quotas: {
      google: { remainingFraction: 0, updatedAt: now },
      argon: { weeklyFraction: 0, updatedAt: now },
    },
  }), false)

  // Empty quotas fallback: any active cooldown stops unattended polling.
  assert.equal(shouldPollAccount({
    ...base,
    cooldowns: { google: { cooldownUntil: now + 60_000, reason: '429', consecutiveFailures: 1 } },
    quotas: {},
  }), false)
})
