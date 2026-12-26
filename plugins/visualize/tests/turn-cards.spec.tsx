// @vitest-environment jsdom

/**
 * A card belongs in the reply: a `visualize` fence places it, and the turn
 * tail shows only what the reply left out, so every card is visible exactly
 * once whatever the model wrote.
 */

import { act, type ComponentType } from 'react'
import { createRoot } from 'react-dom/client'
import { beforeAll, describe, expect, it } from 'vitest'
import { ReplyCard } from '../src/client/ReplyCard.tsx'
import { TURN_CARDS_KEY, turnCardsDefinition, TurnCards, type VisualizeTurnData } from '../src/client/TurnCards.tsx'
import { embeddedRefs, embedFence } from '../src/embed.ts'
import type { VisualizeMeta } from '../src/fragment.ts'

const A = '/home/x/.dsh/visualize/sessions/s/a-0badf00d.whale.html'
const B = '/home/x/.dsh/visualize/sessions/s/b-0badf00d.whale.html'

function meta(path: string, title: string): VisualizeMeta {
  return { kind: 'visualize', fragment: `<div>${title}</div>`, title, mode: 'inline', path, style: 'whale' }
}

const turnStart = { type: 'turn/start', data: { turn: 1 } } as never

function result(callId: string, resultMeta: unknown, isError = false) {
  return { type: 'tool/result', data: { turn: 1, meta: resultMeta, message: { isError, source: { callId } } } } as never
}

function says(text: string) {
  return { type: 'assistant/message', data: { turn: 1, message: { content: [{ type: 'text', text }] } } } as never
}

/** Drive the Definition the way the Conversation engine does for one turn. */
function publish(...events: never[]): VisualizeTurnData {
  const def = turnCardsDefinition
  let state: ReturnType<typeof def.start> | undefined
  for (const event of events) {
    const match = def.match(event)
    if (match === null) continue
    state = state === undefined
      ? def.start({} as never, { event, role: match.role } as never, {} as never)
      : def.update({ state } as never, { event, role: match.role } as never)
  }
  const data = def.buildLocationData!({ state } as never, 'turn', null)
  return (data as unknown as { value: VisualizeTurnData }).value
}

const turnOf = (value: VisualizeTurnData) => ({ data: { get: (key: string) => key === TURN_CARDS_KEY ? value : undefined } })

function mount(Component: unknown, props: Record<string, unknown>) {
  const host = document.createElement('div')
  document.body.append(host)
  const Entry = Component as ComponentType<Record<string, unknown>>
  act(() => createRoot(host).render(<Entry {...props} />))
  return { titles: [...host.querySelectorAll('iframe')].map(frame => frame.title), text: host.textContent }
}

const tail = (value: VisualizeTurnData) => mount(TurnCards, { turn: turnOf(value) }).titles

function reply(code: string, turns: readonly VisualizeTurnData[], streaming = false) {
  const timeline = { turnOrder: turns.map((_, i) => i), turns: new Map(turns.map((value, i) => [i, turnOf(value)])) }
  return mount(ReplyCard, { code, streaming, useChat: (pick: (snapshot: unknown) => unknown) => pick({ timeline }) })
}

beforeAll(() => {
  window.matchMedia ??= (() => ({ addEventListener() {}, removeEventListener() {} })) as never
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})

describe('embed references', () => {
  it('round-trips the block the tool hands out', () => {
    expect(embeddedRefs(`Intro\n\n${embedFence(A)}\n\nThen\n${embedFence(B)}`)).toEqual(['a-0badf00d.whale.html', 'b-0badf00d.whale.html'])
  })

  it.each([
    ['a full path', `\`\`\`visualize\n${A}\n\`\`\``, ['a-0badf00d.whale.html']],
    ['a list item with tildes', '- x\n  ~~~visualize\n  a.html\n  ~~~', ['a.html']],
    ['CRLF', '```visualize\r\na.html\r\n```', ['a.html']],
    ['an unfinished block', '```visualize\na.html', []],
    ['another language', '```html\na.html\n```', []],
  ])('reads %s', (_name, text, refs) => {
    expect(embeddedRefs(text)).toEqual(refs)
  })
})

describe('turn cards', () => {
  it('keeps one card per path, patched in place, and ignores failed and foreign results', () => {
    const { cards } = publish(
      turnStart, result('a', meta(A, 'A1')), result('b', meta(B, 'B')), result('c', meta(A, 'A2')),
      result('d', meta(A, 'failed'), true), result('e', { kind: 'other' }),
    )
    expect(cards.map(card => [card.callId, card.meta.title])).toEqual([['c', 'A2'], ['b', 'B']])
  })

  it('collects from a history window that begins mid-turn', () => {
    expect(publish(result('a', meta(A, 'A'))).cards).toHaveLength(1)
  })

  it('shows under the reply only the cards it leaves out', () => {
    const cards = [turnStart, result('a', meta(A, 'A')), result('b', meta(B, 'B'))] as const
    expect(tail(publish(...cards))).toEqual(['A', 'B'])
    expect(tail(publish(...cards, says(embedFence(A))))).toEqual(['B'])
    expect(tail(publish(...cards, says(`${embedFence(A)}\n${embedFence(B)}`)))).toEqual([])
  })

  it('counts only the last message as the reply, since earlier ones fold away', () => {
    expect(tail(publish(turnStart, result('a', meta(A, 'A')), says(embedFence(A)), says('Done.')))).toEqual(['A'])
  })
})

describe('reply card', () => {
  const first = publish(turnStart, result('a', meta(A, 'A1')))
  const patched = publish(turnStart, result('b', meta(A, 'A2')))

  it('renders the referenced card in its latest version', () => {
    expect(reply('a-0badf00d.whale.html', [first]).titles).toEqual(['A1'])
    expect(reply('a-0badf00d.whale.html', [first, patched]).titles).toEqual(['A2'])
  })

  it('stays quiet while the name streams and says so when the card is not loaded', () => {
    expect(reply('a-0bad', [first], true)).toEqual({ titles: [], text: '' })
    expect(reply('gone.html', [first])).toMatchObject({ titles: [], text: expect.stringContaining('gone.html') })
  })
})
