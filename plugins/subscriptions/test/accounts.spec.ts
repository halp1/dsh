/**
 * AccountTokenManager: one lazily-built TokenManager per account, so refresh
 * coalescing and permanent-failure removal stay scoped to a single account.
 * All tests run over an in-memory store backend (the `io` seam).
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { LlmError } from '@deepseek-ai/dsh-llm'
import { AccountTokenManager } from '../src/providers/accounts.js'
import { withAccountRefreshLock } from '../src/auth/store.js'
import type { AccountEntry, ProviderId } from '../src/auth/store.js'

interface TestSession {
  accessToken: string
  refreshToken: string
  expiresAt: number
}

function session(accessToken: string, expiresInMs = 3_600_000): TestSession {
  return { accessToken, refreshToken: `${accessToken}-rt`, expiresAt: Date.now() + expiresInMs }
}

/** An in-memory multi-account store; `refresh` counts calls per account. */
function harness(options: {
  accounts?: Record<string, TestSession>
  refresh?: (account: string, session: TestSession) => Promise<TestSession>
  permanent?: (account: string, error: unknown) => boolean
} = {}) {
  const stored = new Map<string, TestSession>(Object.entries(options.accounts ?? {}))
  const removed: string[] = []
  const notified: string[] = []
  const refreshes: string[] = []
  const tokens = new AccountTokenManager<TestSession>({
    provider: 'codex' as ProviderId,
    displayName: 'Test',
    makeOptions: account => ({
      preemptMs: 60_000,
      refresh: async (current) => {
        refreshes.push(account)
        const next = await (options.refresh ?? (() => Promise.resolve(current)))(account, current)
        return next
      },
      isPermanent: error => options.permanent?.(account, error) ?? false,
    }),
    onAccountRemoved: (account) => {
      notified.push(account)
    },
    io: {
      list: () => Promise.resolve([...stored.entries()].map(([key, s]) => ({ key, session: s }) as AccountEntry<TestSession>)),
      get: account => Promise.resolve(account === undefined ? stored.values().next().value : stored.get(account)),
      save: (account, s) => {
        stored.set(account, s)
        return Promise.resolve()
      },
      remove: (account) => {
        stored.delete(account)
        removed.push(account)
        return Promise.resolve()
      },
    },
  })
  return { tokens, stored, removed, notified, refreshes }
}

test('session() without an account serves the default (first) account', async () => {
  const { tokens } = harness({ accounts: { a1: session('at-1'), a2: session('at-2') } })
  assert.equal((await tokens.session()).accessToken, 'at-1')
  assert.equal((await tokens.session('a2')).accessToken, 'at-2')
})

test('session() with no accounts throws MISSING_CREDENTIAL', async () => {
  const { tokens } = harness()
  await assert.rejects(
    tokens.session(),
    (error: unknown) => error instanceof LlmError && error.code === 'MISSING_CREDENTIAL',
  )
})

test('concurrent refreshes of one account coalesce; accounts refresh independently', async () => {
  let calls = 0
  const { tokens, refreshes } = harness({
    accounts: {
      a1: session('at-1', 1000), // inside the preempt window → refreshes
      a2: session('at-2', 1000),
    },
    refresh: async (_account, current) => {
      calls += 1
      await new Promise(resolve => setTimeout(resolve, 10))
      return { ...current, accessToken: `${current.accessToken}-new`, expiresAt: Date.now() + 3_600_000 }
    },
  })
  const [s1, s2, s3] = await Promise.all([tokens.session('a1'), tokens.session('a1'), tokens.session('a2')])
  assert.equal(s1.accessToken, 'at-1-new')
  assert.equal(s2.accessToken, 'at-1-new')
  assert.equal(s3.accessToken, 'at-2-new')
  assert.equal(calls, 2, 'one refresh per account, not per call')
  assert.deepEqual(refreshes.sort(), ['a1', 'a2'])
})

test('legacy and canonical keys share one in-flight refresh', async () => {
  const expired = session('old', 1000)
  const stored = new Map<string, TestSession>([['canonical', expired]])
  let calls = 0
  const tokens = new AccountTokenManager<TestSession>({
    provider: 'codex', displayName: 'Test',
    makeOptions: () => ({ preemptMs: 60_000, refresh: async current => {
      calls += 1
      await new Promise(resolve => setTimeout(resolve, 10))
      return { ...current, accessToken: 'new', expiresAt: Date.now() + 3_600_000 }
    }, isPermanent: () => true }),
    io: {
      list: () => Promise.resolve([{ key: 'canonical', session: stored.get('canonical')! }]),
      get: key => Promise.resolve(stored.get(key === 'legacy' ? 'canonical' : key ?? 'canonical')),
      save: (_key, value) => { stored.set('canonical', value); return Promise.resolve() },
      remove: () => { stored.delete('canonical'); return Promise.resolve() },
      resolve: key => Promise.resolve(key === 'legacy' ? 'canonical' : key),
    },
  })
  const [legacy, canonical, defaultSession] = await Promise.all([
    tokens.session('legacy'), tokens.session('canonical'), tokens.session(),
  ])
  assert.equal(calls, 1)
  assert.deepEqual([legacy.accessToken, canonical.accessToken, defaultSession.accessToken], ['new', 'new', 'new'])
  assert.equal(stored.has('canonical'), true)
})

test('a permanent refresh failure removes only that account and notifies once', async () => {
  const { tokens, stored, removed, notified } = harness({
    accounts: { a1: session('at-1', 1000), a2: session('at-2') },
    refresh: () => Promise.reject(new Error('invalid_grant')),
    permanent: () => true,
  })
  await assert.rejects(
    tokens.session('a1'),
    (error: unknown) => error instanceof LlmError && error.code === 'INVALID_CREDENTIAL',
  )
  assert.deepEqual(removed, ['a1'])
  assert.deepEqual(notified, ['a1'])
  assert.equal(stored.has('a1'), false)
  assert.equal(stored.has('a2'), true, 'the sibling account is untouched')
  // The survivor still serves.
  assert.equal((await tokens.session('a2')).accessToken, 'at-2')
})

test('makeOptions receives the account key (per-account refresh wiring)', async () => {
  const seen: string[] = []
  const stored = new Map<string, TestSession>([['a1', session('at-1', 1000)]])
  const tokens = new AccountTokenManager<TestSession>({
    provider: 'claude',
    displayName: 'Test',
    makeOptions: (account) => {
      seen.push(account)
      return {
        preemptMs: 60_000,
        refresh: current => Promise.resolve({ ...current, expiresAt: Date.now() + 3_600_000 }),
        isPermanent: () => false,
      }
    },
    io: {
      list: () => Promise.resolve([...stored.entries()].map(([key, s]) => ({ key, session: s }))),
      get: account => Promise.resolve(account === undefined ? undefined : stored.get(account)),
      save: (account, s) => {
        stored.set(account, s)
        return Promise.resolve()
      },
      remove: () => Promise.resolve(),
    },
  })
  await tokens.session('a1')
  assert.deepEqual(seen, ['a1'])
})

test('peek and hasSession read without refreshing', async () => {
  const { tokens, refreshes } = harness({ accounts: { a1: session('at-1', 1000) } })
  assert.equal((await tokens.peek('a1'))?.accessToken, 'at-1')
  assert.equal(await tokens.hasSession('a1'), true)
  assert.equal(await tokens.hasSession('nobody'), false)
  assert.deepEqual(refreshes, [])
})

test('a permanent refresh failure keeps a session that a concurrent re-login just saved', async () => {
  let reject!: (error: Error) => void
  const gate = new Promise<TestSession>((_, fail) => { reject = fail })
  const { tokens, stored, removed, notified } = harness({
    accounts: { a1: session('stale', -1) },
    refresh: () => gate,
    permanent: (_account, error) => error instanceof Error && error.message === 'invalid_grant',
  })
  const pending = tokens.session('a1')
  await new Promise(resolve => setTimeout(resolve, 10))
  stored.set('a1', session('fresh-login'))
  reject(new Error('invalid_grant'))
  assert.equal((await pending).accessToken, 'fresh-login', 'the re-login is served, not deleted')
  assert.deepEqual(removed, [])
  assert.deepEqual(notified, [])
  assert.equal(stored.get('a1')?.accessToken, 'fresh-login')
})

test('a permanent refresh failure still removes the account when nothing replaced it', async () => {
  const { tokens, stored, removed, notified } = harness({
    accounts: { a1: session('stale', -1) },
    refresh: () => Promise.reject(new Error('invalid_grant')),
    permanent: (_account, error) => error instanceof Error && error.message === 'invalid_grant',
  })
  await assert.rejects(tokens.session('a1'), (error: unknown) => error instanceof LlmError && error.code === 'INVALID_CREDENTIAL')
  assert.deepEqual(removed, ['a1'])
  assert.deepEqual(notified, ['a1'])
  assert.equal(stored.has('a1'), false)
})

test('a turned-off account keeps its login but leaves routing, and the default moves past it', async () => {
  const disabled = new Set(['a1'])
  const stored = new Map<string, TestSession>([['a1', session('at-1')], ['a2', session('at-2')]])
  const tokens = new AccountTokenManager<TestSession>({
    provider: 'codex', displayName: 'Test',
    makeOptions: () => ({ preemptMs: 60_000, refresh: current => Promise.resolve(current), isPermanent: () => false }),
    isEnabled: account => !disabled.has(account),
    io: {
      list: () => Promise.resolve([...stored.entries()].map(([key, s]) => ({ key, session: s }))),
      get: account => Promise.resolve(stored.get(account ?? 'a1')),
      save: (account, s) => { stored.set(account, s); return Promise.resolve() },
      remove: account => { stored.delete(account); return Promise.resolve() },
    },
  })
  assert.deepEqual((await tokens.list()).map(entry => entry.key), ['a2'])
  assert.deepEqual((await tokens.listAll()).map(entry => entry.key), ['a1', 'a2'])
  assert.equal((await tokens.session()).accessToken, 'at-2')
  disabled.add('a2')
  await assert.rejects(tokens.session(), (error: unknown) => error instanceof LlmError && error.code === 'MISSING_CREDENTIAL' && /turned off/.test(error.message))
  assert.equal(stored.size, 2)
})

test('a permanently rejected login stays listed for re-login and its dead token is never spent again', async () => {
  const stored = new Map<string, TestSession & { needsLogin?: boolean }>([['a1', session('stale', -1)], ['a2', session('at-2')]])
  let refreshes = 0
  const notified: string[] = []
  const tokens = new AccountTokenManager<TestSession & { needsLogin?: boolean }>({
    provider: 'claude', displayName: 'Test',
    makeOptions: () => ({ preemptMs: 60_000, refresh: () => { refreshes++; return Promise.reject(new Error('invalid_grant')) }, isPermanent: () => true }),
    onAccountRemoved: account => { notified.push(account) },
    io: {
      list: () => Promise.resolve([...stored.entries()].map(([key, s]) => ({ key, session: s }))),
      get: account => Promise.resolve(stored.get(account ?? 'a1')),
      save: (account, s) => { stored.set(account, s); return Promise.resolve() },
      remove: account => { stored.delete(account); return Promise.resolve() },
      markNeedsLogin: account => { stored.set(account, { ...stored.get(account)!, needsLogin: true }); return Promise.resolve() },
    },
  })
  const expired = (error: unknown) => error instanceof LlmError && error.code === 'INVALID_CREDENTIAL'
  await assert.rejects(tokens.session('a1'), expired)
  assert.equal(stored.get('a1')?.needsLogin, true, 'kept, not deleted')
  assert.deepEqual(notified, ['a1'])
  assert.deepEqual((await tokens.list()).map(entry => entry.key), ['a2'])
  assert.equal((await tokens.session()).accessToken, 'at-2', 'the default moves to a usable account')
  await assert.rejects(tokens.session('a1', true), expired)
  assert.equal(refreshes, 1, 'no second grant with the rejected token')
  stored.delete('a2')
  await assert.rejects(tokens.session(), expired)
})

test('two hosts sharing a store spend a refresh token once', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'refresh-lock-'))
  try {
    let stored = session('old', 0)
    const spent: string[] = []
    const host = () => new AccountTokenManager<TestSession>({
      provider: 'codex',
      displayName: 'Test',
      makeOptions: () => ({
        preemptMs: 60_000,
        refresh: async (current) => {
          spent.push(current.refreshToken)
          await new Promise(resolve => setTimeout(resolve, 50))
          return session('new')
        },
        isPermanent: () => false,
      }),
      io: {
        list: () => Promise.resolve([{ key: 'a', session: stored }]),
        get: () => Promise.resolve(stored),
        save: (_account, next) => { stored = next; return Promise.resolve() },
        remove: () => Promise.resolve(),
        exclusive: (account, work) => withAccountRefreshLock('codex', account, work, join(dir, 'auth.json')),
      },
    })
    const served = await Promise.all([host().session('a'), host().session('a')])
    assert.deepEqual(served.map(entry => entry.accessToken), ['new', 'new'])
    assert.deepEqual(spent, ['old-rt'])
  } finally {
    await rm(dir, { recursive: true })
  }
})
