/**
 * On-disk OAuth session store at `~/.dsh/plugins/subscriptions/auth.json`.
 *
 * The file is a JSON object keyed by provider id, each entry holding that
 * provider's ACCOUNTS: a map of account key → session plus the default
 * account's key. Writes are atomic (tmp file + rename) with mode 0600
 * because they carry bearer tokens. Session shapes live here (not in the
 * provider modules) because this file owns the durable format.
 *
 * Backward compatibility: entries written by single-account versions hold
 * the session fields directly (no `accounts` wrapper); reads migrate them
 * in memory, and the next write persists the new shape — existing logins
 * survive the upgrade untouched.
 */

import { createHash } from 'node:crypto'
import { decodeJwtPayload } from './jwt.js'
import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { withFileLock } from '@deepseek-ai/dsh-atomic-write'
import { dshHomePath } from '@deepseek-ai/dsh-home-paths'
import { parseJsonText } from '../json-text.js'

/** Provider routes this plugin can serve. */
export type ProviderId = 'codex' | 'claude' | 'grok' | 'copilot' | 'antigravity'

/** Every provider route, in display order. */
export const PROVIDER_IDS: readonly ProviderId[] = ['codex', 'claude', 'grok', 'copilot', 'antigravity']

/** State every stored session can carry, independent of the provider. */
export interface SessionFlags {
  /**
   * The provider permanently rejected this login's refresh token. The entry
   * stays listed so the user sees it and logs in again; nothing routes
   * through it or retries the dead token meanwhile.
   */
  needsLogin?: boolean
}

/** Stored ChatGPT/Codex subscription session. */
export interface CodexSession extends SessionFlags {
  accessToken: string
  refreshToken: string
  /** Epoch milliseconds at which the access token expires. */
  expiresAt: number
  /** `chatgpt_account_id` claim from the id token; sent as the `chatgpt-account-id` header. */
  accountId: string
  idToken?: string
  /** User email from the id token, when the token carried it. */
  emailAddress?: string
  /** `chatgpt_plan_type` claim from the id token (e.g. `plus`, `pro`), when present. */
  planType?: string
}

/** Stored Claude Pro/Max subscription session. */
export interface ClaudeSession extends SessionFlags {
  accessToken: string
  refreshToken: string
  /** Epoch milliseconds at which the access token expires. */
  expiresAt: number
  /** Scope string the tokens were issued with; echoed on refresh. */
  scopes: string
  emailAddress?: string
  subscriptionType?: string
  /** Epoch ms after which the refresh token stops working however often it rotates (Claude's login time limit). */
  refreshTokenExpiresAt?: number
  /**
   * True when this account was imported from Claude Code's own credential
   * store (Keychain/file): only bound accounts sync refreshes back to it.
   */
  keychainBound?: boolean
  /**
   * The exact Claude Code store this account was imported from. Absent on
   * imports that predate it, which came from the default store.
   */
  claudeCodeSource?: ClaudeCodeSource
}

/** One Claude Code credential store: a Keychain item or a credentials file. */
export type ClaudeCodeSource =
  | { kind: 'keychain', service: string, account: string }
  | { kind: 'file', path: string }

/** Stored Grok (X Premium / xAI) subscription session. */
export interface GrokSession extends SessionFlags {
  accessToken: string
  refreshToken: string
  /** Epoch milliseconds at which the access token expires. */
  expiresAt: number
  /** Token endpoint from OIDC discovery; retained for refreshes. */
  tokenEndpoint: string
  scopes?: string
  /** Display account: email, username, or subject claim from the id token. */
  account?: string
}

/**
 * Stored GitHub Copilot subscription session. Two token generations are at
 * play: the long-lived GitHub OAuth token from the device flow is kept in
 * `refreshToken`, and `accessToken` carries the short-lived (~30 minutes)
 * Copilot API token exchanged from it. A "refresh" is therefore a fresh
 * exchange against `copilot_internal/v2/token`, not an OAuth grant.
 */
export interface CopilotSession extends SessionFlags {
  /** Copilot API token; sent as the bearer on api.githubcopilot.com. */
  accessToken: string
  /** Long-lived GitHub OAuth token from the device flow. */
  refreshToken: string
  /** Epoch milliseconds at which the Copilot API token expires. */
  expiresAt: number
  /** GitHub login name, for the status display. */
  account?: string
}

/** Stored Google OAuth session for the Antigravity v1internal API. */
export interface AntigravitySession extends SessionFlags {
  accessToken: string
  refreshToken: string
  /** Epoch milliseconds at which the Google access token expires. */
  expiresAt: number
  /** Cloud AI Companion project required by Antigravity request envelopes. */
  projectId: string
  /** Google account email, for the status display. */
  account?: string
  /** Subscription tier observed during project discovery. */
  plan?: string
  /** Granted Google OAuth scopes, when the token endpoint returned them. */
  scopes?: string
}

/** One provider's accounts: account key → session, plus the default account. */
export interface ProviderAccounts<S> {
  /** Key of the account direct (non-pool) routes serve: always the first in {@link order}. */
  default?: string
  /** User-chosen priority order; keys missing from it follow in login order. */
  order?: string[]
  accounts: Record<string, S>
  /** Old keys remain bound to their migrated account, never a workspace sibling. */
  aliases?: Record<string, string>
}

/** The durable store shape: per provider, its accounts. */
export interface SessionMap {
  codex?: ProviderAccounts<CodexSession>
  claude?: ProviderAccounts<ClaudeSession>
  grok?: ProviderAccounts<GrokSession>
  copilot?: ProviderAccounts<CopilotSession>
  antigravity?: ProviderAccounts<AntigravitySession>
}

/** Any stored session, for provider-agnostic plumbing. */
export type StoredSession = CodexSession | ClaudeSession | GrokSession | CopilotSession | AntigravitySession

/** The session type one provider stores. */
export type SessionOf<K extends ProviderId> = NonNullable<SessionMap[K]>['accounts'][string]

/** One account entry as returned by {@link listAccounts} (default first). */
export interface AccountEntry<S> {
  key: string
  session: S
}

/**
 * The stable identity of one session's account: Codex keys on workspace AND
 * user (email fallback, workspace-only for unidentified legacy sessions),
 * the others on their display identity, falling
 * back to a refresh-token hash for sessions stored before identity fields
 * existed. Logging the same account in again lands on the same key, so a
 * re-login updates in place instead of duplicating. (The hash fallback can
 * miss that dedup once for a legacy session re-logged with a now-known
 * identity — the duplicate is visible on the Settings page and can simply
 * be logged out.)
 * @param provider - the provider route.
 * @param session - the session to key.
 * @returns the account map key.
 */
export function accountKeyOf(provider: ProviderId, session: StoredSession): string {
  switch (provider) {
    case 'codex': {
      const codex = session as CodexSession
      const payload = typeof codex.idToken === 'string' ? decodeJwtPayload(codex.idToken) : undefined
      const auth = claimObject(payload?.['https://api.openai.com/auth'])
      const user = nonEmpty(auth?.chatgpt_user_id) ?? nonEmpty(auth?.user_id)
      const profile = claimObject(payload?.['https://api.openai.com/profile'])
      const email = nonEmpty(codex.emailAddress) ?? nonEmpty(payload?.email) ?? nonEmpty(profile?.email)
      if (user === undefined && email === undefined) return codex.accountId
      // JSON tuple encoding avoids separator collisions and distinguishes IDs from emails.
      return JSON.stringify([codex.accountId, user === undefined ? 'email' : 'user', user ?? email!.toLowerCase()])
    }
    case 'claude':
      return (session as ClaudeSession).emailAddress ?? tokenHash(session.refreshToken)
    case 'grok':
      return (session as GrokSession).account ?? tokenHash(session.refreshToken)
    case 'antigravity':
      return (session as AntigravitySession).account ?? tokenHash(session.refreshToken)
    case 'copilot':
      return (session as CopilotSession).account ?? tokenHash(session.refreshToken)
  }
}

function nonEmpty(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined
}

function claimObject(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown> : undefined
}

/** Resolve only recorded aliases, not an ambiguous workspace-wide match. */
function resolveAccount(entry: ProviderAccounts<StoredSession>, key: string): string {
  const seen = new Set<string>()
  while (!Object.hasOwn(entry.accounts, key)
    && entry.aliases !== undefined
    && Object.hasOwn(entry.aliases, key)
    && !seen.has(key)) {
    seen.add(key)
    key = entry.aliases[key]
  }
  return key
}

/**
 * Resolve a Codex reference that is neither a stored key nor a recorded alias:
 * a config `account` may name the login email (as the other providers' keys
 * do) or the bare workspace ID that keys stored before per-user keys. Only an
 * unambiguous match resolves; two users sharing the workspace stay apart, and
 * the reference is returned unchanged so the caller reports it as missing.
 */
function resolveCodexReference(entry: ProviderAccounts<CodexSession>, reference: string): string {
  const wanted = reference.trim().toLowerCase()
  if (wanted.length === 0) return reference
  const matches = Object.entries(entry.accounts).filter(([, session]) =>
    session.accountId === reference.trim() || codexEmail(session) === wanted)
  return matches.length === 1 ? matches[0][0] : reference
}

/**
 * Resolve a persisted legacy account key to its canonical account identity.
 * For Codex, a reference that matches no key or alias also resolves through
 * a unique login email or workspace ID (see {@link resolveCodexReference}).
 */
export async function resolveAccountKey(
  provider: ProviderId,
  account: string,
  path = authFilePath(),
): Promise<string> {
  const entry = (await loadStore(path))[provider]
  if (entry === undefined) return account
  const key = resolveAccount(entry, account)
  if (provider === 'codex' && !Object.hasOwn(entry.accounts, key)) {
    return resolveCodexReference(entry as ProviderAccounts<CodexSession>, key)
  }
  return key
}

/** Migrate workspace-only keys once; retain collisions rather than discard credentials. */
function codexEmail(session: CodexSession): string | undefined {
  const payload = typeof session.idToken === 'string' ? decodeJwtPayload(session.idToken) : undefined
  const profile = claimObject(payload?.['https://api.openai.com/profile'])
  return (nonEmpty(session.emailAddress) ?? nonEmpty(payload?.email) ?? nonEmpty(profile?.email))?.toLowerCase()
}

function codexUserKey(session: CodexSession): string | undefined {
  const key = accountKeyOf('codex', session)
  try {
    const tuple = JSON.parse(key) as unknown
    return Array.isArray(tuple) && tuple[1] === 'user' ? key : undefined
  } catch {
    return undefined
  }
}

/** Upgrade one unambiguous email fallback to the stable user key. */
function reconcileCodexIdentity(entry: ProviderAccounts<CodexSession>, session: CodexSession): string | undefined {
  const userKey = codexUserKey(session)
  const email = codexEmail(session)
  if (userKey === undefined || email === undefined) return undefined
  const emailKey = JSON.stringify([session.accountId, 'email', email])
  const previous = entry.accounts[emailKey]
  if (previous === undefined || codexEmail(previous) !== email) return undefined
  // Never merge workspace-wide: the exact normalized workspace/email pair must match.
  if (!Object.hasOwn(entry.accounts, userKey)) entry.accounts[userKey] = previous
  delete entry.accounts[emailKey]
  entry.aliases = { ...entry.aliases, [emailKey]: userKey }
  for (const [alias, target] of Object.entries(entry.aliases)) {
    if (target === emailKey) entry.aliases[alias] = userKey
  }
  renameInOrder(entry, emailKey, userKey)
  if (entry.default === emailKey) entry.default = userKey
  return userKey
}

/** Carry a renamed key's position in the saved order. */
function renameInOrder(entry: ProviderAccounts<StoredSession>, from: string, to: string): void {
  if (entry.order === undefined) return
  entry.order = [...new Set(entry.order.map(key => key === from ? to : key))]
}

function migrateCodex(entry: ProviderAccounts<CodexSession>): void {
  for (const [oldKey, session] of Object.entries(entry.accounts)) {
    if (oldKey !== session.accountId) continue
    const key = accountKeyOf('codex', session)
    if (key === oldKey || Object.hasOwn(entry.accounts, key)) continue
    entry.accounts[key] = session
    delete entry.accounts[oldKey]
    entry.aliases = { ...entry.aliases, [oldKey]: key }
    renameInOrder(entry, oldKey, key)
    if (entry.default === oldKey) entry.default = key
  }
}

/** Short stable hash for sessions without an identity field. */
function tokenHash(refreshToken: string): string {
  return `token-${createHash('sha256').update(refreshToken).digest('hex').slice(0, 16)}`
}

/**
 * Absolute path of the auth store file.
 * @returns `dshHomePath('plugins', 'subscriptions', 'auth.json')`.
 */
export function authFilePath(): string {
  return dshHomePath('plugins', 'subscriptions', 'auth.json')
}

/** Store location used before the plugin was renamed; migrated on first read. */
function legacyAuthFilePath(): string {
  return dshHomePath('plugins', 'router', 'auth.json')
}

/** Check that one durable session carries the fields every session needs. */
function assertSessionShape(provider: ProviderId, account: string, value: unknown): asserts value is StoredSession {
  if (typeof value !== 'object' || value === null) {
    throw new Error(`subscriptions auth store: entry "${provider}/${account}" is not an object; fix or delete the store file`)
  }
  const entry = value as Record<string, unknown>
  if (typeof entry.accessToken !== 'string' || entry.accessToken.length === 0
    || typeof entry.refreshToken !== 'string' || entry.refreshToken.length === 0
    || typeof entry.expiresAt !== 'number' || !Number.isFinite(entry.expiresAt)) {
    throw new Error(
      `subscriptions auth store: entry "${provider}/${account}" is missing accessToken/refreshToken/expiresAt; fix or delete the store file`,
    )
  }
  if (provider === 'antigravity'
    && (typeof entry.projectId !== 'string' || entry.projectId.length === 0)) {
    throw new Error(
      'subscriptions auth store: entry "antigravity" is missing projectId; log out and complete Antigravity login again',
    )
  }
}

/**
 * Read the whole store. A missing file is an empty store; malformed JSON or a
 * malformed entry throws, because silently discarding tokens would strand the
 * user without a diagnosis. Single-account entries are migrated in memory;
 * the next write persists the new shape.
 * @param path - store file path; defaults to {@link authFilePath}.
 * @returns the parsed session map.
 */
export async function loadStore(path = authFilePath()): Promise<SessionMap> {
  let text: string
  try {
    text = await readFile(path, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    // Migrate the pre-rename store once, preserving existing logins.
    if (path !== authFilePath()) return {}
    try {
      text = await readFile(legacyAuthFilePath(), 'utf8')
    } catch (legacyError) {
      if ((legacyError as NodeJS.ErrnoException).code === 'ENOENT') return {}
      throw legacyError
    }
    const migrated = parseStore(text, legacyAuthFilePath())
    await writeStore(migrated, path)
    await rm(legacyAuthFilePath(), { force: true })
    return migrated
  }
  return parseStore(text, path)
}

/**
 * Parse and migrate store JSON read from `path`. An ACCOUNT entry whose shape
 * is invalid (empty or missing tokens — corruption seen in the wild from a
 * broken keychain import) is SKIPPED instead of rejected: one bad entry must
 * not blind every provider's status read, and a session without tokens is
 * unusable by definition, so nothing of value is discarded. The next write
 * persists the store without the skipped entry. Structural failures (invalid
 * JSON, a non-object file) still throw — those say the file itself is broken.
 */
function parseStore(text: string, path: string): SessionMap {
  let parsed: unknown
  try {
    parsed = parseJsonText(text)
  } catch {
    throw new Error(`subscriptions auth store at ${path} is not valid JSON; fix or delete the file`)
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error(`subscriptions auth store at ${path} must be a JSON object keyed by provider; fix or delete the file`)
  }
  const raw = parsed as Record<string, unknown>
  const store: SessionMap = {}
  for (const provider of PROVIDER_IDS) {
    const entry = raw[provider]
    if (entry === undefined) continue
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      console.warn(`subscriptions auth store: entry "${provider}" is not an object; skipped`)
      continue
    }
    const record = entry as Record<string, unknown>
    if (typeof record.accessToken === 'string') {
      // Single-account format: wrap the bare session, preserving every field.
      if (!isValidSessionShape(record)) {
        console.warn(`subscriptions auth store: legacy entry "${provider}" has no usable tokens; skipped`)
        continue
      }
      const session = record as unknown as StoredSession
      const key = provider === 'codex' ? (session as CodexSession).accountId : accountKeyOf(provider, session)
      ;(store as Record<string, unknown>)[provider] = { default: key, accounts: { [key]: session } }
      continue
    }
    const accounts = record.accounts
    if (typeof accounts !== 'object' || accounts === null || Array.isArray(accounts)) {
      console.warn(`subscriptions auth store: entry "${provider}" has no accounts map; skipped`)
      continue
    }
    if (record.default !== undefined && typeof record.default !== 'string') {
      console.warn(`subscriptions auth store: entry "${provider}" default is not a string; skipped`)
      continue
    }
    const kept: Record<string, StoredSession> = {}
    for (const [account, session] of Object.entries(accounts)) {
      if (isValidSessionShape(session)) {
        kept[account] = session as StoredSession
      } else {
        console.warn(
          `subscriptions auth store: entry "${provider}/${account}" has no usable accessToken/refreshToken/expiresAt; skipped`,
        )
      }
    }
    if (Object.keys(kept).length === 0) continue
    const validDefault = record.default === undefined || record.default in kept
      ? record.default as string | undefined
      : Object.keys(kept)[0]
    const order = Array.isArray(record.order) ? record.order.filter((key): key is string => typeof key === 'string') : undefined
    ;(store as Record<string, unknown>)[provider] = { ...record, default: validDefault, accounts: kept, order }
  }
  if (store.codex !== undefined) migrateCodex(store.codex)
  return store
}

/** Whether a value carries the fields every stored session needs (non-empty tokens). */
function isValidSessionShape(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return false
  const entry = value as Record<string, unknown>
  return typeof entry.accessToken === 'string' && entry.accessToken.length > 0
    && typeof entry.refreshToken === 'string' && entry.refreshToken.length > 0
    && typeof entry.expiresAt === 'number' && Number.isFinite(entry.expiresAt)
}

/** Persist the whole store atomically with owner-only permissions. */
async function writeStore(store: SessionMap, path: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  const tmp = `${path}.tmp-${process.pid}-${Math.random().toString(36).slice(2)}`
  try {
    await writeFile(tmp, JSON.stringify(store, null, 2), { mode: 0o600 })
    // An existing destination keeps its old mode through rename on some
    // filesystems; enforce 0600 on the source before the swap.
    await chmod(tmp, 0o600)
    await rename(tmp, path)
  } catch (error) {
    await rm(tmp, { force: true })
    throw error
  }
}

/**
 * One write chain per store path. Every mutation is a read-modify-write of a
 * single JSON file, and the plugin has several independent writers — a login,
 * a logout, and one token refresh per provider account, each on its own
 * schedule. Overlapping them unserialized costs whichever account read the
 * store first its entry.
 *
 * A chain is dropped once nothing is queued behind it, so the map holds an
 * entry only while writes are in flight.
 */
const writeChains = new Map<string, Promise<unknown>>()

/** Longest wait for another DSH process to finish writing the store. */
const STORE_LOCK_WAIT_MS = 10_000
/** Longest wait for another DSH process to finish refreshing the same account. */
const REFRESH_LOCK_WAIT_MS = 60_000

/**
 * Hold one account's refresh across every DSH process sharing the store.
 * Refresh tokens are single use, so two hosts must never spend the same one.
 * @param provider - the provider route.
 * @param account - the account key.
 * @param work - the refresh, which must re-read the store first.
 * @param path - store file path; defaults to {@link authFilePath}.
 * @returns whatever `work` returns.
 */
export async function withAccountRefreshLock<T>(
  provider: ProviderId,
  account: string,
  work: () => Promise<T>,
  path = authFilePath(),
): Promise<T> {
  await mkdir(dirname(path), { recursive: true })
  const id = createHash('sha256').update(`${provider}/${account}`).digest('hex').slice(0, 16)
  return withFileLock(`${path}.refresh-${id}`, work, { waitMs: REFRESH_LOCK_WAIT_MS })
}

/**
 * Run one read-modify-write of a store path after every write already queued
 * for it, excluding other DSH processes. Callers join the chain synchronously,
 * so call order is write order.
 * @param path - the store file being mutated.
 * @param action - the read-modify-write to run.
 * @returns whatever `action` returns.
 */
async function serialize<T>(path: string, action: () => Promise<T>): Promise<T> {
  const previous = writeChains.get(path) ?? Promise.resolve()
  // Both handlers: a failed write must not strand everything queued behind it.
  const locked = async () => {
    await mkdir(dirname(path), { recursive: true })
    return withFileLock(path, action, { waitMs: STORE_LOCK_WAIT_MS })
  }
  const next = previous.then(locked, locked)
  const tail = next.then(() => undefined, () => undefined)
  writeChains.set(path, tail)
  try {
    return await next
  } finally {
    if (writeChains.get(path) === tail) writeChains.delete(path)
  }
}

/** Account keys in priority order: the saved order, then unlisted keys, with the default first. */
function orderedKeys(entry: ProviderAccounts<StoredSession>): string[] {
  const keys = Object.keys(entry.accounts)
  const listed = (entry.order ?? []).filter(key => Object.hasOwn(entry.accounts, key))
  const ordered = [...new Set([...listed, ...keys])]
  const first = entry.default !== undefined && Object.hasOwn(entry.accounts, entry.default) ? entry.default : undefined
  return first === undefined ? ordered : [first, ...ordered.filter(key => key !== first)]
}

/** The entry with `order` and `default` set from one key list, the default being its head. */
function withOrder<E extends ProviderAccounts<StoredSession>>(entry: E, keys: string[]): E {
  return { ...entry, order: keys, default: keys[0] }
}

/**
 * List one provider's accounts, default first.
 * @param provider - the provider route.
 * @param path - store file path; defaults to {@link authFilePath}.
 * @returns the account entries in stable order (empty when logged out).
 */
export async function listAccounts<K extends ProviderId>(
  provider: K,
  path = authFilePath(),
): Promise<AccountEntry<SessionOf<K>>[]> {
  const entry = (await loadStore(path))[provider]
  if (entry === undefined) return []
  return orderedKeys(entry).map(key => ({ key, session: entry.accounts[key] as SessionOf<K> }))
}

/**
 * Read one account's session.
 * @param provider - the provider route.
 * @param account - the account key; defaults to the provider's default account.
 * @param path - store file path; defaults to {@link authFilePath}.
 * @returns the stored session, or `undefined` when absent.
 */
export async function getAccountSession<K extends ProviderId>(
  provider: K,
  account?: string,
  path = authFilePath(),
): Promise<SessionOf<K> | undefined> {
  const entry = (await loadStore(path))[provider]
  if (entry === undefined) return undefined
  const key = account ?? entry.default
  if (key === undefined) return undefined
  return entry.accounts[resolveAccount(entry, key)] as SessionOf<K> | undefined
}

/**
 * Write one account's session, preserving the others. The first account of a
 * provider becomes its default.
 *
 * The session is validated before it lands: a corrupt entry written here
 * would fail every later read of the whole store (one bad entry breaks all
 * providers' status), so the write path must be as strict as the read path.
 * @param provider - the provider route.
 * @param account - the account key (see {@link accountKeyOf}).
 * @param session - the fresh session from a login or refresh.
 * @param path - store file path; defaults to {@link authFilePath}.
 * @throws when the session is missing accessToken/refreshToken/expiresAt.
 */
export async function saveAccountSession<K extends ProviderId>(
  provider: K,
  account: string,
  session: SessionOf<K>,
  path = authFilePath(),
): Promise<void> {
  assertSessionShape(provider, account, session)
  return serialize(path, async () => {
    const store = await loadStore(path)
    const entry = store[provider] as ProviderAccounts<SessionOf<K>> | undefined
    if (entry !== undefined) {
      account = resolveAccount(entry, account)
      if (provider === 'codex') {
        account = reconcileCodexIdentity(
          entry as unknown as ProviderAccounts<CodexSession>,
          session as unknown as CodexSession,
        ) ?? accountKeyOf('codex', session as unknown as CodexSession)
      }
    }
    ;(store as Record<string, unknown>)[provider] = {
      ...entry,
      default: entry?.default ?? account,
      accounts: { ...entry?.accounts, [account]: session },
    } satisfies ProviderAccounts<SessionOf<K>>
    await writeStore(store, path)
  })
}

/**
 * Delete one account's session (logout). Deleting the default moves the badge
 * to the next remaining account.
 * @param provider - the provider route.
 * @param account - the account key.
 * @param path - store file path; defaults to {@link authFilePath}.
 */
export async function deleteAccountSession(
  provider: ProviderId,
  account: string,
  path = authFilePath(),
): Promise<void> {
  return serialize(path, async () => {
    const store = await loadStore(path)
    const entry = store[provider]
    if (entry === undefined) return
    account = resolveAccount(entry, account)
    if (!Object.hasOwn(entry.accounts, account)) return
    const remaining = orderedKeys(entry).filter(key => key !== account)
    const accounts = { ...entry.accounts }
    delete accounts[account]
    if (remaining.length === 0) {
      delete store[provider]
    } else {
      ;(store as Record<string, unknown>)[provider] = withOrder({ ...entry, accounts }, remaining)
    }
    await writeStore(store, path)
  })
}

/**
 * Flag one account as needing a fresh login, keeping its entry and settings.
 * @returns whether the account existed and was flagged.
 */
export function markAccountNeedsLogin(provider: ProviderId, account: string, path = authFilePath()): Promise<boolean> {
  return updateAccountSession(provider, account, current =>
    current === undefined || current.needsLogin === true ? undefined : { ...current, needsLogin: true }, path)
}

/**
 * Read-modify-write one account inside the store's write chain, so a token
 * refresh landing meanwhile is seen rather than overwritten.
 * @param provider - the provider route.
 * @param account - the account key (or an alias of it).
 * @param update - maps the current session (undefined when absent) to the
 *   one to store, or undefined to leave the store untouched.
 * @param path - store file path; defaults to {@link authFilePath}.
 * @returns whether a session was written.
 */
export async function updateAccountSession<K extends ProviderId>(
  provider: K,
  account: string,
  update: (current: SessionOf<K> | undefined) => SessionOf<K> | undefined,
  path = authFilePath(),
): Promise<boolean> {
  return serialize(path, async () => {
    const store = await loadStore(path)
    const entry = store[provider] as ProviderAccounts<SessionOf<K>> | undefined
    const key = entry === undefined ? account : resolveAccount(entry as ProviderAccounts<StoredSession>, account)
    const next = update(entry?.accounts[key])
    if (next === undefined) return false
    assertSessionShape(provider, key, next)
    ;(store as Record<string, unknown>)[provider] = {
      ...entry,
      default: entry?.default ?? key,
      accounts: { ...entry?.accounts, [key]: next },
    } satisfies ProviderAccounts<SessionOf<K>>
    await writeStore(store, path)
    return true
  })
}

/**
 * Move one account to a new key, leaving the old key as an alias so pool
 * pins and preferences that name it keep resolving. When the new key already
 * holds an account, that session wins and the old entry is dropped.
 * @param provider - the provider route.
 * @param from - the current key (or an alias of it).
 * @param to - the new key.
 * @param path - store file path; defaults to {@link authFilePath}.
 * @returns whether anything moved.
 */
export async function renameAccount(
  provider: ProviderId,
  from: string,
  to: string,
  path = authFilePath(),
): Promise<boolean> {
  return serialize(path, async () => {
    const store = await loadStore(path)
    const entry = store[provider]
    if (entry === undefined) return false
    const key = resolveAccount(entry, from)
    if (key === to || !Object.hasOwn(entry.accounts, key)) return false
    const keys = [...new Set(orderedKeys(entry).map(entryKey => entryKey === key ? to : entryKey))]
    const accounts: Record<string, StoredSession> = { ...entry.accounts }
    if (!Object.hasOwn(accounts, to)) accounts[to] = accounts[key]
    delete accounts[key]
    const aliases = { ...entry.aliases, [key]: to }
    for (const [alias, target] of Object.entries(aliases)) {
      if (target === key) aliases[alias] = to
    }
    ;(store as Record<string, unknown>)[provider] = withOrder({ ...entry, accounts, aliases }, keys)
    await writeStore(store, path)
    return true
  })
}

/**
 * Pin the account direct (non-pool) routes serve.
 * @param provider - the provider route.
 * @param account - the account key; must exist.
 * @param path - store file path; defaults to {@link authFilePath}.
 */
export async function setDefaultAccount(
  provider: ProviderId,
  account: string,
  path = authFilePath(),
): Promise<void> {
  return serialize(path, async () => {
    const store = await loadStore(path)
    const entry = store[provider]
    if (entry !== undefined) account = resolveAccount(entry, account)
    if (entry === undefined || !Object.hasOwn(entry.accounts, account)) {
      throw new Error(`no ${provider} account "${account}" is logged in`)
    }
    ;(store as Record<string, unknown>)[provider] = withOrder(entry, [account, ...orderedKeys(entry).filter(key => key !== account)])
    await writeStore(store, path)
  })
}

/**
 * Set one provider's account priority order; the first becomes the default.
 * @param provider - the provider route.
 * @param keys - every logged-in account key (or an alias of one), each once, highest priority first.
 * @param path - store file path; defaults to {@link authFilePath}.
 * @throws when the keys are not exactly the logged-in accounts.
 */
export async function reorderAccounts(
  provider: ProviderId,
  keys: readonly string[],
  path = authFilePath(),
): Promise<void> {
  return serialize(path, async () => {
    const store = await loadStore(path)
    const entry = store[provider]
    if (entry === undefined) throw new Error(`no ${provider} account is logged in`)
    const resolved = keys.map(key => resolveAccount(entry, key))
    const current = Object.keys(entry.accounts)
    if (new Set(resolved).size !== resolved.length || resolved.length !== current.length
      || !resolved.every(key => Object.hasOwn(entry.accounts, key))) {
      throw new Error(`the new ${provider} order must list every logged-in account exactly once`)
    }
    ;(store as Record<string, unknown>)[provider] = withOrder(entry, resolved)
    await writeStore(store, path)
  })
}
