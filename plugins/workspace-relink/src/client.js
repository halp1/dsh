/**
 * dsh-plugin-workspace-relink, browser half.
 *
 * Adds "Change folder…" to the Workspace row menu. Choosing it opens the
 * Host's folder chooser, previews what moves, and confirms in a dialog; the
 * node half then relinks the Workspace and its Sessions.
 *
 * Shipped as-is in the client module system's closure-factory format.
 * @module dsh-plugin-workspace-relink/client
 */
window.__ModuleLoader__.load({ id: 'dsh-plugin-workspace-relink', factory: (require) => {
  'use strict';
  const module = { exports: {} };
  const React = require('react');
  const { Button, Input, Modal, IconFolderOpenOutlineRegular } = require('@deepseek-ai/dsh-client-ui-primitives');
  const h = React.createElement;

  const NS = 'workspace-relink';
  const PREVIEW_ROUTE = 'workspace-relink/preview';
  const RELINK_ROUTE = 'workspace-relink/relink';
  const ICON_KEY = 'workspace-relink.folder';

  const DICTS = {
    en: {
      menu: 'Change folder…',
      title: 'Change workspace folder',
      folder: 'New folder',
      choose: 'Choose…',
      sessions: '{count} sessions move with it',
      session: '1 session moves with it',
      merge: '"{name}" already uses this folder. The sessions join it and this workspace is removed.',
      busy: 'Stop the running work in {count} session(s) before moving.',
      stillThere: 'The old folder still exists. Only DSH records move; files on disk stay where they are.',
      cancel: 'Cancel',
      confirm: 'Move',
      moving: 'Moving…',
      close: 'Close',
      done: 'Workspace now uses {path}',
      pickFailed: 'Folder chooser unavailable. Type the path instead.',
    },
    zh: {
      menu: '更改文件夹…',
      title: '更改工作区文件夹',
      folder: '新文件夹',
      choose: '选择…',
      sessions: '{count} 个会话随之迁移',
      session: '1 个会话随之迁移',
      merge: '“{name}”已使用此文件夹。会话将并入该工作区，当前工作区将被移除。',
      busy: '请先停止 {count} 个会话中正在运行的任务。',
      stillThere: '旧文件夹仍然存在。只迁移 DSH 记录，磁盘上的文件不变。',
      cancel: '取消',
      confirm: '迁移',
      moving: '正在迁移…',
      close: '关闭',
      done: '工作区现在使用 {path}',
      pickFailed: '无法打开文件夹选择器，请直接输入路径。',
    },
  };

  /** One observable value for React's useSyncExternalStore. */
  function createStore(initial) {
    let value = initial;
    const listeners = new Set();
    return {
      get: () => value,
      set(next) {
        value = typeof next === 'function' ? next(value) : next;
        for (const listener of listeners) listener();
      },
      subscribe(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    };
  }

  async function post(route, body, signal) {
    const response = await fetch(route, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(body),
      signal,
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.message ?? `request failed (${response.status})`);
    return payload;
  }

  function RelinkDialog({ store, pick, notify, t }) {
    const state = React.useSyncExternalStore(store.subscribe, store.get);
    const [draft, setDraft] = React.useState('');
    const [preview, setPreview] = React.useState(null);
    const [error, setError] = React.useState(null);
    const [moving, setMoving] = React.useState(false);
    const target = state?.target;

    React.useEffect(() => {
      setDraft(state?.path ?? '');
      setPreview(null);
      setError(state?.error ?? null);
      setMoving(false);
    }, [state]);

    React.useEffect(() => {
      if (target === undefined || draft.trim() === '') return undefined;
      const abort = new AbortController();
      const timer = setTimeout(() => {
        post(PREVIEW_ROUTE, { workspaceId: target.workspaceId, path: draft.trim() }, abort.signal).then(
          (next) => { setPreview(next); setError(null); },
          (reason) => {
            if (abort.signal.aborted) return;
            setPreview(null);
            setError(reason instanceof Error ? reason.message : String(reason));
          },
        );
      }, 250);
      return () => { clearTimeout(timer); abort.abort(); };
    }, [target, draft]);

    if (state === null) return null;
    const close = () => { if (!moving) store.set(null); };
    const choose = async () => {
      try {
        const path = await pick();
        if (path !== null) setDraft(path);
      } catch {
        setError(t('pickFailed'));
      }
    };
    const confirm = async () => {
      if (preview === null) return;
      setMoving(true);
      setError(null);
      try {
        const result = await post(RELINK_ROUTE, { workspaceId: target.workspaceId, path: preview.path });
        store.set(null);
        notify(t('done', { path: result.path }));
      } catch (reason) {
        setMoving(false);
        setError(reason instanceof Error ? reason.message : String(reason));
      }
    };

    const notes = [];
    if (preview !== null) {
      notes.push(h('div', { key: 'count' }, preview.sessions === 1 ? t('session') : t('sessions', { count: String(preview.sessions) })));
      if (preview.merge !== null) notes.push(h('div', { key: 'merge' }, t('merge', { name: preview.merge.title })));
      if (preview.oldFolderExists) notes.push(h('div', { key: 'old', style: { color: 'var(--dsh-text-secondary, inherit)' } }, t('stillThere')));
      if (preview.busy > 0) notes.push(h('div', { key: 'busy', role: 'alert', style: { color: 'var(--dsh-danger, #d14343)' } }, t('busy', { count: String(preview.busy) })));
    }

    return h(Modal, {
      open: true,
      onClose: close,
      closeLabel: t('close'),
      title: t('title'),
      description: target.displayTitle,
      footer: h(React.Fragment, null,
        h(Button, { variant: 'outline', disabled: moving, onClick: close }, t('cancel')),
        h(Button, {
          variant: 'primary',
          disabled: moving || preview === null || preview.busy > 0,
          onClick: confirm,
        }, moving ? t('moving') : t('confirm')),
      ),
    },
    h('div', { style: { display: 'flex', flexDirection: 'column', gap: 10 } },
      h('div', { style: { display: 'flex', gap: 8 } },
        h(Input, {
          value: draft,
          'aria-label': t('folder'),
          placeholder: target.path,
          spellCheck: false,
          disabled: moving,
          style: { flex: 1 },
          onChange: (event) => { setDraft(event.target.value); },
          onKeyDown: (event) => { if (event.key === 'Enter') { event.preventDefault(); void confirm(); } },
        }),
        h(Button, { variant: 'outline', disabled: moving, onClick: choose }, t('choose')),
      ),
      notes.length > 0 ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 } }, notes) : null,
      error !== null ? h('div', { role: 'alert', style: { color: 'var(--dsh-danger, #d14343)', fontSize: 13 } }, error) : null,
    ));
  }

  module.exports = {
    name: 'workspace-relink',
    inject: ['contextMenus', 'slots', 'locale', 'uiWorkspace'],
    apply(ctx) {
      ctx.effect(() => ctx.locale.register(NS, DICTS), 'workspace-relink: dictionaries');
      const t = ctx.locale.bind(NS);
      const store = createStore(null);
      const pick = () => ctx.uiWorkspace.pickDirectory();
      const notify = text => ctx.contextMenus.notify(text, true);

      ctx.slots.inject('contextMenu.icon', () => ctx.slots.register({ name: 'contextMenu.icon', key: ICON_KEY }, IconFolderOpenOutlineRegular));
      ctx.slots.inject('shell.overlay', () => ctx.slots.register({
        name: 'shell.overlay',
        id: 'workspace-relink.dialog',
        inject: () => ({ store, pick, notify, t }),
      }, RelinkDialog));

      ctx.effect(() => ctx.contextMenus.register({
        id: 'workspace-relink.change-folder',
        target: 'workspace',
        order: 150,
        resolve: target => [{
          id: 'change-folder',
          label: t('menu'),
          icon: { key: ICON_KEY },
          run: async () => {
            let path = null;
            let error = null;
            try {
              path = await pick();
              if (path === null) return;
            } catch {
              error = t('pickFailed');
            }
            store.set({ target, path, error });
          },
        }],
      }), 'workspace-relink: menu action');
    },
  };
  return module.exports;
} });
