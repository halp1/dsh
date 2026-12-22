/**
 * dsh-plugin-pause, browser half.
 *
 * Draws Pause as the left half of a pill whose right half is the composer's
 * own Stop button. The composer has no slot beside Stop, so an anchor in
 * `conversation.input.right` finds the toolbar and a portal puts the button
 * next to Stop.
 *
 * Shipped as-is in the client module system's closure-factory format.
 * @module dsh-plugin-pause/client
 */
window.__ModuleLoader__.load({ id: 'dsh-plugin-pause', factory: (require) => {
  'use strict';
  const module = { exports: {} };
  const React = require('react');
  const { createPortal } = require('react-dom');
  const { Tooltip } = require('@deepseek-ai/dsh-client-ui-primitives');
  const h = React.createElement;

  const NS = 'pause';
  const SLOT = 'conversation.input.right';
  // Page-relative, so a path-prefixed deployment still works.
  const STATE_ROUTE = 'api/dsh-pause.state';
  const SET_ROUTE = 'api/dsh-pause.set';

  const DICTS = {
    en: { pause: 'Pause', resume: 'Resume' },
    zh: { pause: '暂停', resume: '继续' },
  };

  // The negative margins cancel the toolbar's own gap, leaving a 1px seam.
  const CSS = `
.dsh-pause-host { display: flex; flex: none; }
.dsh-pause-host:empty { display: none; }
.dsh-pause-host[data-joined] { margin-right: -11px; }
@container (max-width: 560px) { .dsh-pause-host[data-joined] { margin-right: -7px; } }
.dsh-pause {
  display: grid;
  place-items: center;
  width: 34px;
  height: 34px;
  padding: 0;
  border: none;
  border-radius: 999px;
  corner-shape: round;
  background: var(--dsw-alias-button-info-fill);
  color: var(--dsw-alias-label-on-color);
  cursor: pointer;
  transition: background-color 100ms ease;
  transform: translateY(-2px);
}
@media (hover: hover) { .dsh-pause:hover { background: var(--dsw-alias-button-info-hover); } }
.dsh-pause-host[data-joined] > .dsh-pause { border-radius: 999px 0 0 999px; }
.dsh-pause-host[data-joined]:not(:empty) + button { border-radius: 0 999px 999px 0; }
`;

  /** The composer's trailing toolbar group, whose direct child buttons are Stop and Send. */
  function toolbarOf(anchor) {
    return anchor.closest(`[data-slot="${SLOT}"]`)?.parentElement?.parentElement ?? null;
  }

  /** Stop has no stable class or label, but only its icon is a rectangle. */
  function findStop(toolbar) {
    return toolbar.querySelector(':scope > button:has(> svg > rect)');
  }

  /**
   * Keep `host` directly before Stop.
   * Without a Stop button, which Send replaces while a draft exists, `host`
   * stands alone before Send.
   */
  function place(toolbar, host) {
    const stop = findStop(toolbar);
    const target = stop ?? toolbar.querySelector(':scope > button:last-of-type');
    if (target === null) {
      host.remove();
      return false;
    }
    host.toggleAttribute('data-joined', stop !== null);
    if (host.nextSibling !== target) target.before(host);
    return stop !== null;
  }

  async function request(url, init) {
    const response = await fetch(url, { cache: 'no-store', ...init });
    if (!response.ok) throw Object.assign(new Error(`HTTP ${response.status}`), { status: response.status });
    return (await response.json()).paused;
  }

  const readPaused = sessionId => request(`${STATE_ROUTE}?sessionId=${encodeURIComponent(sessionId)}`);
  const writePaused = (sessionId, paused) => request(SET_ROUTE, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId, paused }),
  });

  /** The Session's pause state as the host reports it, and a toggle that shows at once. */
  function usePaused(sessionId, running) {
    const [paused, setPaused] = React.useState(false);
    const [denied, setDenied] = React.useState(false);
    const latest = React.useRef(0);

    const track = React.useCallback(async (reply) => {
      const mine = ++latest.current;
      try {
        const value = await reply;
        if (mine === latest.current) setPaused(value);
        return true;
      } catch (error) {
        if (error.status === 403) setDenied(true);
        return mine !== latest.current;
      }
    }, []);

    React.useEffect(() => {
      latest.current += 1;
      setPaused(false);
      if (!running) return undefined;
      const refresh = () => { void track(readPaused(sessionId)); };
      refresh();
      window.addEventListener('focus', refresh);
      return () => window.removeEventListener('focus', refresh);
    }, [sessionId, running, track]);

    const toggle = async () => {
      const next = !paused;
      setPaused(next);
      if (await track(writePaused(sessionId, next))) return;
      setPaused(paused);
      void track(readPaused(sessionId));
    };
    return { paused, denied, toggle };
  }

  function PauseControl({ sessionId, useSession, useAccess, t }) {
    const running = useSession(s => s.running) ?? false;
    const allowed = useAccess('session/cancel') !== false;
    const { paused, denied, toggle } = usePaused(sessionId, running);
    const anchor = React.useRef(null);
    const [host] = React.useState(() => {
      const element = document.createElement('span');
      element.className = 'dsh-pause-host';
      return element;
    });
    const [joined, setJoined] = React.useState(false);

    React.useLayoutEffect(() => {
      const toolbar = toolbarOf(anchor.current);
      if (toolbar === null) return undefined;
      const sync = () => setJoined(place(toolbar, host));
      const observer = new MutationObserver(sync);
      observer.observe(toolbar, { childList: true, subtree: true });
      sync();
      return () => {
        observer.disconnect();
        host.remove();
      };
    }, [host]);

    const visible = running && allowed && !denied && (joined || paused);
    const label = t(paused ? 'resume' : 'pause');
    const button = h(Tooltip, { label, side: 'top', delayMs: 500, portal: true },
      h('button', {
        type: 'button',
        className: 'dsh-pause',
        'aria-label': label,
        onMouseDown: event => event.preventDefault(),
        onClick: () => { void toggle(); },
      }, h('svg', { viewBox: '0 0 16 16', width: 16, height: 16, 'aria-hidden': true, fill: 'currentColor' },
        paused
          ? h('path', { d: 'M4.5 3.6v8.8c0 1 1.1 1.6 1.9 1.1l6.9-4.4c.8-.5.8-1.7 0-2.2L6.4 2.5c-.8-.5-1.9.1-1.9 1.1z' })
          : h('path', { d: 'M4.5 3h1A1.5 1.5 0 0 1 7 4.5v7A1.5 1.5 0 0 1 5.5 13h-1A1.5 1.5 0 0 1 3 11.5v-7A1.5 1.5 0 0 1 4.5 3zm6 0h1A1.5 1.5 0 0 1 13 4.5v7a1.5 1.5 0 0 1-1.5 1.5h-1A1.5 1.5 0 0 1 9 11.5v-7A1.5 1.5 0 0 1 10.5 3z' }))));

    return h(React.Fragment, null,
      h('span', { ref: anchor, hidden: true }),
      createPortal(visible ? button : null, host));
  }

  module.exports = {
    name: 'pause',
    inject: ['slots', 'locale'],
    PauseControl,
    apply(ctx) {
      ctx.effect(() => {
        const style = document.createElement('style');
        style.dataset.plugin = 'dsh-plugin-pause';
        style.textContent = CSS;
        document.head.append(style);
        return () => style.remove();
      }, 'pause: styles');
      ctx.effect(() => ctx.locale.register(NS, DICTS), 'pause: dictionaries');
      const t = ctx.locale.bind(NS);
      ctx.slots.inject(SLOT, () => ctx.slots.register({
        name: SLOT,
        id: 'pause',
        order: 1100,
        inject: () => ({ t }),
      }, PauseControl));
    },
  };
  return module.exports;
} });
