/**
 * dsh-visualize, browser half: the card a reply places with a `visualize`
 * fence, the turn's remaining cards under its reply, the one-line tool row,
 * and the streaming preview in the composer's input dock. Clients without this
 * half degrade to the tool's generic result text by the documented toolview
 * fallback.
 */

import type { Context as ClientContext } from '@deepseek-ai/cordis'
// Type-only: pulls the `ctx.slots` Context merge.
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
// Type-only: pulls the `tool.call.toolview` SlotMap declaration.
import type {} from '@deepseek-ai/dsh-client-ui-tool/client'
// Type-only: pulls the `conversation.input.dock` SlotMap declaration.
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { ConversationNodeDefinition } from '@deepseek-ai/dsh-client-ui-conversation/client'
import { sessionInjection, VisualizeCard } from './VisualizeCard.tsx'
import { StreamingPreview, streamDefinition } from './StreamingPreview.tsx'
import { EMBED_LANG } from '../embed.ts'
import { FENCE_SLOT, ReplyCard } from './ReplyCard.tsx'
import { turnCardsDefinition, TurnCards } from './TurnCards.tsx'
import { registerSettingsSection } from './settings.tsx'
import { promptSinkFor } from './prompt-bridge.ts'

export const name = 'dsh-visualize'

export const inject = ['slots']

/** The Conversation event registry, where the host has one (dsh 0.1.2+). */
interface ConversationEvents {
  register(definition: ConversationNodeDefinition): () => void
}

/** The slot registry for a slot the pinned types do not declare ({@link FENCE_SLOT}). */
interface UntypedSlots {
  inject(name: string, install: () => () => void): void
  register(options: Record<string, unknown>, component: unknown): () => void
}

/**
 * Look up the Conversation event registry without declaring the service, so
 * hosts that predate it still load the plugin.
 * @param host - client context.
 * @returns the registry, or undefined on dsh 0.1.1.
 */
function conversationEvents(host: { get(name: string): unknown }): ConversationEvents | undefined {
  const service = host.get('uiConversation') as { events?: Partial<ConversationEvents> } | undefined
  return typeof service?.events?.register === 'function' ? service.events as ConversationEvents : undefined
}

/**
 * Register the keyed toolview, the dock preview with its stream Definition,
 * the reply and turn-tail cards, and the settings page. Waiting on each hole's declaration mirrors the
 * official registrants: entry application order is loader-driven, and a
 * direct register racing the declaration fails boot.
 * @param ctx - client root context.
 */
export function apply(ctx: ClientContext): void {
  // A session-scope registration's inject receives the session id; the sink
  // it builds lets a settled card put `dshViz.prompt` text into the composer,
  // and the id keys the card's saved state.
  const inject = (sessionId: unknown) => sessionInjection(promptSinkFor(ctx, sessionId), sessionId)
  ctx.slots.inject('tool.call.toolview', () => ctx.slots.register(
    { name: 'tool.call.toolview', key: 'visualize', inject },
    VisualizeCard,
  ))
  const slots = ctx.slots as unknown as UntypedSlots
  slots.inject(FENCE_SLOT, () => slots.register(
    { name: FENCE_SLOT, key: EMBED_LANG, id: 'dsh-visualize-reply', inject },
    ReplyCard,
  ))
  // The dock reads the argument stream from Turn data the stream Definition
  // folds; without the registry (dsh 0.1.1) it reads the session partial. The
  // dock is declared while the Conversation service is still being built, so
  // the Definition waits on the service itself and lives with that fiber.
  ctx.inject(['uiConversation'], (scope: ClientContext) => {
    conversationEvents(scope)?.register(streamDefinition as ConversationNodeDefinition)
  })
  ctx.slots.inject('conversation.input.dock', () => ctx.slots.register(
    { name: 'conversation.input.dock', id: 'visualize-stream', order: 30 },
    StreamingPreview,
  ))
  // The Chat target declares the turn tail after its own settings and the
  // Conversation registry are up, so both are resolvable here.
  ctx.slots.inject('conversation.chat.turnTail', () => {
    const events = conversationEvents(ctx)
    if (events === undefined) return () => undefined
    const disposeDefinition = events.register(turnCardsDefinition as ConversationNodeDefinition)
    const disposeTail = ctx.slots.register(
      // After the host's deliverables, before other plugins' low-rank entries.
      { name: 'conversation.chat.turnTail', id: 'dsh-visualize-cards', order: 100, inject },
      TurnCards,
    )
    return () => {
      disposeTail()
      disposeDefinition()
    }
  })
  // 设置 → 可视化: the card style picker and the user's style files.
  registerSettingsSection(ctx)
}
