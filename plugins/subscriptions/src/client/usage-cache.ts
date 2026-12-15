import type { ConnectionHandle } from '@deepseek-ai/dsh-api-remotes/client'
import type { ProviderStatus, ProviderUsage, SubscriptionProvider } from './SubscriptionsSection.js'

type Rpc = ConnectionHandle['rpc']
type Listener = (key: string, usage: ProviderUsage) => void
export type StatusSnapshot = { providers: Record<SubscriptionProvider, ProviderStatus> }
type StatusListener = (status: StatusSnapshot) => void
// Connection-local, memory-only cache: no credentials or account history on disk.
const caches = new WeakMap<Rpc, { values: Map<string, ProviderUsage>; listeners: Set<Listener>; statusListeners: Set<StatusListener> }>()
function cache(rpc: Rpc) {
  let value = caches.get(rpc)
  if (!value) { value = { values: new Map(), listeners: new Set(), statusListeners: new Set() }; caches.set(rpc, value) }
  return value
}
export function readUsageCache(rpc: Rpc, key: string): ProviderUsage | undefined { return cache(rpc).values.get(key) }
export function publishUsage(rpc: Rpc, key: string, usage: ProviderUsage): void {
  const state = cache(rpc)
  state.values.set(key, usage)
  for (const listener of state.listeners) listener(key, usage)
}
export function failUsage(rpc: Rpc, key: string): void {
  const previous = readUsageCache(rpc, key)
  if (previous) publishUsage(rpc, key, { ...previous, stale: true, refreshFailed: true })
}
export function subscribeUsage(rpc: Rpc, listener: Listener): () => void {
  cache(rpc).listeners.add(listener)
  return () => { cache(rpc).listeners.delete(listener) }
}
/** Called after a status read so logout cannot leave recoverable account history. */
export function retainUsageAccounts(rpc: Rpc, live: Set<string>): void {
  for (const key of cache(rpc).values.keys()) if (!live.has(key)) cache(rpc).values.delete(key)
}
/** Account order and enablement changes reach every view that read the roster. */
export function publishStatus(rpc: Rpc, status: StatusSnapshot): void {
  for (const listener of cache(rpc).statusListeners) listener(status)
}
export function subscribeStatus(rpc: Rpc, listener: StatusListener): () => void {
  cache(rpc).statusListeners.add(listener)
  return () => { cache(rpc).statusListeners.delete(listener) }
}
