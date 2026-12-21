/**
 * Settings → Notifications.
 * @module
 */
import { useState, useSyncExternalStore } from 'react'
import { Button, SegmentedControl, Switch } from '@deepseek-ai/dsh-client-ui-primitives'
import type { Api, EventKind, Mode, NotifyState } from './api.ts'
import type { Device } from './device.ts'

export interface SettingsProps {
  api: Api
  device: Device
}

export const MODE_OPTIONS: readonly { value: Mode, label: string }[] = [
  { value: 'off', label: 'Off' },
  { value: 'auto', label: 'Auto' },
  { value: 'always', label: 'Always' },
]

const EVENT_LABELS: readonly [EventKind, string][] = [
  ['approval', 'Approval needed'],
  ['plan', 'Plan ready for review'],
  ['question', 'Question asked'],
  ['completed', 'Turn finished'],
  ['failed', 'Turn failed'],
]

export function presenceText(presence: NotifyState['presence']): string {
  if (!presence.supported) return 'Lid and lock state unavailable on this host'
  if (presence.lidClosed) return 'Away: lid closed'
  if (presence.screenLocked) return 'Away: screen locked'
  return 'At the Mac'
}

const formatDate = (ms: number) => new Date(ms).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })

export function NotifySettings({ api, device }: SettingsProps) {
  const { state, error } = useSyncExternalStore(api.subscribe, api.getSnapshot)
  const local = useSyncExternalStore(device.subscribe, device.getSnapshot)
  const [actionError, setActionError] = useState<string>()
  const [testResult, setTestResult] = useState<string>()

  if (state === undefined) {
    return <div className="dshn">{error ? <p className="dshn-error">{error}</p> : null}</div>
  }

  const act = (task: () => Promise<unknown>) => {
    setActionError(undefined)
    task().catch((reason: Error) => setActionError(reason.message))
  }
  const subscribedHere = local.id !== undefined && state.devices.some(entry => entry.id === local.id)
  const blocked = local.support === 'insecure' ? 'Needs HTTPS. Open DSH through its public URL.'
    : local.support === 'unsupported' ? 'This browser has no Web Push.'
      : local.permission === 'denied' ? 'Notifications are blocked for this site in the browser settings.'
        : undefined
  const away = state.presence.supported && (state.presence.lidClosed || state.presence.screenLocked)

  return (
    <div className="dshn">
      <section className="dshn-section">
        <h3 className="dshn-heading">Send</h3>
        <SegmentedControl
          id="dshn-mode"
          label="When to send"
          value={state.mode}
          options={MODE_OPTIONS}
          onChange={mode => act(() => api.update({ mode }))}
        />
        {state.mode === 'auto'
          ? (
              <span className="dshn-presence">
                <span className="dshn-dot" data-away={away ? '' : undefined} />
                {presenceText(state.presence)}
              </span>
            )
          : null}
      </section>

      <section className="dshn-section">
        <h3 className="dshn-heading">Events</h3>
        {EVENT_LABELS.map(([kind, label]) => (
          <div className="dshn-row" key={kind}>
            <span>{label}</span>
            <Switch
              checked={state.events[kind]}
              label={label}
              disabled={state.mode === 'off'}
              onChange={value => act(() => api.update({ events: { [kind]: value } }))}
            />
          </div>
        ))}
      </section>

      <section className="dshn-section">
        <h3 className="dshn-heading">This device</h3>
        <div className="dshn-actions">
          {subscribedHere
            ? <Button variant="outline" size="sm" disabled={local.busy} onClick={() => void device.disable()}>Turn off here</Button>
            : (
                <Button
                  variant="primary"
                  size="sm"
                  disabled={local.busy || blocked !== undefined}
                  title={blocked}
                  onClick={() => void device.enable(state.vapidPublicKey)}
                >
                  Turn on here
                </Button>
              )}
          {subscribedHere
            ? (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={local.busy}
                  onClick={() => act(async () => {
                    const [result] = await api.test(local.id)
                    setTestResult(result?.ok ? 'Sent' : result?.error ?? 'Not sent')
                  })}
                >
                  Send test
                </Button>
              )
            : null}
          {testResult ? <span className="dshn-meta">{testResult}</span> : null}
        </div>
        {blocked && !subscribedHere ? <p className="dshn-meta">{blocked}</p> : null}
        {local.error ? <p className="dshn-error">{local.error}</p> : null}
      </section>

      {state.devices.length > 0
        ? (
            <section className="dshn-section">
              <h3 className="dshn-heading">Devices</h3>
              {state.devices.map(entry => (
                <div className="dshn-row" key={entry.id}>
                  <span>
                    {entry.label}
                    {entry.id === local.id ? ' (this device)' : ''}
                    <span className="dshn-meta">{`  added ${formatDate(entry.createdAt)}`}</span>
                  </span>
                  <Button
                    variant="ghost"
                    size="sm"
                    aria-label={`Remove ${entry.label}`}
                    onClick={() => act(() => api.unsubscribeDevice({ id: entry.id }))}
                  >
                    Remove
                  </Button>
                </div>
              ))}
            </section>
          )
        : null}

      {actionError ? <p className="dshn-error">{actionError}</p> : null}
    </div>
  )
}
