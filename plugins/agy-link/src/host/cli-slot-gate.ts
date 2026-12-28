// Shared gate for CLI quota, credits and tier probes against agy's own login.
//
// agy owns its credential end to end: the plugin never reads, refreshes or
// installs a token before spawning it. The gate only keeps a timed-out probe
// from being respawned on every poll.
import { type BankedQuotaReset, type ManagedAccount } from '../common/pool-types.ts'
import { CLI_USAGE_TIMEOUT_RETRY_MS } from '../common/timeouts.ts'
import { readAgyCredits, readAgyUsageResult, usageGroupsToFamilies, type AgyUsageGroup } from './agy-usage.ts'

export interface CliSlotGateOptions<T> {
  account: ManagedAccount
  bin: string | null | undefined
  skipUntil: Map<string, number>
  run: () => Promise<T | null>
}

export async function runWithCliSlotGate<T>(opts: CliSlotGateOptions<T>): Promise<T | null> {
  const { account, bin, skipUntil } = opts
  if (!bin) return null
  if (Date.now() < (skipUntil.get(account.id) ?? 0)) return null
  const res = await opts.run()
  if (res === null) skipUntil.set(account.id, Date.now() + CLI_USAGE_TIMEOUT_RETRY_MS)
  else skipUntil.delete(account.id)
  return res
}

/** Probe CLI usage (`agy usage` or `agy -p /usage`). */
export async function probeCliUsageWithGate(opts: {
  account: ManagedAccount
  bin: string | null | undefined
  agyVersion: string | null
  env: NodeJS.ProcessEnv
  preemptAutoUpdate?: boolean
  skipUntil: Map<string, number>
}): Promise<{ families: ReturnType<typeof usageGroupsToFamilies>; groups: readonly AgyUsageGroup[]; bankedResets?: BankedQuotaReset[]; authoritative?: boolean } | null> {
  if (!opts.bin) return null
  const result = await runWithCliSlotGate({
    account: opts.account,
    bin: opts.bin,
    skipUntil: opts.skipUntil,
    run: () => readAgyUsageResult({
      bin: opts.bin!,
      env: opts.env,
      agyVersion: opts.agyVersion,
      timeoutMs: 20_000,
      preemptAutoUpdate: opts.preemptAutoUpdate,
    }),
  })
  if (!result) return null
  return {
    families: usageGroupsToFamilies(result.groups),
    groups: result.groups,
    ...(result.bankedResets !== undefined ? { bankedResets: result.bankedResets } : {}),
    ...(result.authoritative !== undefined ? { authoritative: result.authoritative } : {}),
  }
}

/** Probe the AI Credits balance (`agy -p /credits`). */
export function probeCliCreditsWithGate(opts: {
  account: ManagedAccount
  bin: string | null | undefined
  env: NodeJS.ProcessEnv
  preemptAutoUpdate?: boolean
  skipUntil: Map<string, number>
}): Promise<number | null> {
  if (!opts.bin) return Promise.resolve(null)
  return runWithCliSlotGate({
    account: opts.account,
    bin: opts.bin,
    skipUntil: opts.skipUntil,
    run: () => readAgyCredits({
      bin: opts.bin!,
      env: opts.env,
      timeoutMs: 15_000,
      preemptAutoUpdate: opts.preemptAutoUpdate,
    }),
  })
}
