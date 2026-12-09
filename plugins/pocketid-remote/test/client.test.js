import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { JSDOM } from 'jsdom';

const SOURCE = readFileSync(new URL('../src/client.js', import.meta.url), 'utf8');

function loadClient(window) {
  let registration;
  window.__ModuleLoader__ = { load: (r) => { registration = r; } };
  vm.runInContext(SOURCE, vm.createContext(window));
  assert.equal(registration.id, 'dsh-plugin-pocketid-remote');
  return registration.factory(() => { throw new Error('no platform modules'); });
}

test('drawer swipes open from the edge and close anywhere, and ignore everything else', () => {
  const dom = new JSDOM('<div id="frame" data-sidebar-drawer data-sidebar-collapsed><pre id="code"></pre><p id="text"></p></div>');
  const { window } = dom;
  const doc = window.document;
  const frame = doc.getElementById('frame');
  const code = doc.getElementById('code');
  Object.defineProperty(code, 'scrollWidth', { value: 900 });
  Object.defineProperty(code, 'clientWidth', { value: 300 });
  code.style.overflowX = 'auto';

  const client = loadClient(window);
  let toggles = 0;
  client.installSwipe(doc, () => {
    toggles += 1;
    frame.toggleAttribute('data-sidebar-collapsed');
  });

  const swipe = (target, [x0, y0], [x1, y1]) => {
    const point = (x, y) => ({ clientX: x, clientY: y, identifier: 0, target });
    target.dispatchEvent(new window.TouchEvent('touchstart', { bubbles: true, touches: [point(x0, y0)] }));
    target.dispatchEvent(new window.TouchEvent('touchend', { bubbles: true, touches: [], changedTouches: [point(x1, y1)] }));
  };
  const text = doc.getElementById('text');

  const cases = [
    ['mid-screen right swipe while closed', text, [120, 400], [300, 400], 0],
    ['mostly vertical swipe from the edge', text, [10, 300], [80, 500], 0],
    ['short edge swipe', text, [10, 400], [50, 400], 0],
    ['right swipe from the edge opens', text, [10, 400], [200, 410], 1],
    ['right swipe while open does nothing', text, [10, 400], [200, 410], 0],
    ['left swipe inside a scrollable code block is left to it', code, [250, 400], [60, 400], 0],
    ['left swipe while open closes', text, [250, 400], [60, 390], 1],
  ];
  for (const [label, target, from, to, expected] of cases) {
    const before = toggles;
    swipe(target, from, to);
    assert.equal(toggles - before, expected, label);
  }

  frame.removeAttribute('data-sidebar-drawer');
  frame.setAttribute('data-sidebar-collapsed', '');
  swipe(text, [10, 400], [200, 400]);
  assert.equal(toggles, 2, 'wide layouts without the drawer are left alone');
});
