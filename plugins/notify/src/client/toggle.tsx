/**
 * Sidebar footer bell: one click cycles Off → Auto → Always.
 * @module
 */
import { useState, useSyncExternalStore } from 'react'
import type { Api, Mode } from './api.ts'

const NEXT: Record<Mode, Mode> = { off: 'auto', auto: 'always', always: 'off' }

const BELL = 'M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9M13.73 21a2 2 0 0 1-3.46 0'

function BellIcon({ off }: { off: boolean }) {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={BELL} />
      {off ? <path d="M3 3l18 18" /> : null}
    </svg>
  )
}

export function toggleLabel(mode: Mode, away: boolean | undefined): string {
  switch (mode) {
    case 'off': return 'Notifications off'
    case 'always': return 'Notifications always on'
    case 'auto': return away === undefined ? 'Notifications auto' : `Notifications auto, ${away ? 'away' : 'at the Mac'}`
  }
}

export function NotifyToggle({ api }: { api: Api }) {
  const { state } = useSyncExternalStore(api.subscribe, api.getSnapshot)
  const [busy, setBusy] = useState(false)
  if (state === undefined) return null
  const away = state.presence.supported ? state.presence.lidClosed || state.presence.screenLocked : undefined
  const label = `${toggleLabel(state.mode, away)}. Click for ${NEXT[state.mode]}.`
  return (
    <button
      type="button"
      className="dshn-bell"
      data-mode={state.mode}
      aria-label={label}
      title={label}
      disabled={busy}
      onClick={() => {
        setBusy(true)
        api.update({ mode: NEXT[state.mode] }).catch(() => {}).finally(() => setBusy(false))
      }}
    >
      <BellIcon off={state.mode === 'off'} />
      {state.mode === 'auto' ? <span className="dshn-bell-mark" aria-hidden="true">A</span> : null}
    </button>
  )
}
