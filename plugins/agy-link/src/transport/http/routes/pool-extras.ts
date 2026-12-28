// HTTP route for AI Credits (`useG1Credits` / `agy -p /credits`).
import type { HostServices } from '../../../host/services.ts'
import { maskPoolProxyCredentials } from '../../../common/proxy-validate.ts'
import { methodOf, readBody, runRoute, sendJson, type RawRes, type RouteRegistrar } from '../respond.ts'

function safePoolSnapshot(pool: HostServices['pool'], fallbackProxy?: string) {
  return maskPoolProxyCredentials(fallbackProxy === undefined ? pool.getPoolData() : pool.getPoolData(fallbackProxy))
}

function handlePoolCredits(services: HostServices, req: unknown, res: unknown): void {
  const { getConfig, pool, quota, acpPool, notifyPicker, routingBus } = services
  runRoute(res, async () => {
    if (methodOf(req) !== 'POST') {
      sendJson(res as RawRes, 405, { error: 'POST only' })
      return
    }
    const body = await readBody(req)
    const id = typeof body.id === 'string' ? body.id.trim() : ''
    const acc = id !== '' ? pool.getAccount(id) : undefined
    if (!acc) {
      sendJson(res as RawRes, 404, { ok: false, error: 'account not found', pool: safePoolSnapshot(pool) })
      return
    }
    if ('useG1Credits' in body) {
      if (body.useG1Credits !== null && typeof body.useG1Credits !== 'boolean') {
        sendJson(res as RawRes, 400, { ok: false, error: 'useG1Credits must be a boolean or null' })
        return
      }
      pool.setAccountUseG1Credits(acc.id, body.useG1Credits === null ? undefined : body.useG1Credits)
      acpPool?.evictAccount?.(acc.id)
      notifyPicker?.()
      routingBus?.notify()
    }
    let balance: number | null | undefined
    if (body.refresh === true) {
      balance = await quota.refreshAccountCredits(acc).catch(() => null)
    }
    const fallbackProxy = getConfig().proxyUrl.trim() || undefined
    sendJson(res as RawRes, 200, {
      ok: true,
      ...(balance !== undefined ? { balance } : {}),
      pool: safePoolSnapshot(pool, fallbackProxy),
    })
  })
}

export function register(reg: RouteRegistrar, services: HostServices): void {
  reg({ kind: 'exact', path: '/plugins/agy-link/pool/credits', handler: (req, res) => handlePoolCredits(services, req, res) })
}
