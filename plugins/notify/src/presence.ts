/**
 * Whether anyone is at the Mac: lid state from `AppleClamshellState` on
 * IOPMrootDomain, and screen lock from `CGSSessionScreenIsLocked` in the
 * console user table. Both are read through `ioreg`, about 15 ms per call.
 * @module dsh-plugin-notify/presence
 */
import { execFile } from 'node:child_process'
import { isAway, type Presence } from './policy.ts'

const IOREG = '/usr/sbin/ioreg'
const TIMEOUT_MS = 3000

export const UNSUPPORTED: Presence = Object.freeze({ supported: false, lidClosed: false, screenLocked: false })

/**
 * Read the clamshell state from `ioreg -r -k AppleClamshellState -d 1`.
 * @returns undefined when the host has no lid.
 */
export function parseClamshell(text: string): boolean | undefined {
  const match = /"AppleClamshellState"\s*=\s*(Yes|No)/.exec(text)
  return match === null ? undefined : match[1] === 'Yes'
}

/** Read the lock state from `ioreg -n Root -d 1 -w 0`. */
export function parseConsoleLock(text: string): boolean {
  return /"CGSSessionScreenIsLocked"\s*=\s*Yes/.test(text)
}

export type Run = (args: readonly string[]) => Promise<string>

const runIoreg: Run = args => new Promise((resolve, reject) => {
  execFile(IOREG, [...args], { timeout: TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024 }, (error, stdout) => {
    if (error) reject(error)
    else resolve(stdout)
  })
})

/** Read presence now. Never throws: an unreadable host reports unsupported. */
export async function readPresence(run: Run = runIoreg, platform = process.platform): Promise<Presence> {
  if (platform !== 'darwin') return UNSUPPORTED
  try {
    const [clamshell, root] = await Promise.all([
      run(['-r', '-k', 'AppleClamshellState', '-d', '1']),
      run(['-n', 'Root', '-d', '1', '-w', '0']),
    ])
    const lid = parseClamshell(clamshell)
    return { supported: true, lidClosed: lid === true, screenLocked: parseConsoleLock(root) }
  } catch {
    return UNSUPPORTED
  }
}

export interface MonitorOptions {
  readonly read: () => Promise<Presence>
  readonly intervalMs: number
  /** Whether polling is needed right now (auto mode with at least one device). */
  readonly wanted: () => boolean
  /** Called on every change, with the previous value. */
  readonly onChange: (next: Presence, previous: Presence) => void
}

/**
 * Polls presence while `wanted()` holds. `refresh()` re-evaluates that and
 * reads once immediately, so a mode change takes effect without waiting.
 */
export function createPresenceMonitor({ read, intervalMs, wanted, onChange }: MonitorOptions) {
  let current: Presence = UNSUPPORTED
  let timer: ReturnType<typeof setTimeout> | undefined
  let reading: Promise<Presence> | undefined
  let disposed = false

  const sample = async (): Promise<Presence> => {
    reading ??= read().finally(() => { reading = undefined })
    const next = await reading
    const previous = current
    current = next
    if (!disposed && (next.supported !== previous.supported || next.lidClosed !== previous.lidClosed || next.screenLocked !== previous.screenLocked)) {
      onChange(next, previous)
    }
    return next
  }

  const schedule = () => {
    clearTimeout(timer)
    timer = undefined
    if (disposed || !wanted()) return
    timer = setTimeout(() => { void sample().finally(schedule) }, intervalMs)
    timer.unref?.()
  }

  return {
    current: () => current,
    away: () => isAway(current),
    /** Read now, updating the cached value and firing `onChange`. */
    sample,
    refresh(): void {
      if (disposed) return
      if (wanted()) void sample().finally(schedule)
      else schedule()
    },
    dispose(): void {
      disposed = true
      clearTimeout(timer)
    },
  }
}
