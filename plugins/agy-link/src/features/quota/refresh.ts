// Single-account quota refresh: `agy usage` is the only source.
import { type FamilyQuotaInfo, type ManagedAccount, type ModelFamily } from '../../common/pool-types.ts'
import {
  resolveRefreshIdentity,
  tryRefreshViaCli,
  type QuotaCredentialDeps,
  type QuotaPlanTierProbeDeps,
  type QuotaRefreshDeps,
  type QuotaRefreshPool,
  type QuotaRefreshPoolDeps,
  type QuotaTransportDeps,
} from './refresh-steps.ts'

export type {
  QuotaCredentialDeps,
  QuotaPlanTierProbeDeps,
  QuotaRefreshDeps,
  QuotaRefreshPool,
  QuotaRefreshPoolDeps,
  QuotaTransportDeps,
}

/**
 * Refresh the 5-hour and weekly quota windows for one account. A refresh within
 * 10 seconds of the last snapshot returns the cached rows.
 */
export async function refreshAccountQuotaPipeline(
  deps: QuotaRefreshDeps,
  account: ManagedAccount,
  force = false,
): Promise<Partial<Record<ModelFamily, FamilyQuotaInfo>> | null> {
  const now = Date.now()
  if (!force && account.quotas) {
    const latestUpdate = Math.max(...Object.values(account.quotas).map((q) => q?.updatedAt ?? 0))
    if (latestUpdate > 0 && now - latestUpdate < 10_000) return account.quotas
  }
  const { email } = resolveRefreshIdentity(deps, account)
  return (await tryRefreshViaCli(deps, account, email, force)).quotas
}
