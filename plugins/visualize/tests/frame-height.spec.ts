/**
 * A card's iframe grows to its content. Rounding a fractional height down
 * leaves a second scrollbar with one pixel of travel, and content sized by the
 * viewport must not grow the frame forever.
 */

import { describe, expect, it } from 'vitest'
import { buildFrameDoc, HEIGHT_MESSAGE_TYPE } from '../src/shell.ts'
import { runFrame } from './run-frame.ts'

/** Run a card whose content height is a function of the viewport's, resizing the frame to every report. */
function settle(contentHeight: (viewport: number) => number) {
  let viewport = 48
  const doc = buildFrameDoc({ fragment: '<p>x</p>', title: 'T', themeVars: {}, colorScheme: 'light', reportToken: 't', fitContent: true })
  const frame = runFrame(doc, (window) => {
    const root = window.Element.prototype
    Object.defineProperty(window, 'innerHeight', { get: () => viewport })
    Object.defineProperty(root, 'clientHeight', { get: () => viewport })
    Object.defineProperty(root, 'scrollHeight', { get: () => Math.max(viewport, Math.round(contentHeight(viewport))) })
    root.getBoundingClientRect = () => ({ height: contentHeight(viewport) }) as DOMRect
  })
  const reported = () => (frame.posted as { type: string; height: number }[]).filter(m => m.type === HEIGHT_MESSAGE_TYPE).at(-1)!.height
  let rounds = 0
  while (reported() !== viewport && rounds < 50) {
    viewport = reported()
    frame.window.dispatchEvent(new frame.window.Event('resize'))
    rounds += 1
  }
  return { height: viewport, rounds, overflowY: frame.document.documentElement.style.overflowY }
}

describe('frame height', () => {
  it.each([[628.2, 629], [3008, 3008]])('fits content %s px tall without a scroll range', (content, frame) => {
    expect(settle(() => content)).toMatchObject({ height: frame, overflowY: '' })
  })

  it('converges when only part of the content follows the viewport', () => {
    const { height, rounds } = settle(viewport => viewport * 0.6 + 300)
    expect(height).toBeGreaterThanOrEqual(750)
    expect(height).toBeLessThan(760)
    expect(rounds).toBeLessThan(50)
  })

  it('settles viewport-tall content instead of growing forever, scrolling only when it matters', () => {
    expect(settle(viewport => viewport + 8)).toMatchObject({ height: 800, overflowY: 'hidden' })
    expect(settle(viewport => viewport + 88)).toMatchObject({ height: 800, overflowY: 'auto' })
  })
})
