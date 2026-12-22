import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { JSDOM } from 'jsdom';

const dom = new JSDOM('<body><div id="root"></div></body>');
const { window } = dom;
Object.assign(globalThis, {
  window,
  document: window.document,
  MutationObserver: window.MutationObserver,
  IS_REACT_ACT_ENVIRONMENT: true,
});

const require = createRequire(import.meta.url);
const React = require('react');
const { act } = require('react');
const { createRoot } = require('react-dom/client');
const h = React.createElement;

let registration;
window.__ModuleLoader__ = { load: (entry) => { registration = entry; } };
(0, eval)(readFileSync(new URL('../src/client.js', import.meta.url), 'utf8'));
const { PauseControl } = registration.factory(id => (
  id === '@deepseek-ai/dsh-client-ui-primitives' ? { Tooltip: ({ children }) => children } : require(id)));

/** The trailing toolbar as InputBar renders it: one primary button that is Stop or Send. */
function Toolbar({ running, draft }) {
  const stops = running && !draft;
  return h('div', { id: 'toolbar' },
    h('div', null, h('div', { 'data-slot': 'conversation.input.right' }, h(PauseControl, {
      sessionId: 's1',
      useSession: select => select({ running }),
      useAccess: () => true,
      t: key => key,
    }))),
    h('button', { id: 'primary' }, h('svg', null, stops ? h('rect') : h('path'))));
}

function layout() {
  const button = document.querySelector('.dsh-pause');
  if (button === null) return 'none';
  assert.equal(button.parentElement.nextSibling.id, 'primary');
  return `${button.getAttribute('aria-label')}${button.parentElement.hasAttribute('data-joined') ? ' joined' : ''}`;
}

test('Pause joins Stop, turns into Resume, survives a draft, and leaves with the turn', async () => {
  let paused = false;
  let status = 200;
  globalThis.fetch = async (_url, init) => {
    if (init.method === 'POST' && status === 200) paused = JSON.parse(init.body).paused;
    return Response.json({ paused }, { status });
  };
  const root = createRoot(document.getElementById('root'));
  const show = props => act(async () => { root.render(h(Toolbar, props)); });
  const click = () => act(async () => { document.querySelector('.dsh-pause').click(); });

  await show({ running: false });
  assert.equal(layout(), 'none');
  await show({ running: true });
  assert.equal(layout(), 'pause joined');
  await show({ running: true, draft: true });
  assert.equal(layout(), 'none');
  await show({ running: true });

  await click();
  assert.equal(layout(), 'resume joined');
  assert.equal(paused, true);
  await show({ running: true, draft: true });
  assert.equal(layout(), 'resume');
  await show({ running: true });

  status = 500;
  await click();
  assert.equal(layout(), 'resume joined', 'a failed resume keeps showing Resume');
  status = 200;
  await click();
  assert.equal(layout(), 'pause joined');

  await click();
  paused = false;
  await show({ running: false });
  await show({ running: true });
  assert.equal(layout(), 'pause joined', 'the next turn starts unpaused');

  await act(async () => { root.unmount(); });
  assert.equal(document.querySelector('.dsh-pause-host'), null);
});
