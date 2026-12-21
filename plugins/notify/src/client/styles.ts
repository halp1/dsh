/**
 * Styles for the settings section and the sidebar bell, built from the host's
 * `--dsw-*` tokens. Injected once.
 * @module
 */

export const STYLE_ID = 'dsh-notify-css'

const CSS = `
.dshn { display: flex; flex-direction: column; gap: 20px; padding: 4px 2px 24px; color: var(--dsw-alias-label-primary); }
.dshn-section { display: flex; flex-direction: column; gap: 10px; }
.dshn-heading { font-size: 13px; font-weight: 600; color: var(--dsw-alias-label-secondary); margin: 0; }
.dshn-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; min-height: 32px; }
.dshn-row > span { font-size: 13px; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dshn-meta { color: var(--dsw-alias-label-tertiary); font-size: 12px; }
.dshn-actions { display: flex; gap: 8px; flex-wrap: wrap; }
.dshn-error { color: var(--dsw-alias-state-error-primary); font-size: 12px; margin: 0; }
.dshn-presence { display: flex; align-items: center; gap: 6px; font-size: 12px; color: var(--dsw-alias-label-secondary); }
.dshn-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--dsw-alias-label-tertiary); }
.dshn-dot[data-away] { background: var(--dsw-alias-brand-primary); }
.dshn-bell { display: flex; align-items: center; justify-content: center; flex: none; width: 32px; height: 32px; padding: 0; border: none; border-radius: 8px; background: transparent; color: var(--dsw-alias-label-secondary); cursor: pointer; position: relative; }
.dshn-bell:hover { background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-primary); }
.dshn-bell:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 1px; }
.dshn-bell[data-mode="always"] { color: var(--dsw-alias-brand-primary); }
.dshn-bell[data-mode="off"] { color: var(--dsw-alias-label-tertiary); }
.dshn-bell-mark { position: absolute; right: 4px; bottom: 3px; font-size: 9px; font-weight: 700; line-height: 1; }
`

export function injectStyles(doc: Document): () => void {
  if (doc.getElementById(STYLE_ID) !== null) return () => {}
  const style = doc.createElement('style')
  style.id = STYLE_ID
  style.textContent = CSS
  doc.head.append(style)
  return () => { style.remove() }
}
