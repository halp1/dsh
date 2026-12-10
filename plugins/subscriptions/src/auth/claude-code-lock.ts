/**
 * The `claude` CLI's OAuth refresh lock, taken the same way the CLI takes it
 * (Claude Code 2.1.332): a proper-lockfile directory lock at
 * `<config dir>/.oauth_refresh.lock`, then a legacy one at
 * `<realpath(config dir)>.lock`, both stale after 60s and touched every 5s.
 * Holding both while refreshing keeps the plugin and the CLI from spending
 * the same rotating refresh token, which leaves the loser with a dead login.
 */
import { mkdir, realpath, rmdir, stat, utimes } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { claudeCodeKeychainService } from './claude-code-creds.js'
import type { ClaudeCodeSource } from './store.js'

const STALE_MS = 60_000
const UPDATE_MS = 5_000
/** Stop touching a lock held this long, so a hung refresh cannot block the CLI for good. */
const MAX_HOLD_MS = 45_000
const RETRY_DELAYS_MS = [100, 250, 500, 1000, 1000, 2000, 2000, 3000]

export interface LockTarget {
  /** Lock directories, in acquisition order. */
  paths: string[]
}

/**
 * The CLI config directory a source belongs to, when it can be told. A hashed
 * Keychain service maps back only through a config dir the plugin knows about.
 */
export function claudeCodeConfigDir(source: ClaudeCodeSource, knownDirs: readonly string[] = []): string | undefined {
  if (source.kind === 'file') return dirname(source.path)
  if (source.service === claudeCodeKeychainService()) return join(homedir(), '.claude')
  const dirs = [process.env.CLAUDE_CONFIG_DIR, ...knownDirs].filter((dir): dir is string => dir !== undefined && dir !== '')
  return dirs.find(dir => claudeCodeKeychainService(dir) === source.service)
}

async function lockTarget(configDir: string): Promise<LockTarget> {
  const real = await realpath(configDir).catch(() => configDir)
  return { paths: [join(configDir, '.oauth_refresh.lock'), `${real}.lock`] }
}

async function tryAcquire(path: string): Promise<boolean> {
  try {
    await mkdir(path)
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
  }
  const info = await stat(path).catch(() => undefined)
  if (info !== undefined && Date.now() - info.mtimeMs <= STALE_MS) return false
  await rmdir(path).catch(() => undefined)
  try {
    await mkdir(path)
    return true
  } catch {
    return false
  }
}

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

/**
 * Run `work` while holding the CLI's refresh locks for `configDir`.
 * @throws when another process keeps the lock past the retry budget; callers
 *   treat that as transient and retry later rather than refreshing unlocked.
 */
export async function withClaudeCodeRefreshLock<T>(configDir: string, work: () => Promise<T>): Promise<T> {
  await mkdir(configDir, { recursive: true })
  const { paths } = await lockTarget(configDir)
  const held: string[] = []
  try {
    for (const path of paths) {
      for (let attempt = 0; ; attempt++) {
        if (await tryAcquire(path)) break
        if (attempt >= RETRY_DELAYS_MS.length) {
          throw new Error(`Claude Code is refreshing this login (lock ${path} is held); try again shortly`)
        }
        await sleep(RETRY_DELAYS_MS[attempt] * (0.75 + Math.random() / 2))
      }
      held.push(path)
    }
    const started = Date.now()
    const touch = setInterval(() => {
      if (Date.now() - started > MAX_HOLD_MS) { clearInterval(touch); return }
      const now = new Date()
      for (const path of held) void utimes(path, now, now).catch(() => undefined)
    }, UPDATE_MS)
    touch.unref()
    try {
      return await work()
    } finally {
      clearInterval(touch)
    }
  } finally {
    for (const path of held.reverse()) await rmdir(path).catch(() => undefined)
  }
}
