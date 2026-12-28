// Phase helpers for refreshAccountQuotaPipeline (refresh.ts): identity and
// CLI quota/tier reconciliation for the signed-in agy account.
import { homedir } from 'node:os'
import {
  accountHasArgon,
  isValidationRequiredAuthError,
  type AccountPlanTier,
  type AccountPlanTierSource,
  type BankedQuotaReset,
  type FamilyQuotaInfo,
  type ManagedAccount,
  type ModelFamily,
  type QuotaUnavailableState,
} from '../../common/pool-types.ts'
import { shouldReleaseOrphanedCooldown } from '../../domain/quota/buckets.ts'
import { keepDrainedWindows } from '../../domain/quota/parse.ts'
import { inferAccountPlanTier, type PlanTierGroupLike } from '../../domain/quota/tier.ts'

/** The subset of AccountPoolManager the refresh pipeline mutates. */
export interface QuotaRefreshPool {
  readonly dir: string
  getAccounts(): readonly ManagedAccount[]
  markAuthRequired(id: string, reason?: string): void
  clearAuthRequired(id: string, force?: boolean): void
  noteDedicatedGroup(id: string, family: ModelFamily): void
  forgetDedicatedGroup(id: string, family: ModelFamily): void
  clearQuotaFamily(id: string, family: ModelFamily): void
  clearCooldown(id?: string, family?: ModelFamily, includeQuotaBench?: boolean): void
  hasDedicatedGroup(id: string, family: ModelFamily): boolean
  resetAccountIdentity(id: string, email: string): void
  updateAccountQuotas(id: string, quotas: Partial<Record<ModelFamily, FamilyQuotaInfo>>, email?: string): void
  /** Records why authoritative quota data is missing (drives the console note). */
  noteQuotaUnavailable(id: string, state: QuotaUnavailableState): void
  /** Clears that marker once an authoritative snapshot arrives. */
  clearQuotaUnavailable(id: string): void
  /** Persist banked quota reset passes reported by QuotaSummary / CLI usage. */
  setAccountBankedResets?(id: string, resets: BankedQuotaReset[] | undefined): boolean
  /** Persist inferred or ACP-verified subscription tier (optional for lightweight test doubles). */
  setAccountPlanTier?(id: string, tier: AccountPlanTier | undefined, source?: AccountPlanTierSource, opts?: { allowDowngrade?: boolean }): boolean
}

/** Pool mutation seam used by quota refresh. */
export interface QuotaRefreshPoolDeps {
  pool: QuotaRefreshPool
}

/** CLI `/usage` transport seam used by quota refresh. */
export interface QuotaTransportDeps {
  readCliUsageFamilies(account: ManagedAccount): Promise<Partial<Record<ModelFamily, FamilyQuotaInfo>> | null>
}

/** Log-identity seam used by quota refresh. */
export interface QuotaCredentialDeps {
  detectEmailFromLogs(home: string): string | undefined
}

/** ACP plan-tier probe and negative-cache seams used by quota refresh. */
export interface QuotaPlanTierProbeDeps {
  /** Raw CLI `/usage` groups from the most recent readCliUsageFamilies call. */
  lastCliUsageGroups?(): readonly PlanTierGroupLike[] | undefined
  /** True when the most recent CLI `/usage` result came from structured JSON (not a text-table fallback). */
  lastCliUsageAuthoritative?(): boolean | undefined
  /** Active ACP tier probe for manual sync, first-time verification, and periodic re-verification. */
  readCliPlanTier?(account: ManagedAccount, force?: boolean): Promise<AccountPlanTier | null>
  /**
   * True when an ACP-verified tier should be checked again (its re-verify
   * window has elapsed — issue #250). Absent, a verified tier is final until a
   * manual sync.
   */
  planTierReverifyDue?(account: ManagedAccount): boolean
  /** True when background ACP probing is suppressed by per-account or capability negative cache. */
  planTierProbeSuppressed?(account: ManagedAccount): boolean
  /** True when `account` has already been ACP-verified in this host process. */
  planTierVerifiedInProcess?(account: ManagedAccount): boolean
  /** True when a paid -> weekly-only downgrade probe already settled for `account` since the last paid `/usage`. */
  planTierDowngradeHandled?(account: ManagedAccount): boolean
  /** Update the explicit downgrade-probe handled state for `account`. */
  setPlanTierDowngradeHandled?(account: ManagedAccount, handled: boolean): void
  /** Record that an ACP probe returned `null` so subsequent background polls back off. */
  notePlanTierProbeFailed?(account: ManagedAccount): void
}

/** Every I/O seam the pipeline needs. */
export type QuotaRefreshDeps =
  & QuotaRefreshPoolDeps
  & QuotaTransportDeps
  & QuotaCredentialDeps
  & QuotaPlanTierProbeDeps

/** Shared email-collision & identity-reset guard across CLI and REST quota paths. */
export function reconcileAccountEmail(
  deps: QuotaRefreshDeps,
  account: ManagedAccount,
  email: string | undefined,
): boolean {
  if (!email) return true
  const lower = email.toLowerCase()
  if (lower === (account.email ?? '').toLowerCase()) return true
  const collisionsWithSibling =
    Boolean(account.dir) &&
    !account.systemHome &&
    deps.pool.getAccounts().some(
      (other) =>
        other.id !== account.id &&
        other.email !== undefined &&
        other.email.toLowerCase() === lower &&
        other.dir !== account.dir,
    )
  if (collisionsWithSibling) {
    deps.pool.markAuthRequired(
      account.id,
      `stored credential belongs to ${email} (another account's login) — sign in again`,
    )
    return false
  }
  if (account.email) deps.pool.resetAccountIdentity(account.id, email)
  return true
}

function looksLikeLegacyProTrial(
  account: ManagedAccount,
  cliFamilies: Partial<Record<ModelFamily, FamilyQuotaInfo>>,
  cliGroups?: readonly PlanTierGroupLike[],
): boolean {
  if (account.planTier !== 'pro' || account.planTierSource !== 'acp') return false
  if (cliFamilies.anthropic !== undefined) return false
  const geminiDesc = (
    cliFamilies.google?.description
    ?? cliGroups?.find((g) => `${g.name ?? g.displayName ?? ''} ${g.description ?? ''}`.toLowerCase().includes('gemini'))?.description
    ?? ''
  ).toLowerCase()
  return geminiDesc.includes('hydrogen') && !/\b(?:neon|carbon|argon|orchestrator)\b/.test(geminiDesc)
}

function isCompleteCliUsageSnapshot(
  cliFamilies: Partial<Record<ModelFamily, FamilyQuotaInfo>>,
  cliGroups: readonly PlanTierGroupLike[] | undefined,
  authoritative: boolean | undefined,
): boolean {
  if (authoritative === false) return false
  if (!cliGroups || cliGroups.length === 0) return false
  if (cliFamilies.google === undefined) return false
  if ((cliFamilies.google.description?.trim() ?? '') === '') return false
  return cliGroups.every((g) => Array.isArray(g.buckets) && g.buckets.length > 0)
}

/** Resolve the account email from agy's own logs when it is not known yet. */
export function resolveRefreshIdentity(
  deps: QuotaRefreshDeps,
  account: ManagedAccount,
): { ok: true; email: string | undefined } {
  return { ok: true, email: account.email ?? deps.detectEmailFromLogs(homedir()) }
}

async function reconcileCliPlanTier(
  deps: QuotaRefreshDeps,
  account: ManagedAccount,
  cliFamilies: Partial<Record<ModelFamily, FamilyQuotaInfo>>,
  cliGroups: readonly PlanTierGroupLike[] | undefined,
  cliComplete: boolean,
  force: boolean,
): Promise<void> {
  const cliTier = inferAccountPlanTier({ groups: cliGroups, quotas: cliFamilies })
  const starterLike = account.planTier === 'free' || account.planTier === 'plus'
  const tierUpgradedFromStarter = starterLike && (cliTier === 'pro' || cliTier === 'enterprise')
  if (cliTier === 'pro' || cliTier === 'enterprise') {
    deps.setPlanTierDowngradeHandled?.(account, false)
  }
  const downgradeAlreadyHandled =
    deps.planTierDowngradeHandled !== undefined
      ? deps.planTierDowngradeHandled(account)
      : deps.planTierVerifiedInProcess?.(account) === true
  const tierDowngradedFromPaid =
    cliComplete
    && !starterLike
    && account.planTier !== undefined
    && cliTier === 'free'
    && !downgradeAlreadyHandled
  const legacyProTrialRecheck =
    looksLikeLegacyProTrial(account, cliFamilies, cliGroups)
    && deps.planTierVerifiedInProcess?.(account) !== true
  const probeSuppressed = !force && deps.planTierProbeSuppressed?.(account) === true
  const shouldProbeAcpTier =
    deps.readCliPlanTier !== undefined
    && account.planTierOverride === undefined
    && !probeSuppressed
    && (force
      || tierUpgradedFromStarter
      || tierDowngradedFromPaid
      || legacyProTrialRecheck
      || (account.planTierSource !== 'acp' && cliTier !== undefined)
      || (account.planTierSource === 'acp' && deps.planTierReverifyDue?.(account) === true))
  const acpTier = shouldProbeAcpTier
    ? await deps.readCliPlanTier!(account, force).catch(() => null)
    : null
  if (acpTier !== null && acpTier !== undefined) {
    deps.pool.setAccountPlanTier?.(account.id, acpTier, 'acp')
    if (cliComplete && cliTier === 'free') {
      deps.setPlanTierDowngradeHandled?.(account, acpTier !== 'free' && acpTier !== 'plus')
    }
    return
  }
  if (shouldProbeAcpTier) deps.notePlanTierProbeFailed?.(account)
  if (cliTier !== undefined) {
    deps.pool.setAccountPlanTier?.(account.id, cliTier, 'inferred', {
      allowDowngrade: account.planTierSource !== 'acp' && (cliGroups?.length ?? 0) > 0,
    })
  }
}

/** CLI-first refresh path: reads `agy -p /usage`, clears stale markers, and updates pool quotas. */
export async function tryRefreshViaCli(
  deps: QuotaRefreshDeps,
  account: ManagedAccount,
  email: string | undefined,
  force: boolean,
): Promise<{ handled: boolean; quotas: Partial<Record<ModelFamily, FamilyQuotaInfo>> | null }> {
  const cliFamilies = await deps.readCliUsageFamilies(account)
  if (cliFamilies === null || Object.keys(cliFamilies).length === 0) {
    return { handled: false, quotas: null }
  }
  if (!reconcileAccountEmail(deps, account, email)) return { handled: true, quotas: null }
  const cliAuthOk = deps.lastCliUsageAuthoritative?.() !== false
  if (account.authRequired) {
    deps.pool.clearAuthRequired(account.id, cliAuthOk && isValidationRequiredAuthError(account.authError))
  }
  if (cliFamilies.argon) {
    deps.pool.noteDedicatedGroup(account.id, 'argon')
  } else {
    const groupSeenBefore = typeof deps.pool.hasDedicatedGroup === 'function' && deps.pool.hasDedicatedGroup(account.id, 'argon')
    deps.pool.clearQuotaFamily(account.id, 'argon')
    if (shouldReleaseOrphanedCooldown({
      summaryAuthoritative: true,
      groupPresent: false,
      groupSeenBefore,
      hasCooldown: account.cooldowns?.argon !== undefined,
      familyImpossible: !accountHasArgon(account, deps.pool),
    })) {
      deps.pool.clearCooldown(account.id, 'argon')
    }
    deps.pool.forgetDedicatedGroup(account.id, 'argon')
  }
  const cliGroups = deps.lastCliUsageGroups?.()
  const cliComplete = isCompleteCliUsageSnapshot(cliFamilies, cliGroups, deps.lastCliUsageAuthoritative?.())
  if (cliComplete && !cliFamilies.anthropic && account.quotas?.anthropic !== undefined) {
    deps.pool.clearQuotaFamily(account.id, 'anthropic')
  }
  if (!cliFamilies.openai && account.quotas?.openai !== undefined) {
    deps.pool.clearQuotaFamily(account.id, 'openai')
  }
  deps.pool.clearQuotaUnavailable(account.id)
  await reconcileCliPlanTier(deps, account, cliFamilies, cliGroups, cliComplete, force)
  deps.pool.updateAccountQuotas(account.id, keepDrainedWindows(account.quotas, cliFamilies), email)
  return { handled: true, quotas: cliFamilies }
}
