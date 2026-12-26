/**
 * dsh-plugin-undo, browser half.
 *
 * Draws the rewind button directly before Branch in a response's action row,
 * confirms in a dialog, and resyncs any tab whose open Session was unloaded
 * and activated again by the node half.
 *
 * Shipped as-is in the client module system's closure-factory format.
 * @module dsh-plugin-undo/client
 */
window.__ModuleLoader__.load({ id: 'dsh-plugin-undo', factory: (require) => {
  'use strict';
  const module = { exports: {} };
  const React = require('react');
  const { Button, Modal, Tooltip } = require('@deepseek-ai/dsh-client-ui-primitives');
  const h = React.createElement;

  const NS = 'undo';
  const ACTIONS = 'conversation.chat.assistant-actions';
  // Page-relative, so a path-prefixed deployment still works.
  const PREVIEW_ROUTE = 'api/dsh-undo.preview';
  const REWIND_ROUTE = 'api/dsh-undo.rewind';

  const DICTS = {
    en: {
      action: 'Rewind to here',
      title: 'Rewind to this response?',
      'turns.one': 'The turn after it will be permanently deleted. Files it changed will not be reverted.',
      'turns.other': 'The {count} turns after it will be permanently deleted. Files they changed will not be reverted.',
      'terminals.one': 'The open terminal in this conversation will close.',
      'terminals.other': 'The {count} open terminals in this conversation will close.',
      'busy.turn': 'Stop the current response before rewinding.',
      'busy.other': 'Stop the running background work before rewinding.',
      cancel: 'Cancel',
      confirm: 'Rewind',
      rewinding: 'Rewinding…',
      close: 'Close',
    },
    zh: {
      action: '回退到此处',
      title: '回退到此回复？',
      'turns.one': '其后的 1 轮对话将被永久删除，所修改的文件不会还原。',
      'turns.other': '其后的 {count} 轮对话将被永久删除，所修改的文件不会还原。',
      'terminals.one': '此对话中打开的终端将被关闭。',
      'terminals.other': '此对话中打开的 {count} 个终端将被关闭。',
      'busy.turn': '请先停止当前回复再回退。',
      'busy.other': '请先停止正在运行的后台任务再回退。',
      cancel: '取消',
      confirm: '回退',
      rewinding: '正在回退…',
      close: '关闭',
    },
  };

  // Sizes and colors match the host's own buttons in this row.
  const CSS = `
.dsh-undo-action {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: calc(28px + var(--dsh-content-font-delta, 0px));
  height: calc(28px + var(--dsh-content-font-delta, 0px));
  padding: 6px;
  border: none;
  border-radius: var(--dsw-radius-sm);
  background: transparent;
  color: var(--dsw-alias-label-tertiary);
  cursor: pointer;
}
.dsh-undo-action svg {
  width: calc(17px + var(--dsh-content-font-delta, 0px));
  height: calc(17px + var(--dsh-content-font-delta, 0px));
}
@media (hover: hover) {
  .dsh-undo-action:hover { background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-secondary); }
}
.dsh-undo-copy { display: flex; flex-direction: column; gap: 8px; font-size: 14px; line-height: 22px; color: var(--dsw-alias-label-secondary); }
.dsh-undo-copy p { margin: 0; }
.dsh-undo-copy [role="alert"] { color: var(--dsw-alias-state-error-primary); overflow-wrap: anywhere; }
button.dsh-undo-confirm:not(:disabled), button.dsh-undo-confirm:not(:disabled):hover {
  background: var(--dsw-alias-state-error-primary);
  color: var(--dsw-alias-label-on-color);
}
`;

  function createStore(initial) {
    let value = initial;
    const listeners = new Set();
    return {
      get: () => value,
      set(next) {
        value = next;
        for (const listener of listeners) listener();
      },
      subscribe(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    };
  }

  async function post(route, body) {
    const response = await fetch(route, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.message ?? `HTTP ${response.status}`);
    return payload;
  }

  const messageOf = error => (error instanceof Error ? error.message : String(error));

  function RewindAction({ messageId, sessionId, useAccess, useChat, useSession, request, t }) {
    // The routes admit only the owner, and this is an owner-only Session endpoint.
    const allowed = useAccess('session/updateQueue');
    const ordinary = useSession(s => s.subagent === null);
    const hasLaterTurn = useChat(({ timeline }) => {
      const latest = timeline.turns.get(timeline.turnOrder.at(-1));
      return latest?.data.get('turn-tail')?.closing?.finalNode.messageId !== messageId;
    });
    if (!allowed || !ordinary || !hasLaterTurn) return null;
    return h(Tooltip, { label: t('action'), side: 'bottom' },
      h('button', {
        type: 'button',
        className: 'dsh-undo-action',
        'aria-label': t('action'),
        onClick: () => request({ sessionId, messageId }),
      }, h('svg', {
        viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true,
      }, h('path', { d: 'M5.75 2.75 2.5 6l3.25 3.25M2.75 6h6.5a3.75 3.75 0 0 1 0 7.5H6' }))));
  }

  function RewindDialog({ store, t }) {
    const target = React.useSyncExternalStore(store.subscribe, store.get);
    return target === null ? null : h(RewindForm, { key: target.messageId, target, close: () => store.set(null), t });
  }

  function RewindForm({ target, close, t }) {
    const [preview, setPreview] = React.useState(null);
    const [error, setError] = React.useState(null);
    const [rewinding, setRewinding] = React.useState(false);

    React.useEffect(() => {
      let current = true;
      post(PREVIEW_ROUTE, target).then(
        (value) => { if (current) setPreview(value); },
        (reason) => { if (current) setError(messageOf(reason)); },
      );
      return () => { current = false; };
    }, [target]);

    const cancel = () => { if (!rewinding) close(); };
    const confirm = async () => {
      setRewinding(true);
      setError(null);
      try {
        await post(REWIND_ROUTE, target);
        close();
      } catch (reason) {
        setRewinding(false);
        setError(messageOf(reason));
      }
    };
    const counted = (key, count) => h('p', null, t(`${key}.${count === 1 ? 'one' : 'other'}`, { count: String(count) }));
    const busy = preview !== null && preview.busy.length > 0;

    return h(Modal, {
      open: true,
      onClose: cancel,
      title: t('title'),
      closeLabel: t('close'),
      footer: h(React.Fragment, null,
        h(Button, { variant: 'outline', disabled: rewinding, 'data-modal-autofocus': true, onClick: cancel }, t('cancel')),
        h(Button, {
          variant: 'primary',
          className: 'dsh-undo-confirm',
          disabled: rewinding || preview === null || busy,
          onClick: confirm,
        }, t(rewinding ? 'rewinding' : 'confirm'))),
    }, h('div', { className: 'dsh-undo-copy' },
      preview !== null && counted('turns', preview.turns),
      preview !== null && preview.terminals > 0 && counted('terminals', preview.terminals),
      busy && h('p', { role: 'alert' }, t(preview.busy.includes('turn') ? 'busy.turn' : 'busy.other')),
      error !== null && h('p', { role: 'alert' }, error)));
  }

  /**
   * Bring an open Session back after the Host unloaded and reactivated it. The
   * client keeps such a Session marked removed, with projection values and a
   * stream cursor from the longer log, and offers no public reset.
   */
  function revive(ctx, summary) {
    const session = ctx.sessions.binding(summary.sessionId)?.session;
    if (session === undefined || !session.getSnapshot().removed) return;
    const { manager } = ctx.sessions;
    if (!(manager?.projectionStores instanceof Map) || typeof manager.applyListBlock !== 'function'
      || typeof session.projections.clear !== 'function' || typeof session.resync !== 'function' || session.removed !== true) {
      window.location.reload();
      return;
    }
    // Removal detached the store this Session still reads from the one that receives updates.
    session.projections.clear();
    manager.projectionStores.set(summary.sessionId, session.projections);
    if (summary.projections !== undefined) manager.applyListBlock(summary.sessionId, summary.projections);
    session.removed = false;
    session.resync().catch((error) => { console.error('[undo] resync failed:', error); });
  }

  module.exports = {
    name: 'undo',
    inject: ['slots', 'locale', 'sessions', 'remote'],
    apply(ctx) {
      ctx.effect(() => {
        const style = document.createElement('style');
        style.dataset.plugin = 'dsh-plugin-undo';
        style.textContent = CSS;
        document.head.append(style);
        return () => style.remove();
      }, 'undo: styles');
      ctx.effect(() => ctx.locale.register(NS, DICTS), 'undo: dictionaries');
      const t = ctx.locale.bind(NS);
      const store = createStore(null);

      ctx.remote.$on('api-session/added', (summary) => { revive(ctx, summary); });

      ctx.slots.inject(ACTIONS, () => ctx.slots.register({
        name: ACTIONS,
        id: 'undo',
        // Branch follows this slot, so the last entry sits beside it.
        order: 10_000,
        inject: () => ({ request: store.set, t }),
      }, RewindAction));
      ctx.slots.inject('shell.overlay', () => ctx.slots.register({
        name: 'shell.overlay',
        id: 'undo.dialog',
        inject: () => ({ store, t }),
      }, RewindDialog));
    },
  };
  return module.exports;
} });
