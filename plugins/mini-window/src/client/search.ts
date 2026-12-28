import type { ISessions } from '@deepseek-ai/dsh-api-session-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'

interface Hits { items: { sessionId: SessionId; snippet: string }[]; hasMore: boolean }
/** Before DSH 0.4 the search was one unary call. */
interface UnarySearch { search?(query: string, signal: AbortSignal): Promise<{ ok: true; value: Hits } | { ok: false; error: { message: string } }> }

/** Message search over every stored session, collected into one result. */
export async function searchSessions(sessions: ISessions, query: string, signal: AbortSignal): Promise<Hits> {
  const legacy = sessions as unknown as UnarySearch
  if (typeof legacy.search === 'function') {
    const result = await legacy.search(query, signal)
    if (!result.ok) throw new Error(result.error.message)
    return result.value
  }
  const hits: Hits = { items: [], hasMore: false }
  for await (const frame of sessions.searchStream({ query }, signal)) {
    if (frame.type === 'matches') hits.items.push(...frame.items)
    else hits.hasMore = frame.hasMore
  }
  return hits
}
