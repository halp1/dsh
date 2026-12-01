/**
 * dsh-plugin-push, browser half.
 *
 * Adds a push button to every workspace row of the sidebar, between the "..."
 * menu and New Session. The button is enabled only while the workspace's
 * branch has commits the remote does not, and a click runs `git pull` then
 * `git push` on the host. Failures show in a frame-wide notice.
 *
 * Nothing polls. The host runs git for a workspace only when the pointer
 * enters that workspace's row, so the sidebar costs nothing while idle.
 * @module
 */
import type { Context } from '@deepseek-ai/cordis'
import { createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { PushButton, PushNotice } from './button.tsx'
import { installRowButtons, watchRowHover, type ButtonRenderer } from './mount.ts'
import { createPushStore } from './store.ts'
import { createHoverRefresher, refreshKnown, runPush, type Fetcher } from './actions.ts'
import { injectStyles } from './styles.ts'

export { buttonView } from './view.ts'
export { installRowButtons, watchRowHover, workspaceIdOf } from './mount.ts'
export { createPushStore } from './store.ts'
export { createHoverRefresher, refreshKnown, refreshOne, runPush } from './actions.ts'

/** Stable Cordis plugin name. */
export const name = 'push'

export const inject = ['slots']

/** Re-entering a row within this window reuses the status already shown. */
const HOVER_MIN_GAP_MS = 5_000

interface SlotsLike {
  inject(key: string, setup: () => () => void): void
  register(options: { name: string, id: string, order?: number, inject?: () => object }, component: unknown): () => void
}

/**
 * Client plugin body.
 * @param ctx - client root context.
 */
export function apply(ctx: Context): void {
  if (typeof document === 'undefined') return
  const { slots } = ctx as unknown as { slots: SlotsLike }
  const store = createPushStore()
  const fetcher: Fetcher = (input, init) => fetch(input, init)
  const refresher = createHoverRefresher(store, fetcher, HOVER_MIN_GAP_MS)
  let rows: ReturnType<typeof installRowButtons> | undefined

  const onPush = (workspaceId: string) => {
    void runPush(store, fetcher, workspaceId).then(() => { refresher.invalidate(workspaceId) })
  }

  ctx.effect(() => injectStyles(document), 'push: styles')

  const renderer: ButtonRenderer = {
    mount(host, workspaceId, hostClass) {
      const root = createRoot(host)
      root.render(createElement(PushButton, { workspaceId, store, hostClass, onPush }))
      // Unmounting synchronously inside another root's commit warns, so defer.
      return () => { queueMicrotask(() => { root.unmount() }) }
    },
  }

  ctx.effect(() => {
    rows = installRowButtons(document, renderer, store.has)
    // A workspace added after load is learned the first time its row is hovered.
    const unsubscribe = store.subscribe(() => rows?.sync())
    void refreshKnown(store, fetcher)
    return () => {
      unsubscribe()
      rows?.dispose()
      rows = undefined
    }
  }, 'push: workspace row buttons')

  ctx.effect(() => watchRowHover(document, refresher.hovered), 'push: status on hover')

  slots.inject('shell.overlay', () => slots.register({
    name: 'shell.overlay',
    id: 'dsh-plugin-push.notice',
    order: 900,
    inject: () => ({ store }),
  }, PushNotice))
}
