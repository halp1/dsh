/**
 * Mirrors shared plugins and settings from the profile that loads this plugin
 * to a target profile, and settings edits made in the target back again.
 *
 * @module dsh-plugin-profile-sync
 */
import { existsSync, watch } from 'node:fs'
import { dirname, join } from 'node:path'
import { syncProfiles } from './sync.js'

export const name = 'profile-sync'
export const inject = ['profileContext']

const WATCHED = new Set(['package.json', 'cordis.patch.yml'])
const DEBOUNCE_MS = 1000

export function apply(ctx, config) {
  const { dir: source, home, name: profile } = ctx.profileContext
  if (profile === config.target) return
  const target = join(dirname(source), config.target)
  const options = {
    source,
    target,
    statePath: join(home, 'plugins', 'profile-sync', `${config.target}.json`),
    bundles: config.bundles ?? [],
    rows: config.rows ?? [],
    oneWay: config.oneWay ?? [],
  }

  ctx.effect(() => {
    let timer
    let running = Promise.resolve()
    let stopped = false
    const watchers = new Map()

    const run = async () => {
      if (stopped) return
      if (existsSync(target)) observe(target)
      try {
        const result = await syncProfiles(options)
        if (result.bundlesChanged || result.toTarget || result.toSource) ctx.logger.info('synced with %s: %o', config.target, result)
      } catch (error) {
        ctx.logger.warn('sync with %s failed: %s', config.target, error.message)
      }
    }
    const schedule = () => {
      clearTimeout(timer)
      timer = setTimeout(() => { running = running.then(run) }, DEBOUNCE_MS)
    }
    const observe = (dir, names = WATCHED) => {
      if (watchers.has(dir)) return
      const watcher = watch(dir, (_event, file) => { if (file === null || names.has(file)) schedule() })
      watcher.on('error', () => { watcher.close(); watchers.delete(dir) })
      watchers.set(dir, watcher)
    }

    observe(source)
    observe(dirname(source), new Set([config.target]))
    schedule()
    return async () => {
      stopped = true
      clearTimeout(timer)
      for (const watcher of watchers.values()) watcher.close()
      await running
    }
  }, 'profile-sync: watch')
}
