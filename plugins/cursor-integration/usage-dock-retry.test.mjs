import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { selectDockQuotas } from './src/usage/dock-model.js';

test('built client Dock shows one credit percent for the model category, falls back to on-demand at 100%, and sits left of context', async t => {
  const code = await readFile(new URL('./src/client.js', import.meta.url), 'utf8');
  let loaded;
  const h = (type, props, ...rawChildren) => {
    const flat = rawChildren.flat(Infinity).filter(c => c != null && c !== false && c !== true);
    const childProp = rawChildren.length === 1 ? rawChildren[0] : rawChildren.length > 1 ? flat : undefined;
    return { type, props: { ...(props ?? {}), ...(childProp !== undefined ? { children: childProp } : {}) }, children: flat };
  };
  let states = [];
  let stateIndex = 0;
  let effectDeps = [];
  let effectIndex = 0;
  const unsubs = [];
  t.after(() => { unsubs.forEach(fn => fn()); });
  let subscribed = false;
  const fakeReact = {
    createElement: h,
    Fragment: Symbol('Fragment'),
    useState: init => {
      const idx = stateIndex++;
      if (!(idx in states)) states[idx] = typeof init === 'function' ? init() : init;
      return [states[idx], v => { states[idx] = typeof v === 'function' ? v(states[idx]) : v; }];
    },
    useRef: init => ({ current: init }),
    useEffect: (fn, deps) => {
      const idx = effectIndex++;
      const prev = effectDeps[idx];
      const changed = !prev || !deps || deps.length !== prev.length || deps.some((d, i) => !Object.is(d, prev[i]));
      if (changed) {
        effectDeps[idx] = deps;
        fn();
      }
    },
    useSyncExternalStore: (sub, snap) => {
      if (!subscribed) { subscribed = true; unsubs.push(sub(() => {})); }
      return snap();
    },
  };
  const fakePrimitives = {
    Menu: () => null,
    IconChevronDownOutlineRegular: () => null,
  };
  const timers = new Set();
  const sandbox = {
    setInterval: (fn, ms) => { const id = setInterval(fn, ms); id.unref?.(); timers.add(id); return id; },
    clearInterval: id => { timers.delete(id); clearInterval(id); },
    setTimeout: (fn, ms) => { const id = setTimeout(fn, ms); id.unref?.(); timers.add(id); return id; },
    clearTimeout: id => { timers.delete(id); clearTimeout(id); },
    window: {
      __ModuleLoader__: {
        load(entry) { loaded = entry; },
      },
    },
  };
  t.after(() => { for (const id of timers) { clearInterval(id); clearTimeout(id); } });
  vm.runInNewContext(code, sandbox);
  const exportsObj = loaded.factory(id => (id === 'react' ? fakeReact : fakePrimitives));

  let dockComponent;
  let meters = [
    { key: 'auto', percent: 6.3, remaining: 93.7, unit: 'percent' },
    { key: 'api', percent: 83, remaining: 17, unit: 'percent' },
    { key: 'onDemand', percent: 12.5, used: 2.5, limit: 20, remaining: 17.5, unit: 'usd' },
  ];
  const ctx = {
    effect: () => () => {},
    get: () => undefined,
    remote: {
      $mount: async () => {},
      cursorIntegrationUsage: {
        getSnapshot: async () => ({ ok: true, value: { active: { id: 'k1', label: 'WYA' }, keys: [], totals: [], local: {}, pool: { cycle: { elapsed: 1, days: 30, percent: 3 } } } }),
        getDisplayState: async () => ({ ok: true, value: { sessionId: 'sess-1', fallback: 'k1', keys: [{ id: 'k1', label: 'WYA', account: { data: { meters, periodEnd: '2026-12-23T00:00:00.000Z' } } }] } }),
      },
    },
    slots: {
      inject: (_slot, fn) => { fn(); return () => {}; },
      register: (meta, comp) => {
        if (meta.name === 'conversation.composer.dock' && meta.id === 'cursor-integration-usage') dockComponent = comp;
        return () => {};
      },
    },
    inject: (_deps, fn) => { fn({ ...ctx, remote: { cursorIntegrationUsage: ctx.remote.cursorIntegrationUsage } }); },
  };

  await exportsObj.apply(ctx);
  assert.equal(typeof dockComponent, 'function');

  const expand = node => {
    if (node == null || typeof node === 'boolean' || typeof node !== 'object') return node;
    if (Array.isArray(node)) return node.map(expand);
    if (typeof node.type === 'function') return expand(node.type(node.props));
    return { ...node, children: Array.isArray(node.children) ? node.children.map(expand) : node.children };
  };
  const barText = (node, out = []) => {
    if (node == null || typeof node === 'boolean') return out;
    if (typeof node === 'string' || typeof node === 'number') { out.push(String(node)); return out; }
    if (Array.isArray(node)) { node.forEach(c => barText(c, out)); return out; }
    if (node.type === 'style' || node.props?.className === 'ci-popup-panel') return out;
    if (Array.isArray(node.children)) node.children.forEach(c => barText(c, out));
    return out;
  };
  const findNodes = (node, pred, out = []) => {
    if (!node || typeof node !== 'object') return out;
    if (Array.isArray(node)) { node.forEach(c => findNodes(c, pred, out)); return out; }
    if (pred(node)) out.push(node);
    if (Array.isArray(node.children)) node.children.forEach(c => findNodes(c, pred, out));
    return out;
  };
  const renderDock = overrides => {
    stateIndex = 0;
    effectIndex = 0;
    return expand(dockComponent({
      sessionId: 'sess-1',
      useSession: sel => sel({ running: false, ...overrides?.session }),
      useInput: sel => sel({ model: 'gemini-4-neon', ...overrides?.input }),
      useProjection: key => ({
        cursorContextRoute: { provider: 'cursor', model: 'gemini-4-neon', contextWindow: 1000000 },
        contextBreakdown: { systemTokens: 10000, toolsTokens: 20000, messageTokens: 203000 },
        ...overrides?.projections,
      })[key],
    }));
  };
  const refresh = async overrides => { renderDock(overrides); await new Promise(r => setImmediate(r)); return renderDock(overrides); };

  const loading = renderDock();
  assert.equal(findNodes(loading, n => n.props?.className === 'cu-credit').length, 0, 'no pill before account data arrives');

  const idle = await refresh();
  const text = barText(idle).join(' ');
  assert.match(text, /External models 83%/);
  assert.doesNotMatch(text, /Cursor models|On-demand|WYA|Checkpoint|Compaction|Retry/);
  assert.ok(text.indexOf('83%') < text.indexOf('23%'), 'credit pill sits left of the context pill');
  const pill = findNodes(idle, n => n.props?.className === 'cu-credit')[0];
  assert.match(pill.props.title, /Cursor models: 6\.3% used/);
  assert.match(pill.props.title, /On-demand: 12\.5% used/);

  assert.match(barText(renderDock({ input: { model: 'composer-2' } })).join(' '), /Cursor models 6\.3%/);

  meters = meters.map(m => m.key === 'api' ? { ...m, percent: 100, remaining: 0 } : m);
  const exhausted = await refresh();
  assert.match(barText(exhausted).join(' '), /On-demand 12\.5%/);

  const credit = tree => findNodes(tree, n => n.props?.className === 'cu-credit').length;
  const other = await refresh({ projections: { cursorContextRoute: { provider: 'openai', model: 'gpt-5' } }, input: { model: 'gpt-5' } });
  assert.equal(findNodes(other, n => n.props?.className === 'dcp-cursor-context').length, 0, 'context pill only for Cursor routes');
  assert.equal(credit(other), 0, 'no credit pill when the last request used another provider');

  const switchedAway = await refresh({ projections: { modelSelection: { next: { provider: 'claude', model: 'claude-opus-5-5' } } }, input: { model: 'claude-opus-5-5' } });
  assert.equal(credit(switchedAway), 0, 'no credit pill once the session selects a non-Cursor model');

  const runningElsewhere = await refresh({ session: { running: true }, projections: { cursorContextRoute: { provider: 'claude', model: 'claude-opus-5-5' }, modelSelection: { next: { provider: 'cursor', model: 'gemini-4-neon' } } } });
  assert.equal(credit(runningElsewhere), 0, 'a running non-Cursor request wins over the queued selection');

  const switchedBack = await refresh({ projections: { cursorContextRoute: { provider: 'claude', model: 'claude-opus-5-5' }, modelSelection: { next: { provider: 'cursor', model: 'gemini-4-neon' } } } });
  assert.equal(credit(switchedBack), 1, 'selecting a Cursor model shows the pill before its first request');
});

test('selectDockQuotas shows only selected category and switches to onDemand strictly at 100%', () => {
  const meters = [
    { key: 'auto', percent: 12 },
    { key: 'api', percent: 95 },
    { key: 'onDemand', percent: 25 },
  ];
  assert.deepEqual(
    (() => { const q = selectDockQuotas(meters, 'auto'); return { pk: q.primaryKey, ak: q.activeKey, ex: q.primaryExhausted, pct: q.active?.percent }; })(),
    { pk: 'auto', ak: 'auto', ex: false, pct: 12 },
  );
  assert.deepEqual(
    (() => { const q = selectDockQuotas(meters, 'composer-2'); return { pk: q.primaryKey, ak: q.activeKey, ex: q.primaryExhausted, pct: q.active?.percent }; })(),
    { pk: 'auto', ak: 'auto', ex: false, pct: 12 },
  );
  assert.deepEqual(
    (() => { const q = selectDockQuotas(meters, 'gemini-4-neon'); return { pk: 'api', ak: q.activeKey, ex: q.primaryExhausted, pct: q.active?.percent }; })(),
    { pk: 'api', ak: 'api', ex: false, pct: 95 },
  );

  // At 100% on api: gemini-4-neon switches to onDemand, composer-2 stays on auto (12%)
  const apiExhausted = [
    { key: 'auto', percent: 12 },
    { key: 'api', percent: 100 },
    { key: 'onDemand', percent: 25 },
  ];
  assert.equal(selectDockQuotas(apiExhausted, 'gemini-4-neon').activeKey, 'onDemand');
  assert.equal(selectDockQuotas(apiExhausted, 'gemini-4-neon').primaryExhausted, true);
  assert.equal(selectDockQuotas(apiExhausted, 'composer-2').activeKey, 'auto');
  assert.equal(selectDockQuotas(apiExhausted, 'composer-2').primaryExhausted, false);

  // At 100% on auto: composer-2 switches to onDemand
  const autoExhausted = [
    { key: 'auto', percent: 100 },
    { key: 'api', percent: 5 },
    { key: 'onDemand', percent: 0 },
  ];
  assert.equal(selectDockQuotas(autoExhausted, 'composer-2').activeKey, 'onDemand');
  assert.equal(selectDockQuotas(autoExhausted, 'composer-2').primaryExhausted, true);
});

test('built settings Panel displays cached per-account quotas from data.keys without clicking refreshAll', async t => {
  const code = await readFile(new URL('./src/client.js', import.meta.url), 'utf8');
  let loaded;
  const h = (type, props, ...rawChildren) => {
    const flat = rawChildren.flat(Infinity).filter(c => c != null && c !== false && c !== true);
    const childProp = rawChildren.length === 1 ? rawChildren[0] : rawChildren.length > 1 ? flat : undefined;
    return { type, props: { ...(props ?? {}), ...(childProp !== undefined ? { children: childProp } : {}) }, children: flat };
  };
  let states = [];
  let stateIndex = 0;
  let effectDeps = [];
  let effectIndex = 0;
  const unsubs = [];
  t.after(() => { unsubs.forEach(fn => fn()); });
  let subscribed = false;
  const fakeReact = {
    createElement: h,
    Fragment: Symbol('Fragment'),
    useState: init => {
      const idx = stateIndex++;
      if (!(idx in states)) states[idx] = typeof init === 'function' ? init() : init;
      return [states[idx], v => { states[idx] = typeof v === 'function' ? v(states[idx]) : v; }];
    },
    useRef: init => ({ current: init }),
    useEffect: (fn, deps) => {
      const idx = effectIndex++;
      const prev = effectDeps[idx];
      const changed = !prev || !deps || deps.length !== prev.length || deps.some((d, i) => !Object.is(d, prev[i]));
      if (changed) {
        effectDeps[idx] = deps;
        fn();
      }
    },
    useSyncExternalStore: (sub, snap) => {
      if (!subscribed) { subscribed = true; unsubs.push(sub(() => {})); }
      return snap();
    },
  };
  const fakePrimitives = {
    Menu: () => null,
    IconChevronDownOutlineRegular: () => null,
  };
  const timers = new Set();
  const sandbox = {
    setInterval: (fn, ms) => { const id = setInterval(fn, ms); id.unref?.(); timers.add(id); return id; },
    clearInterval: id => { timers.delete(id); clearInterval(id); },
    setTimeout: (fn, ms) => { const id = setTimeout(fn, ms); id.unref?.(); timers.add(id); return id; },
    clearTimeout: id => { timers.delete(id); clearTimeout(id); },
    window: { __ModuleLoader__: { load(entry) { loaded = entry; } } },
  };
  t.after(() => { for (const id of timers) { clearInterval(id); clearTimeout(id); } });
  vm.runInNewContext(code, sandbox);
  const exportsObj = loaded.factory(id => (id === 'react' ? fakeReact : fakePrimitives));

  let panelComponent;
  const cachedKeys = [
    {
      id: 'k1',
      label: 'WYA',
      keyHint: 'Cached',
      account: {
        status: 'ready',
        fetchedAt: 1732622400000,
        data: {
          membership: 'pro',
          periodStart: '2026-11-23T00:00:00.000Z',
          periodEnd: '2026-12-23T00:00:00.000Z',
          meters: [
            { key: 'auto', percent: 11, remaining: 89, unit: 'percent' },
            { key: 'api', percent: 45, remaining: 55, unit: 'percent' },
            { key: 'onDemand', percent: 25, used: 5, limit: 20, remaining: 15, unit: 'usd' },
          ],
        },
      },
    },
    {
      id: 'k2',
      label: 'YYJ',
      keyHint: 'Cached',
      account: {
        status: 'ready',
        fetchedAt: 1732622400000,
        data: {
          membership: 'pro',
          periodStart: '2026-11-23T00:00:00.000Z',
          periodEnd: '2026-12-23T00:00:00.000Z',
          meters: [
            { key: 'auto', percent: 3, remaining: 97, unit: 'percent' },
            { key: 'api', percent: 72, remaining: 28, unit: 'percent' },
            { key: 'onDemand', percent: 0, used: 0, limit: 20, remaining: 20, unit: 'usd' },
          ],
        },
      },
    },
  ];
  const ctx = {
    effect: () => () => {},
    get: () => undefined,
    remote: {
      $mount: async () => {},
      cursorIntegrationUsage: {
        getSnapshot: async () => ({
          ok: true,
          value: {
            active: cachedKeys[0],
            account: cachedKeys[0].account,
            keys: cachedKeys,
            totals: [],
            local: {},
            pool: { manual: false, cycle: { elapsed: 4, days: 30, percent: 13.3 }, refreshMinutes: 5 },
          },
        }),
        getRouteChecks: async () => ({ ok: true, value: { running: false, rows: [] } }),
      },
    },
    slots: {
      inject: (_slot, fn) => { fn(); return () => {}; },
      register: (meta, comp) => {
        if (meta.name === 'settings.section' && meta.id === 'cursor-integration-usage') panelComponent = comp;
        return () => {};
      },
    },
    inject: (_deps, fn) => {
      fn({
        ...ctx,
        remote: { cursorIntegrationUsage: ctx.remote.cursorIntegrationUsage },
      });
    },
  };

  await exportsObj.apply(ctx);
  assert.equal(typeof panelComponent, 'function');

  function expand(node) {
    if (node == null || typeof node === 'boolean' || typeof node !== 'object') return node;
    if (Array.isArray(node)) return node.map(expand);
    if (typeof node.type === 'function') return expand(node.type(node.props));
    return { ...node, children: Array.isArray(node.children) ? node.children.map(expand) : node.children };
  }
  function collectText(node, out = []) {
    if (node == null || typeof node === 'boolean') return out;
    if (typeof node === 'string' || typeof node === 'number') { out.push(String(node)); return out; }
    if (Array.isArray(node)) { node.forEach(c => collectText(c, out)); return out; }
    if (node.type === 'style') return out;
    if (Array.isArray(node.children)) node.children.forEach(c => collectText(c, out));
    return out;
  }

  const renderPanel = () => {
    stateIndex = 0;
    effectIndex = 0;
    return expand(panelComponent());
  };

  renderPanel();
  await new Promise(r => setImmediate(r));
  const tree = renderPanel();
  const text = collectText(tree).join(' ');
  assert.match(text, /WYA/);
  assert.match(text, /YYJ/);
  assert.match(text, /45%/);
  assert.match(text, /72%/);
  assert.match(text, /25%/);
  assert.doesNotMatch(text, /No cached key usage yet/);
});
