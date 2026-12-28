import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { ManagedAccount } from '../../src/common/pool-types.ts'
import {
  orderByExpiry,
  pickEligibleAccount,
  resolveEligibleActiveAccountId,
} from '../../src/domain/accounts/selection.ts'

const NOW = Date.parse('2026-11-25T00:00:00Z')
const iso = (h: number) => new Date(NOW + h * 3600_000).toISOString()

function acc(id: string, models: string[], weeklyInH = 100): ManagedAccount {
  return {
    id,
    alias: id,
    dir: '',
    enabled: true,
    createdAt: 0,
    cooldowns: {},
    quotas: {
      google: {
        remainingFraction: 1,
        weeklyFraction: 1,
        resetTime: iso(5),
        weeklyResetTime: iso(weeklyInH),
        models: models.map((modelId) => ({ modelId, remainingFraction: 1 })),
      },
    },
  } as ManagedAccount
}

const hOnly = () => acc('h-only', ['gemini-4-hydrogen', 'gemini-4-carbon'], 100)
const dual = () => acc('dual', ['gemini-4-hydrogen-high', 'gemini-4-neon', 'gemini-4-carbon'], 10)

test('pinned broader account stays strictly locked for Hydrogen even when a narrower account exists', () => {
  const accounts = [hOnly(), dual()]
  assert.equal(pickEligibleAccount(accounts, null, { family: 'google', model: 'gemini-4-hydrogen', activeId: 'dual', now: NOW })?.id, 'dual')
  assert.equal(resolveEligibleActiveAccountId(accounts, { google: 'dual' }, 'google', null, NOW, 'gemini-4-hydrogen'), 'dual')
  assert.equal(resolveEligibleActiveAccountId(accounts, { google: 'dual' }, 'google', null, NOW), 'dual')
})

test('orderByExpiry strictly follows expiry order regardless of exclusive model capabilities', () => {
  const broadSoon = acc('broad-soon', ['gemini-4-hydrogen', 'gemini-4-neon'], 2)
  const narrowLater = acc('narrow-later', ['gemini-4-hydrogen'], 50)
  assert.deepEqual(orderByExpiry([narrowLater, broadSoon], [narrowLater, broadSoon], 'google', undefined, NOW).map((a) => a.id), [
    'broad-soon',
    'narrow-later',
  ])
})
