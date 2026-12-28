import type { HostServices } from '../../../host/services.ts'
import type { ManagedAccount } from '../../../common/pool-types.ts'
import { isTerminalAuthError } from '../../../common/pool-types.ts'
import { syncUnifiedOrderForSubset } from '../../../common/credential-order.ts'
import { maskPoolProxyCredentials, maskProxyUrl, validateProxyUrl } from '../../../common/proxy-validate.ts'
import { normalizeModelFamily } from '../../../common/quota-bench.ts'
import { runRoute, sendJson, readBody, methodOf, type RawRes, type RouteRegistrar } from '../respond.ts'
import { QUOTA_REFRESH_DEDUP_MS } from '../../../common/timeouts.ts'
import { IN_FLIGHT_ALL, InFlightRegistry, SingleFlight } from '../../../common/in-flight.ts'
import { detectSystemProxy } from '../../../runtime/net/system-proxy.ts'
import { agyMcpConfigPath, registerBridgeMcpConfig } from '../../../host/mcp-bridge.ts'
import { agyHooksConfigPath, registerAskHooksConfig } from '../../../host/user-questions-bridge.ts'

function safePoolSnapshot(pool: HostServices['pool'], fallbackProxy?: string) {
  return maskPoolProxyCredentials(fallbackProxy === undefined ? pool.getPoolData() : pool.getPoolData(fallbackProxy))
}

function safeAccountSnapshot(acc: ManagedAccount): ManagedAccount {
  return acc.proxyUrl ? { ...acc, proxyUrl: maskProxyUrl(acc.proxyUrl) } : acc
}

function handlePoolList(services: HostServices, req: unknown, res: unknown): void {
  const { getConfig, pool } = services
      sendJson(res as RawRes, 200, safePoolSnapshot(pool, getConfig().proxyUrl.trim() || undefined))
}

function handlePoolEnable(services: HostServices, req: unknown, res: unknown): void {
  const { pool, notifyPicker } = services
      runRoute(res, async () => {
        if (methodOf(req) !== 'POST') {
          sendJson(res as RawRes, 405, { error: 'POST only' })
          return
        }
        const body = await readBody(req)
        const id = typeof body.id === 'string' ? body.id : ''
        const enabled = typeof body.enabled === 'boolean' ? body.enabled : true
        const ok = pool.setAccountEnabled(id, enabled)
        // Enabling/disabling the active account changes which models are live.
        if (ok) notifyPicker()
        sendJson(res as RawRes, ok ? 200 : 400, { ok, pool: safePoolSnapshot(pool) })
      })
}

function handlePoolProxy(services: HostServices, req: unknown, res: unknown): void {
  const { pool } = services
      runRoute(res, async () => {
        if (methodOf(req) !== 'POST') {
          sendJson(res as RawRes, 405, { error: 'POST only' })
          return
        }
        const body = await readBody(req)
        const id = typeof body.id === 'string' ? body.id : ''
        const rawProxy = typeof body.proxyUrl === 'string' ? body.proxyUrl : undefined
        const proxyErr = validateProxyUrl(rawProxy)
        if (proxyErr) {
          sendJson(res as RawRes, 400, { ok: false, error: proxyErr })
          return
        }
        const existing = id && typeof pool.getAccount === 'function' ? pool.getAccount(id)?.proxyUrl : undefined
        // Preserve stored credentials when the client resubmits the masked display value unchanged.
        const nextProxy = rawProxy !== undefined && existing && rawProxy.trim() === maskProxyUrl(existing) ? existing : rawProxy
        pool.setAccountProxy(id, nextProxy)
        sendJson(res as RawRes, 200, { ok: true, pool: safePoolSnapshot(pool) })
      })
}

/** Longest alias we accept: it is a display label on a card, not free text. */
const MAX_ALIAS_LEN = 64

function handlePoolAlias(services: HostServices, req: unknown, res: unknown): void {
  const { pool } = services
      runRoute(res, async () => {
        if (methodOf(req) !== 'POST') {
          sendJson(res as RawRes, 405, { error: 'POST only' })
          return
        }
        const body = await readBody(req)
        const id = typeof body.id === 'string' ? body.id.trim() : ''
        const alias = typeof body.alias === 'string' ? body.alias.trim() : ''
        if (id === '') {
          sendJson(res as RawRes, 400, { ok: false, error: 'id is required' })
          return
        }
        // An empty alias would leave the card with no label at all: the UI's
        // "reset to default" path sends the old value back instead.
        if (alias === '') {
          sendJson(res as RawRes, 400, { ok: false, error: 'alias must not be empty' })
          return
        }
        if (alias.length > MAX_ALIAS_LEN) {
          sendJson(res as RawRes, 400, { ok: false, error: 'alias is too long (max ' + MAX_ALIAS_LEN + ')' })
          return
        }
        if (!pool.setAccountAlias(id, alias)) {
          sendJson(res as RawRes, 404, { ok: false, error: 'account not found' })
          return
        }
        sendJson(res as RawRes, 200, { ok: true, pool: safePoolSnapshot(pool) })
      })
}

const WARMUP_DEDUP_MS = 180_000
const quotaRefreshInFlight = new InFlightRegistry(QUOTA_REFRESH_DEDUP_MS)
const catalogWarmInFlight = new SingleFlight()
const warmupInFlight = new InFlightRegistry(WARMUP_DEDUP_MS)

function triggerCatalogWarm(services: HostServices): void {
  const { pool, catalog } = services
  if (typeof catalog.warmAccounts !== 'function') return
  // Own slot, separate from the quota-refresh entry: a full-pool `agy models`
  // sweep must never hold the quota dedupe lock.
  catalogWarmInFlight.start(() => catalog.warmAccounts(pool.getAccounts()))
}

function handlePoolRefreshQuota(services: HostServices, req: unknown, res: unknown): void {
  const { pool, quota, catalog } = services
      runRoute(res, async () => {
        if (methodOf(req) !== 'POST') {
          sendJson(res as RawRes, 405, { error: 'POST only' })
          return
        }
        const body = await readBody(req)
        const id = typeof body.id === 'string' ? body.id : ''
        const key = id || IN_FLIGHT_ALL;
        const alreadyRunning = quotaRefreshInFlight.isBusy(key);
        if (!alreadyRunning) {
          quotaRefreshInFlight.run(key, async () => {
            if (id) {
              const acc = pool.getAccount(id)
              if (acc) await quota.refreshAccountQuota(acc, true)
            } else {
              await quota.refreshAllQuotas(true)
            }
            // Manual refresh also re-reads the model catalog: after an
            // external re-login the subscription tier (and thus model list)
            // may differ. Decouple background warmAccounts() so full-pool
            // `agy models` never holds the quotaRefreshInFlight dedupe lock.
            if (id) {
              await catalog.forceRefresh(id).catch(() => undefined)
            } else {
              await catalog.forceRefresh().catch(() => undefined)
              triggerCatalogWarm(services)
            }
          });
        }
        // Answer IMMEDIATELY. The console polls /status every 3s, so the new
        // quota numbers appear on their own — no HTTP request needs to stay
        // open for the whole network cascade.
        sendJson(res as RawRes, 200, { ok: true, pending: true, alreadyRunning, pool: safePoolSnapshot(pool) })
      })
}

function isWarmupBusy(key: string, warmup: HostServices['warmup']): boolean {
  return warmupInFlight.isBusy(key) || (typeof warmup?.isRunning === 'function' && warmup.isRunning())
}

function launchWarmupJob(
  services: HostServices,
  opts: { key: string; id: string; force: boolean; model?: string; ignoreFailureBackoff: boolean },
): void {
  const { pool, quota, warmup } = services
  const { key, id, force, model, ignoreFailureBackoff } = opts
  warmupInFlight.run(key, async () => {
    if (id) {
      const acc = pool.getAccount(id)
      if (!acc) return
      const results = await warmup.warmupAccount(acc, {
        force,
        ...(model !== undefined ? { model } : {}),
        ...(ignoreFailureBackoff ? { ignoreFailureBackoff: true } : {}),
      })
      if (results.some((r) => r.success === true && !r.skipped)) {
        await quota.refreshAccountQuota(acc, true).catch(() => undefined)
      }
      return
    }
    const results = await warmup.warmupAllAccounts({
      force,
      ...(ignoreFailureBackoff ? { ignoreFailureBackoff: true } : {}),
    })
    const succeededIds = [
      ...new Set(results.filter((r) => r.success === true && !r.skipped).map((r) => r.accountId)),
    ]
    for (let i = 0; i < succeededIds.length; i++) {
      const acc = pool.getAccount(succeededIds[i]!)
      if (acc && acc.enabled && !isTerminalAuthError(acc.authError) && acc.quotaUnavailable?.reason !== 'tos_violation') {
        await quota.refreshAccountQuota(acc, true).catch(() => undefined)
        if (i < succeededIds.length - 1 && process.env.NODE_TEST_CONTEXT === undefined) {
          await new Promise((r) => setTimeout(r, 1500))
        }
      }
    }
  })
}

function handlePoolWarmup(services: HostServices, req: unknown, res: unknown): void {
  const { pool, warmup } = services
      runRoute(res, async () => {
        if (methodOf(req) !== 'POST') {
          sendJson(res as RawRes, 405, { error: 'POST only' })
          return
        }
        const body = await readBody(req, true)
        if (body.__invalidJson === true) {
          sendJson(res as RawRes, 400, { error: 'invalid JSON body' })
          return
        }
        const id = typeof body.id === 'string' ? body.id : ''
        const force = body.force === true
        const ignoreFailureBackoff = body.ignoreFailureBackoff === true
        const rawModel = body.model
        if (rawModel !== undefined && (typeof rawModel !== 'string' || !/^[A-Za-z0-9._/-]{1,80}$/.test(rawModel))) {
          sendJson(res as RawRes, 400, { error: 'invalid model' })
          return
        }
        const model = typeof rawModel === 'string' ? rawModel : undefined
        // Never let an empty/malformed body fan out to every account: the
        // caller must say either `{ id }` or `{ all: true }` explicitly.
        if (id === '' && body.all !== true) {
          sendJson(res as RawRes, 400, { error: 'id or { all: true } required' })
          return
        }
        if (id && !pool.getAccount(id)) {
          sendJson(res as RawRes, 404, { error: 'Account not found' })
          return
        }
        const key = id || IN_FLIGHT_ALL;
        const alreadyRunning = isWarmupBusy(key, warmup)
        if (!alreadyRunning) {
          launchWarmupJob(services, { key, id, force, model, ignoreFailureBackoff })
        }
        const warmupState = typeof warmup?.status === 'function' ? warmup.status() : null
        sendJson(res as RawRes, 200, { ok: true, pending: true, alreadyRunning, warmupState, pool: safePoolSnapshot(pool) })
      })
}

function handlePoolClearCooldown(services: HostServices, req: unknown, res: unknown): void {
  const { pool, notifyPicker } = services
      runRoute(res, async () => {
        if (methodOf(req) !== 'POST') {
          sendJson(res as RawRes, 405, { error: 'POST only' })
          return
        }
        const body = await readBody(req)
        const id = typeof body.id === 'string' ? body.id : undefined
        const family = typeof body.family === 'string' ? body.family : undefined
        pool.clearCooldown(id, family as never, true)
        notifyPicker()
        sendJson(res as RawRes, 200, { ok: true, pool: safePoolSnapshot(pool) })
      })
}

export function register(reg: RouteRegistrar, services: HostServices): void {
  const routes: Array<[string, (s: HostServices, req: unknown, res: unknown) => void]> = [
    ['', handlePoolList], ['/enable', handlePoolEnable], ['/proxy', handlePoolProxy],
    ['/refresh-quota', handlePoolRefreshQuota], ['/warmup', handlePoolWarmup], ['/clear-cooldown', handlePoolClearCooldown],
  ]
  for (const [sub, fn] of routes) reg({ kind: 'exact', path: `/plugins/agy-link/pool${sub}`, handler: (req, res) => fn(services, req, res) })
  reg({ kind: 'exact', path: '/plugins/agy-link/pool/alias', handler: (req, res) => handlePoolAlias(services, req, res) })
}
