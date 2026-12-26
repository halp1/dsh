/**
 * A card placed in a reply by a `visualize` fence (embed.ts). The markup comes
 * from the loaded conversation, so replay needs no file, and a card patched in
 * a later turn shows its latest version.
 */

import type { ConversationTimelineSnapshot } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
// Type-only: pulls the session-standard `useChat` selector declaration.
import type {} from '@deepseek-ai/dsh-client-ui-chat/client'
import { cardRef } from '../embed.ts'
import { cardStateKey } from './card-state.ts'
import { TURN_CARDS_KEY, type TurnCard } from './TurnCards.tsx'
import { Frame, ToolLine, type VisualizePromptInjected } from './VisualizeCard.tsx'

/** Slot around one Markdown fence in the chat, new in dsh 0.2.2-rc.2 and so absent from the pinned types. */
export const FENCE_SLOT = 'conversation.chat.markdown.fence'

/** What the fence slot passes a layer, beside the session-standard props. */
type FenceProps = Pick<PropsRuntime<'conversation.chat.turnTail'>, 'useChat'> & {
  readonly code: string
  readonly streaming: boolean
}

/**
 * Find a card's latest version among the loaded turns.
 * @param timeline - the chat's turns.
 * @param ref - card name or path.
 * @returns the card, or undefined while its turn is not loaded.
 */
export function findCard(timeline: ConversationTimelineSnapshot | undefined, ref: string): TurnCard | undefined {
  const name = cardRef(ref)
  for (const turn of [...timeline?.turnOrder ?? []].reverse()) {
    const card = timeline?.turns.get(turn)?.data.get(TURN_CARDS_KEY)?.cards.find(({ meta }) => cardRef(meta.path) === name)
    if (card !== undefined) return card
  }
  return undefined
}

export function ReplyCard({
  code, streaming, useChat, visualizePrompt, visualizeSession,
}: FenceProps & VisualizePromptInjected) {
  const card = useChat(snapshot => findCard(snapshot.timeline, code))
  if (card === undefined) return streaming ? null : <ToolLine detail={`${cardRef(code)} is not in the loaded messages`} />
  return (
    <Frame
      meta={card.meta}
      callId={`reply:${card.callId}`}
      prompt={visualizePrompt}
      stateKey={cardStateKey(visualizeSession, card.meta.path, card.callId)}
    />
  )
}
