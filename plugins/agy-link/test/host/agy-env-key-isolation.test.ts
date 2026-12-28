import test from 'node:test'
import assert from 'node:assert/strict'
import { defaultConfig } from '../../src/common/types.ts'
import { buildAgyEnv } from '../../src/runtime/net/account-env.ts'

test('buildAgyEnv strips ambient Gemini API key vars and keeps the compact override', () => {
  const cfg = { ...defaultConfig(), autoCompactOverride: '80%' }
  const account = { id: 'acc_primary', alias: 'Primary', enabled: true, createdAt: 1, quotas: {}, cooldowns: {} }
  for (const acc of [undefined, account]) {
    const env = buildAgyEnv({
      ...(acc ? { account: acc } : {}),
      cfg,
      base: { GEMINI_API_KEY: 'ambient-leak', GOOGLE_API_KEY: 'ambient-leak', GOOGLE_GEMINI_BASE_URL: 'https://leak.example.com' },
    })
    assert.equal(env.GEMINI_API_KEY, undefined)
    assert.equal(env.GOOGLE_API_KEY, undefined)
    assert.equal(env.GOOGLE_GEMINI_BASE_URL, undefined)
    assert.equal(env.AGY_CLI_AUTO_COMPACT_OVERRIDE, '80%')
  }
})
