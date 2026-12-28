// QuotaService: quota, credits and plan tier for the signed-in agy account.
//
// Every number comes from the official agy binary (`agy usage`, `agy -p
// /credits`, the `agy acp` tier advertisement). The plugin makes no HTTP call
// to Google and never touches agy's OAuth credential.
import { homedir } from 'node:os'
import { type AccountPlanTier, type FamilyQuotaInfo, type ManagedAccount, type ModelFamily } from '../common/pool-types.ts'
import type { AccountPoolManager } from './pool.ts'
import { type AgyUsageGroup } from './agy-usage.ts'
import { probeCliCreditsWithGate, probeCliUsageWithGate } from './cli-slot-gate.ts'
import { probeCliPlanTierWithGate } from './agy-acp-tier.ts'
import { createPlanTierReverify, type PlanTierReverify } from './plan-tier-reverify.ts'
import { buildAgyEnvWithProxy, pickProxy } from '../runtime/net/account-env.ts'
import { refreshAccountQuotaPipeline, type QuotaRefreshDeps } from '../features/quota/refresh.ts'
import {
  detectEmailFromAgyLogs,
  reverifyFlaggedAccounts,
  sweepPoolQuotas,
  type PoolSweepDeps,
} from '../features/quota/pool-sweep.ts'

export {
  isStale5hBucket,
  mergeFallbackFamilyQuota,
  pickFamilyQuota,
  QUOTA_WINDOW_MATCH_TOLERANCE_MS,
  sameQuotaWindow,
  shouldReleaseOrphanedCooldown,
  summaryHasArgonGroup,
} from '../domain/quota/buckets.ts'
export type { QuotaGroupShape } from '../domain/quota/buckets.ts'
export { staggerJitterMs } from '../domain/quota/identity.ts'
export { detectEmailFromAgyLogs } from '../features/quota/pool-sweep.ts'

export interface QuotaCliDeps {
  bin?: () => string | null
  preemptAutoUpdate?: () => boolean
  log?: (msg: string) => void
}

export class QuotaService {
  private readonly refreshInFlight = new Map<string, { force: boolean; promise: Promise<Partial<Record<ModelFamily, FamilyQuotaInfo>> | null> }>()
  /** accountIds with a refresh in flight (refcounted across single and sweep refreshes). */
  private readonly refreshingCounts = new Map<string, number>()
  private refreshAllDepth = 0
  private readonly cliUsageSkipUntil = new Map<string, number>()
  private readonly cliCreditsSkipUntil = new Map<string, number>()
  private readonly acpTierSkipUntil = new Map<string, number>()
  private readonly planTierReverify: PlanTierReverify = createPlanTierReverify()

  constructor(
    private readonly pool: AccountPoolManager,
    private readonly globalProxy: () => string = () => '',
    private readonly agyVersion: () => string | null = () => null,
    private readonly cliDeps: QuotaCliDeps = {},
  ) {}

  private cliGateBase(account: ManagedAccount) {
    return {
      account,
      bin: this.cliDeps.bin?.(),
      agyVersion: this.agyVersion(),
      env: buildAgyEnvWithProxy({ account, proxy: pickProxy(account.proxyUrl, this.globalProxy()) }),
      preemptAutoUpdate: this.cliDeps.preemptAutoUpdate?.(),
    }
  }

  private readCliUsageDetail(account: ManagedAccount) {
    return probeCliUsageWithGate({ ...this.cliGateBase(account), skipUntil: this.cliUsageSkipUntil })
  }

  /** Refresh the AI Credits balance via `agy -p /credits`. */
  async refreshAccountCredits(account: ManagedAccount): Promise<number | null> {
    const balance = await probeCliCreditsWithGate({ ...this.cliGateBase(account), skipUntil: this.cliCreditsSkipUntil })
    if (balance !== null) this.pool.setAccountAiCredits(account.id, balance)
    return balance
  }

  forgetAccount(accountId: string): void {
    this.refreshingCounts.delete(accountId)
    this.cliUsageSkipUntil.delete(accountId)
    this.cliCreditsSkipUntil.delete(accountId)
    this.acpTierSkipUntil.delete(accountId)
    this.planTierReverify.forget(accountId)
  }

  private readCliPlanTier(account: ManagedAccount, force = false): Promise<AccountPlanTier | null> {
    if (force) this.acpTierSkipUntil.delete(account.id)
    const base = this.cliGateBase(account)
    const capKey = `${base.bin ?? ''}|${base.agyVersion ?? ''}`
    return probeCliPlanTierWithGate({
      ...base, preemptAutoUpdate: base.preemptAutoUpdate !== false, skipUntil: this.acpTierSkipUntil,
      onUnsupported: () => this.planTierReverify.markUnsupported(capKey),
      onProbeFailed: () => this.planTierReverify.markFailed(account.id),
    }).then((tier) => {
      if (tier !== null) this.planTierReverify.markVerified(account.id, capKey)
      return tier
    })
  }

  private addRefreshing(accountId: string): void {
    this.refreshingCounts.set(accountId, (this.refreshingCounts.get(accountId) ?? 0) + 1)
  }

  private removeRefreshing(accountId: string): void {
    const prev = this.refreshingCounts.get(accountId) ?? 0
    if (prev <= 1) this.refreshingCounts.delete(accountId)
    else this.refreshingCounts.set(accountId, prev - 1)
  }

  async refreshAccountQuota(account: ManagedAccount, force = false): Promise<Partial<Record<ModelFamily, FamilyQuotaInfo>> | null> {
    const existing = this.refreshInFlight.get(account.id)
    if (existing) {
      if (!force || existing.force) return existing.promise
      await existing.promise.catch(() => null)
      const afterWait = this.refreshInFlight.get(account.id)
      if (afterWait) return afterWait.promise
    }
    const runPromise = (async () => {
      if (force) this.addRefreshing(account.id)
      try {
        return await this.runQuotaPipeline(account, force)
      } finally {
        if (force) this.removeRefreshing(account.id)
      }
    })()
    const entry = { force, promise: runPromise }
    this.refreshInFlight.set(account.id, entry)
    try {
      return await runPromise
    } finally {
      if (this.refreshInFlight.get(account.id) === entry) this.refreshInFlight.delete(account.id)
    }
  }

  refreshingAccounts(): string[] {
    return [...this.refreshingCounts.keys()]
  }

  isRefreshingAll(): boolean {
    return this.refreshAllDepth > 0
  }

  private async runQuotaPipeline(account: ManagedAccount, force: boolean): Promise<Partial<Record<ModelFamily, FamilyQuotaInfo>> | null> {
    let cliGroups: readonly AgyUsageGroup[] | undefined
    let cliAuthoritative: boolean | undefined
    const deps: QuotaRefreshDeps = {
      pool: this.pool,
      readCliUsageFamilies: async (a) => {
        const detail = await this.readCliUsageDetail(a)
        if (!detail) return null
        cliGroups = detail.groups
        cliAuthoritative = detail.authoritative
        if (detail.bankedResets !== undefined) this.pool.setAccountBankedResets(a.id, detail.bankedResets)
        return detail.families
      },
      detectEmailFromLogs: (home) => detectEmailFromAgyLogs(home),
      lastCliUsageGroups: () => cliGroups,
      lastCliUsageAuthoritative: () => cliAuthoritative,
      readCliPlanTier: (a, isForce) => this.readCliPlanTier(a, isForce),
      planTierReverifyDue: (a) => this.planTierReverify(a.id, a.planTierVerifiedAt),
      planTierProbeSuppressed: (a) => this.planTierReverify.isSuppressed(a.id, `${this.cliDeps.bin?.() ?? ''}|${this.agyVersion() ?? ''}`),
      planTierVerifiedInProcess: (a) => this.planTierReverify.verifiedInProcess(a.id),
      planTierDowngradeHandled: (a) => this.planTierReverify.isDowngradeHandled(a.id),
      setPlanTierDowngradeHandled: (a, handled) => this.planTierReverify.setDowngradeHandled(a.id, handled),
    }
    return refreshAccountQuotaPipeline(deps, account, force)
  }

  async refreshAllQuotas(force = false): Promise<void> {
    if (force) this.refreshAllDepth++
    try {
      await sweepPoolQuotas(this.sweepDeps(force), force)
    } finally {
      if (force) this.refreshAllDepth = Math.max(0, this.refreshAllDepth - 1)
    }
  }

  /** Re-check a "needs sign-in" flag on its back-off schedule. */
  async reverifyFlaggedAccounts(): Promise<void> {
    await reverifyFlaggedAccounts(this.sweepDeps())
  }

  private sweepDeps(trackForceProgress = false): PoolSweepDeps {
    const pendingSweep = new Set<string>()
    return {
      pool: this.pool,
      refreshAccountQuota: (account, force) => this.refreshAccountQuota(account, force),
      detectEmailFromLogs: (home) => detectEmailFromAgyLogs(home),
      systemHome: () => homedir(),
      ...(trackForceProgress ? {
        onSweepStart: (accounts) => {
          for (const acc of accounts) {
            if (!pendingSweep.has(acc.id)) {
              pendingSweep.add(acc.id)
              this.addRefreshing(acc.id)
            }
          }
        },
        onAccountDone: (acc) => {
          if (pendingSweep.delete(acc.id)) this.removeRefreshing(acc.id)
        },
      } : {}),
    }
  }
}
