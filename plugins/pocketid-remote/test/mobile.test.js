import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { THEME_COLOR_SCRIPT } from '../src/mobile.js';

test('phones get an opaque theme-color ahead of the presenter, even when the body is transparent', () => {
  const dom = new JSDOM('<head><meta name="theme-color" content="rgba(0, 0, 0, 0)"></head><body data-ds-dark-theme></body>', { runScripts: 'outside-only' });
  const { window } = dom;
  window.matchMedia = () => ({ matches: true, addEventListener() {} });
  window.eval(THEME_COLOR_SCRIPT);

  const metas = window.document.querySelectorAll('meta[name="theme-color"]');
  assert.equal(metas.length, 2);
  assert.equal(metas[0].content, 'rgb(21, 21, 23)');
});
