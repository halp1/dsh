// Model-scoped availability: an image-model 429 must pause ONLY that model.
//
// Google meters image generation against a per-model bucket inside the same
// `google` family (`quotas.google.models[].modelId = gemini-3.1-flash-image`),
// so the family is the wrong granularity for a 429. These tests pin the
// contract: family stays usable, the model cools down, selection skips it, and
// ImageService records the model bucket without cooling the family.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { defaultConfig, type AgyEvent } from '../../src/common/types.ts'
import type { StreamChunk } from '@deepseek-ai/dsh-llm'
import { baseModelSlug, type ManagedAccount } from '../../src/common/pool-types.ts'
import { isModelQuotaClear } from '../../src/domain/accounts/selection.ts'
import { AccountPoolManager } from '../../src/host/pool.ts'
import { createPoolQuotaHooks } from '../../src/provider/quota-failover.ts'
import { runViaAdapter } from '../../src/features/image/adapter-runner.ts'
import { ImageService } from '../../src/features/image/service.ts'

const IMAGE = 'gemini-3.1-flash-image'
const DRIVER = 'gemini-4-neon'

function fullGoogle(pool: AccountPoolManager, id: string, imageFraction = 1): void {
  pool.updateAccountQuotas(id, {
    google: {
      remainingFraction: 1,
      weeklyFraction: 1,
      updatedAt: Date.now(),
      models: [{ modelId: IMAGE, remainingFraction: imageFraction }],
    },
  })
}

function primaryPool(root: string): { pool: AccountPoolManager; a: ManagedAccount } {
  const pool = new AccountPoolManager(join(root, 'pool'))
  pool.setCatalog({
    get: () => ({ source: 'discovered', models: [{ id: DRIVER }, { id: IMAGE }, { id: 'gemini-3.8-flash' }] }),
  })
  const a = pool.getAccount('acc_primary')!
  fullGoogle(pool, a.id)
  return { pool, a }
}

describe('model-scoped cooldown', () => {
  test('a model 429 cools only that model; the family and its other models stay available', () => {
    const root = mkdtempSync(join(tmpdir(), 'agy-model-cd-'))
    try {
      const { pool, a } = primaryPool(root)
      pool.recordModelFailure(a.id, IMAGE, 'You have exhausted your capacity on this model.', '2026-11-23T20:46:40Z')

      const after = pool.getAccount(a.id)!
      assert.equal(after.cooldowns.google, undefined, 'the family must never be cooled by a model 429')
      assert.ok(after.modelCooldowns?.[baseModelSlug(IMAGE)], 'the image model carries the cooldown')
      assert.equal(pool.isAccountEligibleForModel(after, 'google', IMAGE), false)
      assert.equal(pool.isAccountEligibleForModel(after, 'google', DRIVER), true)
      assert.equal(isModelQuotaClear(after, 'google', IMAGE, Date.now()), false)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test('the cooldown persists across a pool reload and a success clears it', () => {
    const root = mkdtempSync(join(tmpdir(), 'agy-model-cd-persist-'))
    try {
      const dir = join(root, 'pool')
      const pool = new AccountPoolManager(dir)
      const a = pool.getAccount('acc_primary')!
      pool.recordModelFailure(a.id, IMAGE, 'capacity exhausted', '2026-11-23T20:46:40Z')

      const reloaded = new AccountPoolManager(dir)
      assert.ok(reloaded.getAccount(a.id)?.modelCooldowns?.[baseModelSlug(IMAGE)])

      reloaded.recordModelSuccess(a.id, IMAGE)
      assert.equal(reloaded.getAccount(a.id)?.modelCooldowns?.[baseModelSlug(IMAGE)], undefined)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test('selection takes a SECOND quota model into account (image bucket pre-filter)', () => {
    const root = mkdtempSync(join(tmpdir(), 'agy-model-cd-select-'))
    try {
      const { pool, a } = primaryPool(root)
      assert.equal(pool.selectAccount('google', DRIVER, IMAGE)?.id, a.id)

      fullGoogle(pool, a.id, 0)
      // Without the hint the family is healthy; the drained image bucket only matters as a second dimension.
      assert.equal(pool.selectAccount('google', DRIVER)?.id, a.id)
      assert.equal(pool.selectAccount('google', DRIVER, IMAGE), null)
      assert.equal(isModelQuotaClear(pool.getAccount(a.id)!, 'google', IMAGE, Date.now()), false)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('ImageService model-scoped quota failures', () => {
  test('preserves full quota reset window from chunked IMAGE_ERROR and avoids premature onModelSuccess', async () => {
    const root = mkdtempSync(join(tmpdir(), 'agy-img-chunked-429-'))
    try {
      const { pool, a } = primaryPool(root)
      const hooks = createPoolQuotaHooks(pool)
      const successCalls: string[] = []
      let attempts = 0
      const fullErr =
        'Encountered error in tool execution: image generation quota exceeded, try again later: '
        + 'transport error (ResourceExhausted, HTTP 429): You have exhausted your capacity on this model. '
        + 'Your quota will reset after 6h2m58s.: RESOURCE_EXHAUSTED (code 429): '
        + 'You have exhausted your capacity on this model. Your quota will reset after 6h2m58s.'

      const service = new ImageService({
        cfg: () => ({ ...defaultConfig(), imageRetries: 0, imageModel: DRIVER }),
        bin: () => '/fake/agy',
        poolQuotaHops: hooks.poolQuotaHops,
        imageQuotaModel: () => IMAGE,
        onQuotaExhausted: hooks.onQuotaExhausted,
        onModelSuccess: (accId, quotaModel) => {
          successCalls.push(accId)
          hooks.onModelSuccess(accId, quotaModel)
        },
        run: (call) =>
          runViaAdapter(
            {
              async *stream(options) {
                attempts++
                const opts = options as unknown as Record<string, unknown>
                const onAccount = opts.agyOnAccount as (info: { id?: string; home?: string }) => void
                const onEvent = opts.agyOnEvent as (ev: AgyEvent) => void
                onAccount({ id: a.id, home: root })
                onEvent({ kind: 'step', stepKey: 's1', stepKind: 'text', text: 'IMAGE_ERROR=Encounter', fragment: true })
                onEvent({ kind: 'step', stepKey: 's1', stepKind: 'text', text: fullErr.slice('Encounter'.length), fragment: true })
                yield { type: 'text-delta', index: 0, text: 'IMAGE_ERROR=Encounter' } as unknown as StreamChunk
                yield { type: 'text-delta', index: 0, text: fullErr.slice('Encounter'.length) } as unknown as StreamChunk
                yield { type: 'finish', reason: { kind: 'stop' } } as unknown as StreamChunk
              },
            },
            call,
          ),
      })

      const beforeMs = Date.now()
      const res = await service.generate({ prompt: 'a cat' })
      assert.equal(res.ok, false)
      assert.equal(res.code, 'NO_ACCOUNT')
      assert.equal(attempts, 1, 'the only account is model-cooled, so there is nothing to hop to')
      assert.deepEqual(successCalls, [], 'failed ok:true 429 attempt must not invoke onModelSuccess')
      const cd = pool.getAccount(a.id)?.modelCooldowns?.[baseModelSlug(IMAGE)]
      assert.ok(cd, 'chunked 429 must record modelCooldown')
      const remainingMs = cd.cooldownUntil - beforeMs
      assert.ok(remainingMs > 5 * 3600_000, 'reset duration (~6h) must survive chunking rather than falling back to 15m; got ' + remainingMs + 'ms')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test('does not clear an existing modelCooldown when an ok:true run fails without a valid artifact', async () => {
    const root = mkdtempSync(join(tmpdir(), 'agy-img-fail-no-clear-'))
    try {
      const { pool, a } = primaryPool(root)
      pool.recordModelFailure(a.id, IMAGE, 'prior 429', new Date(Date.now() + 3600_000).toISOString())
      const hooks = createPoolQuotaHooks(pool)

      const service = new ImageService({
        cfg: () => ({ ...defaultConfig(), imageRetries: 0, imageModel: DRIVER }),
        bin: () => '/fake/agy',
        imageQuotaModel: () => IMAGE,
        onModelSuccess: hooks.onModelSuccess,
        run: async () => ({
          ok: true,
          text: 'IMAGE_ERROR=some tool failure',
          accountId: a.id,
          toolCalls: [],
          subagents: [],
          durationMs: 5,
        }),
      })

      const res = await service.generate({ prompt: 'a cat' })
      assert.equal(res.ok, false)
      assert.equal(res.code, 'IMAGE_TOOL_ERROR')
      assert.ok(pool.getAccount(a.id)?.modelCooldowns?.[baseModelSlug(IMAGE)], 'failed run must not clear pre-existing modelCooldown')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
