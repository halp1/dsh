/**
 * Persistent state under `$DSH_HOME/notify/`: the VAPID key pair, the mode and
 * event toggles, and the push subscriptions of every enabled device.
 * @module dsh-plugin-notify/store
 */
import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { DEFAULT_EVENTS, EVENT_KINDS, MODES, type EventKind, type EventToggles, type Mode } from './policy.ts'

export interface VapidKeys {
  readonly publicKey: string
  readonly privateKey: string
}

export interface Settings {
  readonly mode: Mode
  readonly events: EventToggles
}

export interface PushSubscriptionJson {
  readonly endpoint: string
  readonly keys: { readonly p256dh: string, readonly auth: string }
}

/** `web`: a browser's service worker. `app`: the Android app. */
export type DeviceKind = 'web' | 'app'

export interface DeviceTraits {
  readonly kind: DeviceKind
  /** The app wants live status pushes. */
  readonly live?: true
  /** Remote access credential this device signed in with. Revoking it unsubscribes the device. */
  readonly credentialId?: string
}

export interface Device extends DeviceTraits {
  readonly id: string
  readonly label: string
  readonly createdAt: number
  readonly lastOkAt?: number
  readonly subscription: PushSubscriptionJson
}

/** The browser-facing view of a device. The endpoint stays on the host. */
export interface DeviceView {
  readonly id: string
  readonly kind: DeviceKind
  readonly label: string
  readonly createdAt: number
  readonly lastOkAt?: number
}

export const DEFAULT_SETTINGS: Settings = Object.freeze({ mode: 'auto', events: DEFAULT_EVENTS })

const FILE_VERSION = 1
const MAX_LABEL = 80

export function dshHome(): string {
  const configured = process.env.DSH_HOME?.trim()
  return configured ? configured : join(homedir(), '.dsh')
}

function writeJson(file: string, value: unknown): void {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
  const tmp = `${file}.${process.pid}.tmp`
  writeFileSync(tmp, JSON.stringify(value, null, 2), { mode: 0o600 })
  renameSync(tmp, file)
}

function readJson(file: string): unknown {
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const nonEmpty = (value: unknown): value is string => typeof value === 'string' && value !== ''

/**
 * Validate a subscription as the browser serializes it.
 * @returns the normalized subscription, or an error message.
 */
export function parseSubscription(value: unknown): PushSubscriptionJson | string {
  if (!isObject(value)) return '"subscription" must be an object'
  const { endpoint, keys } = value
  if (!nonEmpty(endpoint)) return '"subscription.endpoint" is required'
  let url: URL
  try {
    url = new URL(endpoint)
  } catch {
    return '"subscription.endpoint" must be a URL'
  }
  if (url.protocol !== 'https:') return '"subscription.endpoint" must use https'
  if (!isObject(keys) || !nonEmpty(keys.p256dh) || !nonEmpty(keys.auth)) return '"subscription.keys" needs p256dh and auth'
  return { endpoint: url.href, keys: { p256dh: keys.p256dh, auth: keys.auth } }
}

/**
 * Validate a partial settings update.
 * @returns the merged settings, or an error message.
 */
export function mergeSettings(current: Settings, patch: unknown): Settings | string {
  if (!isObject(patch)) return 'body must be a JSON object'
  let { mode, events } = current
  if (patch.mode !== undefined) {
    if (!MODES.includes(patch.mode as Mode)) return `"mode" must be one of ${MODES.join(', ')}`
    mode = patch.mode as Mode
  }
  if (patch.events !== undefined) {
    if (!isObject(patch.events)) return '"events" must be an object'
    const next = { ...events }
    for (const [key, value] of Object.entries(patch.events)) {
      if (!EVENT_KINDS.includes(key as EventKind)) return `unknown event "${key}"`
      if (typeof value !== 'boolean') return `"events.${key}" must be true or false`
      next[key as EventKind] = value
    }
    events = next
  }
  return { mode, events }
}

function readSettings(raw: unknown): Settings {
  if (!isObject(raw) || raw.version !== FILE_VERSION) return DEFAULT_SETTINGS
  const merged = mergeSettings(DEFAULT_SETTINGS, { mode: raw.mode, events: raw.events })
  return typeof merged === 'string' ? DEFAULT_SETTINGS : merged
}

function readDevices(raw: unknown): Device[] {
  if (!isObject(raw) || raw.version !== FILE_VERSION || !Array.isArray(raw.devices)) return []
  const devices: Device[] = []
  for (const row of raw.devices) {
    if (!isObject(row) || !nonEmpty(row.id) || typeof row.createdAt !== 'number') continue
    const subscription = parseSubscription(row.subscription)
    if (typeof subscription === 'string') continue
    devices.push({
      id: row.id,
      label: typeof row.label === 'string' ? row.label : 'Device',
      createdAt: row.createdAt,
      ...(typeof row.lastOkAt === 'number' ? { lastOkAt: row.lastOkAt } : {}),
      kind: row.kind === 'app' ? 'app' : 'web',
      ...(row.live === true ? { live: true as const } : {}),
      ...(nonEmpty(row.credentialId) ? { credentialId: row.credentialId } : {}),
      subscription,
    })
  }
  return devices
}

export interface StoreOptions {
  readonly dir: string
  readonly generateKeys: () => VapidKeys
  readonly warn?: (message: string) => void
}

export type Store = ReturnType<typeof createStore>

/**
 * Open the store. A missing or corrupt settings or subscription file falls
 * back to defaults. A corrupt key file throws, because silently replacing the
 * keys would orphan every existing subscription.
 */
export function createStore({ dir, generateKeys, warn = () => {} }: StoreOptions) {
  const vapidFile = join(dir, 'vapid.json')
  const settingsFile = join(dir, 'state.json')
  const devicesFile = join(dir, 'subscriptions.json')

  let vapid: VapidKeys
  const rawVapid = readJson(vapidFile)
  if (rawVapid === undefined) {
    vapid = generateKeys()
    writeJson(vapidFile, vapid)
  } else if (isObject(rawVapid) && nonEmpty(rawVapid.publicKey) && nonEmpty(rawVapid.privateKey)) {
    vapid = { publicKey: rawVapid.publicKey, privateKey: rawVapid.privateKey }
  } else {
    throw new Error(`notify: ${vapidFile} is not a VAPID key pair. Fix or delete it (deleting unsubscribes every device).`)
  }

  const load = <T>(file: string, parse: (raw: unknown) => T, fallback: T): T => {
    try {
      return parse(readJson(file))
    } catch (error) {
      warn(`notify: ignoring unreadable ${file}: ${(error as Error).message}`)
      return fallback
    }
  }
  let settings = load(settingsFile, readSettings, DEFAULT_SETTINGS)
  let devices = load(devicesFile, readDevices, [] as Device[])
  const listeners = new Set<() => void>()

  const saveDevices = () => {
    writeJson(devicesFile, { version: FILE_VERSION, devices })
    for (const listener of listeners) listener()
  }

  return {
    vapid,
    settings: () => settings,
    devices: (): readonly Device[] => devices,
    deviceViews: (): DeviceView[] => devices.map(({ id, kind, label, createdAt, lastOkAt }) => ({
      id, kind, label, createdAt, ...(lastOkAt === undefined ? {} : { lastOkAt }),
    })),
    /** Called after any change to the settings or the device list. */
    onChange(listener: () => void): () => void {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    updateSettings(patch: unknown): Settings | string {
      const merged = mergeSettings(settings, patch)
      if (typeof merged === 'string') return merged
      settings = merged
      writeJson(settingsFile, { version: FILE_VERSION, ...settings })
      for (const listener of listeners) listener()
      return settings
    },
    /** Insert or refresh a device keyed by its endpoint. */
    upsert(subscription: PushSubscriptionJson, label: string, traits: DeviceTraits = { kind: 'web' }, now = Date.now()): string {
      const trimmed = label.trim().slice(0, MAX_LABEL) || 'Device'
      const existing = devices.find(device => device.subscription.endpoint === subscription.endpoint)
      if (existing !== undefined) {
        devices = devices.map(device => device === existing ? {
          id: device.id,
          label: trimmed,
          createdAt: device.createdAt,
          ...(device.lastOkAt === undefined ? {} : { lastOkAt: device.lastOkAt }),
          ...traits,
          subscription,
        } : device)
        saveDevices()
        return existing.id
      }
      const id = randomUUID()
      devices = [...devices, { id, label: trimmed, createdAt: now, ...traits, subscription }]
      saveDevices()
      return id
    },
    /** Remove by device id, endpoint, or remote access credential. Returns whether anything was removed. */
    remove(key: { id?: string, endpoint?: string, credentialId?: string }): boolean {
      const before = devices.length
      devices = devices.filter(device => device.id !== key.id
        && device.subscription.endpoint !== key.endpoint
        && (key.credentialId === undefined || device.credentialId !== key.credentialId))
      if (devices.length === before) return false
      saveDevices()
      return true
    },
    markOk(id: string, now = Date.now()): void {
      devices = devices.map(device => device.id === id ? { ...device, lastOkAt: now } : device)
      writeJson(devicesFile, { version: FILE_VERSION, devices })
    },
  }
}
