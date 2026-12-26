/**
 * A turn's settled visualizations. The Conversation Definition collects them
 * for the reply's `visualize` fences (ReplyCard.tsx), and the turn tail shows
 * any the reply left out, so a card is never only reachable through the folded
 * tool process.
 */

import type { CSSProperties } from 'react'
import type {
  ConversationLocationData, ConversationNodeDefinition, TurnLocation,
} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
// Type-only: pulls the `conversation.chat.turnTail` SlotMap declaration.
import type {} from '@deepseek-ai/dsh-client-ui-chat/client'
import { cardRef, embeddedRefs } from '../embed.ts'
import { visualizeMetaFrom, type VisualizeMeta } from '../fragment.ts'
import { Frame, type VisualizePromptInjected } from './VisualizeCard.tsx'
import { cardStateKey } from './card-state.ts'

/** Definition kind and Turn data key; namespaced by package to stay unique. */
export const TURN_CARDS_KEY = 'dsh-visualize'

/** One settled card, keyed by the call that produced it. */
export interface TurnCard {
  readonly callId: string
  readonly meta: VisualizeMeta
}

/** Per-turn value published on the Turn Location. */
export interface VisualizeTurnData {
  readonly cards: readonly TurnCard[]
  /** Names of the cards the turn's latest text message places itself. */
  readonly embedded: readonly string[]
}

declare module '@deepseek-ai/dsh-client-ui-conversation/client' {
  interface ConversationTurnDataMap {
    /** Settled visualize cards of this Turn, one per card path. */
    'dsh-visualize': VisualizeTurnData
  }
}

interface TurnCardsState extends VisualizeTurnData {
  readonly turn: number
}

/** The slice of a `tool/result` event this Definition reads. */
interface ToolResultData {
  readonly turn: number
  readonly meta?: unknown
  readonly message: { readonly isError?: boolean; readonly source: { readonly callId: unknown } }
}

/** The slice of an `assistant/message` event this Definition reads. */
interface AssistantMessageData {
  readonly turn: number
  readonly message: { readonly content: readonly { readonly type: string; readonly text?: string }[] }
}

type TurnEvent = Parameters<ConversationNodeDefinition['match']>[0]

/**
 * Accept a successful root `visualize` result. The persisted meta names its
 * own kind, so no call-to-name bookkeeping is needed.
 * @param data - `tool/result` payload.
 * @returns the card descriptor, or undefined when unrelated or failed.
 */
function resultMeta(data: ToolResultData): VisualizeMeta | undefined {
  return data.message.isError === true ? undefined : visualizeMetaFrom(data.meta)
}

function messageText(data: AssistantMessageData): string {
  return data.message.content.map(block => block.type === 'text' ? block.text ?? '' : '').join('\n')
}

/**
 * Fold one result into the turn's cards. A repeated call id (a later surface
 * replacement of the same result) keeps the first; a later card at an existing
 * path (an `update` patch) replaces that card in place, so a corrected card is
 * shown once, in its original position.
 * @param cards - cards so far.
 * @param card - the incoming card.
 * @returns the next card list, or the same list when unchanged.
 */
export function foldCard(cards: readonly TurnCard[], card: TurnCard): readonly TurnCard[] {
  if (cards.some(existing => existing.callId === card.callId)) return cards
  const index = cards.findIndex(existing => existing.meta.path === card.meta.path)
  if (index === -1) return [...cards, card]
  return cards.map((existing, at) => at === index ? card : existing)
}

function reduceTurn(state: TurnCardsState, event: TurnEvent): TurnCardsState {
  if (event.type === 'assistant/message') {
    const text = messageText(event.data as AssistantMessageData)
    // Earlier text folds away with the tool process; only the last counts as the reply.
    return text.trim() === '' ? state : { ...state, embedded: embeddedRefs(text) }
  }
  if (event.type !== 'tool/result') return state
  const data = event.data as ToolResultData
  const meta = resultMeta(data)
  if (meta === undefined) return state
  const cards = foldCard(state.cards, { callId: String(data.message.source.callId), meta })
  return cards === state.cards ? state : { ...state, cards }
}

/**
 * Turn-local visualize accumulator; it publishes Turn data and no view Node.
 * Every match can start it, since a loaded history window may begin mid-turn.
 */
export const turnCardsDefinition: ConversationNodeDefinition<TurnCardsState> = {
  kind: TURN_CARDS_KEY,
  match: (event) => {
    const relevant = event.type === 'turn/start' || event.type === 'assistant/message'
      || (event.type === 'tool/result' && resultMeta(event.data as ToolResultData) !== undefined)
    return relevant ? { id: String((event.data as { turn: number }).turn), role: 'start' } : null
  },
  start: (_context, match) =>
    reduceTurn({ turn: (match.event.data as { turn: number }).turn, cards: [], embedded: [] }, match.event),
  update: (context, match) => reduceTurn(context.state, match.event),
  buildLocationData: (context, scope, previous) => {
    if (scope !== 'turn' || context.state === undefined) return null
    const { turn, cards, embedded } = context.state
    if (previous?.kind === 'turn' && previous.turn === turn && previous.key === TURN_CARDS_KEY
      && previous.value.cards === cards && previous.value.embedded === embedded) return previous
    return { kind: 'turn', turn, key: TURN_CARDS_KEY, value: { cards, embedded } } satisfies ConversationLocationData
  },
}

/**
 * The turn's cards its reply does not place.
 * @param turn - the finished turn.
 * @returns the cards to show under the reply, possibly empty.
 */
export function unplacedCards(turn: TurnLocation): readonly TurnCard[] {
  const data = turn.data.get(TURN_CARDS_KEY)
  return data?.cards.filter(card => !data.embedded.includes(cardRef(card.meta.path))) ?? []
}

/** A grid track sized `minmax(0, 1fr)`: an `auto` track would grow to a card's min-content. */
const listStyle: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr)',
  gap: 12,
  margin: '8px 0 4px',
  minWidth: 0,
}

/** Turn-tail entry, mounted on every finished turn. */
export function TurnCards({ turn, visualizePrompt, visualizeSession }: PropsRuntime<'conversation.chat.turnTail'> & VisualizePromptInjected) {
  const cards = unplacedCards(turn)
  if (cards.length === 0) return null
  return (
    <div style={listStyle}>
      {cards.map(card => (
        <Frame
          key={card.callId}
          meta={card.meta}
          callId={`turn-tail:${card.callId}`}
          prompt={visualizePrompt}
          stateKey={cardStateKey(visualizeSession, card.meta.path, card.callId)}
        />
      ))}
    </div>
  )
}
