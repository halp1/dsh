import type { AccountPreferences, ProviderPreferences } from '../provider-settings.js'

export interface AccountCatalogRow {
  key: string
  label: string
  models: { id: string; name: string }[]
  unavailable?: boolean
}

/** Missing allowlist follows discovery; explicit [] must remain empty. */
export function accountPoolSelection(account: AccountPreferences, models: readonly { id: string }[]): Set<string> {
  return new Set(account.poolModels ?? models.map(model => model.id))
}

/** Retain unavailable saved IDs so a temporary catalog failure cannot erase them. */
export function accountModelRows(account: AccountCatalogRow, preferences: AccountPreferences) {
  const known = new Set(account.models.map(model => model.id))
  return [
    ...account.models.map(model => ({ ...model, unavailable: false })),
    ...(preferences.poolModels ?? []).filter(id => !known.has(id)).map(id => ({ id, name: id, unavailable: true })),
  ]
}

/** The model editor owns everything except the separately managed accounts. */
export function mergeLatestAccounts(draft: ProviderPreferences, latest: ProviderPreferences): ProviderPreferences {
  const { accounts: _stale, ...settings } = draft
  return { ...settings, ...(latest.accounts === undefined ? {} : { accounts: latest.accounts }) }
}

/**
 * Only touched accounts replace their latest preferences; other settings
 * survive. The on/off switch lives on the provider card, so its latest value
 * always wins over the dialog's snapshot.
 */
export function mergeAccountChanges(
  latest: ProviderPreferences,
  changes: Record<string, AccountPreferences>,
): ProviderPreferences {
  const accounts = { ...latest.accounts }
  for (const [key, change] of Object.entries(changes)) {
    const { enabled: _stale, ...rest } = change
    const enabled = latest.accounts?.[key]?.enabled
    accounts[key] = enabled === undefined ? rest : { ...rest, enabled }
  }
  return { ...latest, accounts }
}
