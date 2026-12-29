/**
 * dsh-plugin-notify, browser half: Settings → Notifications, the sidebar bell,
 * this browser's push subscription, and opening a notified session.
 * @module
 */
import type { Context } from '@deepseek-ai/cordis'
import type { ComponentType } from 'react'
import { createApi } from './api.ts'
import { createDevice, watchSessionLinks } from './device.ts'
import { createSessionOpener, handleLaunch, type LaunchServices } from './launch.ts'
import { NotifySettings, type SettingsProps } from './settings.tsx'
import { NavIcon } from './nav-icon.tsx'
import { injectStyles } from './styles.ts'
import { NotifyToggle } from './toggle.tsx'

export { createApi } from './api.ts'
export { deviceLabel, keyBytes, supportOf } from './device.ts'

/** Stable Cordis plugin name. */
export const name = 'notify'

export const inject = ['slots', 'sessions', 'uiWorkspace']

/** Settings nav position: after background (50), before subscriptions (90). */
export const TAB_ORDER = 60

interface SlotsLike {
  inject(key: string, setup: () => () => void): void
  register(options: { name: string, id: string, order?: number, label?: string, inject?: () => object }, component: ComponentType<never>): () => void
}

interface Services {
  slots: SlotsLike
  sessions: Pick<LaunchServices['sessions'], 'list'>
  uiWorkspace: { openSession(sessionId: string): void }
  inject(names: string[], setup: (scope: unknown) => void): unknown
}

/**
 * Client plugin body.
 * @param ctx - client root context.
 */
export function apply(ctx: Context): void {
  if (typeof document === 'undefined') return
  const { slots, sessions, uiWorkspace } = ctx as unknown as Services
  const api = createApi((input, init) => fetch(input, init))
  const device = createDevice(window, api)

  ctx.effect(() => injectStyles(document), 'notify: styles')
  ctx.effect(() => api.start(document), 'notify: state polling')
  ctx.effect(() => {
    let resumed = false
    return api.subscribe(() => {
      const key = api.getSnapshot().state?.vapidPublicKey
      if (resumed || key === undefined) return
      resumed = true
      void device.resume(key)
    })
  }, 'notify: resume subscription')
  ctx.effect(() => {
    const opener = createSessionOpener(sessions.list, id => uiWorkspace.openSession(id))
    const stop = watchSessionLinks(window, id => opener.open(id))
    return () => {
      stop()
      opener.dispose()
    }
  }, 'notify: session links')
  void device.prepare().catch(() => {})
  let launched = false
  ;(ctx as unknown as Services).inject(['workspaces', 'sessions', 'uiWorkspace', 'conversation'], (scope) => {
    if (launched) return
    launched = true
    handleLaunch(window, scope as LaunchServices).catch((error: unknown) => { console.warn('notify: launch failed', error) })
  })

  slots.inject('settings.section', () => slots.register({
    name: 'settings.section',
    id: 'notify',
    order: TAB_ORDER,
    label: 'Notifications',
    inject: () => ({ api, device }),
  }, NotifySettings as ComponentType<SettingsProps> as ComponentType<never>))
  slots.inject('settings.section.icon', () => slots.register({
    name: 'settings.section.icon',
    id: 'notify',
  }, NavIcon as ComponentType<never>))

  slots.inject('sidebar.footer.action', () => slots.register({
    name: 'sidebar.footer.action',
    id: 'notify',
    order: 10,
    inject: () => ({ api }),
  }, NotifyToggle as ComponentType<never>))
}
