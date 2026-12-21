import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

function loadClient(flag = true) {
  let registration;
  const window = { __ModuleLoader__: { load: (r) => { registration = r; } } };
  const sandbox = { window, globalThis: { __dshUiPatches: { sortSettingsSections: flag } }, Symbol };
  vm.runInNewContext(readFileSync(new URL('../src/client.js', import.meta.url), 'utf8'), sandbox);
  return registration.factory();
}

const entry = (id, order, label) => ({ component: null, options: { id, order, label } });

function fakeRegistry(stored) {
  return {
    entries(key) { return key === 'settings.section' ? stored : [entry('x', 5, 'x')]; },
  };
}

test('built-in sections keep their place and every other section sorts by label after them', () => {
  const { install } = loadClient();
  let lang = 'en';
  const stored = [
    entry('subscriptions', 90, 'Subscriptions'),
    entry('general', 0, 'General'),
    entry('agy-link', 20, () => (lang === 'en' ? 'Antigravity' : 'Zebra')),
    entry('models', 10, 'Models'),
    entry('background', 50, 'background'),
    entry('broken', 1, () => { throw new Error('label crash'); }),
    entry('agent-presets', 20, 'Agent presets'),
    entry('plugins', 15, 'Plugins'),
    entry('account', -10, 'Account'),
  ];
  const registry = fakeRegistry(stored);
  const restore = install(registry);

  const nav = () => registry.entries('settings.section')
    .map((e) => ({ id: e.options.id, order: e.options.order }))
    .sort((a, b) => a.order - b.order)
    .map((e) => e.id);

  assert.deepEqual(nav(), ['account', 'general', 'models', 'plugins', 'agent-presets', 'broken', 'agy-link', 'background', 'subscriptions']);
  lang = 'other';
  assert.deepEqual(nav().slice(5), ['broken', 'background', 'subscriptions', 'agy-link']);
  assert.equal(stored[0].options.order, 90, 'stored entries are never mutated');
  assert.equal(registry.entries('other')[0].options.order, 5, 'other slots pass through');

  restore();
  assert.equal(registry.entries('settings.section'), stored);
});

test('the client does nothing unless the host enabled the patch', () => {
  const { apply } = loadClient(false);
  let effects = 0;
  apply({ slots: fakeRegistry([]), effect: () => { effects++; } });
  assert.equal(effects, 0);
});
