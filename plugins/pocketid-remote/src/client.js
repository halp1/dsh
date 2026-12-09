/**
 * dsh-plugin-pocketid-remote, browser half: swipe gestures for the sidebar
 * drawer DSH shows below 768px. A right swipe from the left edge opens it and a
 * left swipe closes it, through the layout service's own toggle.
 *
 * Shipped as a classic script in the client module system's closure-factory
 * format; there is no build step.
 * @module dsh-plugin-pocketid-remote/client
 */
window.__ModuleLoader__.load({ id: 'dsh-plugin-pocketid-remote', factory: () => {
  'use strict';
  const module = { exports: {} };

  const EDGE_PX = 24;
  const MIN_DISTANCE_PX = 60;
  const MAX_SLOPE = 0.6;
  const FRAME_SELECTOR = '[data-sidebar-drawer]';

  /**
   * Decide what a finished horizontal gesture means.
   * @param {{ startX: number, dx: number, dy: number, drawer: boolean, collapsed: boolean }} gesture
   * @returns {'open' | 'close' | undefined}
   */
  function swipeAction({ startX, dx, dy, drawer, collapsed }) {
    if (!drawer) return undefined;
    if (Math.abs(dx) < MIN_DISTANCE_PX || Math.abs(dy) > Math.abs(dx) * MAX_SLOPE) return undefined;
    if (collapsed && dx > 0 && startX <= EDGE_PX) return 'open';
    if (!collapsed && dx < 0) return 'close';
    return undefined;
  }

  /** True when the touch started inside something that scrolls sideways or holds a selection. */
  function claimsHorizontalPan(target, doc) {
    const selection = doc.getSelection?.();
    if (selection !== null && selection !== undefined && !selection.isCollapsed) return true;
    for (let node = target; node instanceof doc.defaultView.Element; node = node.parentElement) {
      if (node.scrollWidth > node.clientWidth + 1) {
        const overflow = doc.defaultView.getComputedStyle(node).overflowX;
        if (overflow === 'auto' || overflow === 'scroll') return true;
      }
    }
    return false;
  }

  /**
   * @param {Document} doc
   * @param {() => void} toggleSidebar
   * @returns {() => void} removes the listeners.
   */
  function installSwipe(doc, toggleSidebar) {
    let start;
    const onStart = (event) => {
      start = undefined;
      if (event.touches.length !== 1) return;
      const frame = doc.querySelector(FRAME_SELECTOR);
      if (frame === null) return;
      const touch = event.touches[0];
      const collapsed = frame.hasAttribute('data-sidebar-collapsed');
      if (collapsed && touch.clientX > EDGE_PX) return;
      if (!collapsed && claimsHorizontalPan(event.target, doc)) return;
      start = { x: touch.clientX, y: touch.clientY };
    };
    const onEnd = (event) => {
      if (start === undefined) return;
      const touch = event.changedTouches[0];
      const frame = doc.querySelector(FRAME_SELECTOR);
      const action = swipeAction({
        startX: start.x,
        dx: touch.clientX - start.x,
        dy: touch.clientY - start.y,
        drawer: frame !== null,
        collapsed: frame?.hasAttribute('data-sidebar-collapsed') ?? true,
      });
      start = undefined;
      if (action !== undefined) toggleSidebar();
    };
    const onCancel = () => { start = undefined; };
    doc.addEventListener('touchstart', onStart, { passive: true, capture: true });
    doc.addEventListener('touchend', onEnd, { passive: true, capture: true });
    doc.addEventListener('touchcancel', onCancel, { passive: true, capture: true });
    return () => {
      doc.removeEventListener('touchstart', onStart, { capture: true });
      doc.removeEventListener('touchend', onEnd, { capture: true });
      doc.removeEventListener('touchcancel', onCancel, { capture: true });
    };
  }

  module.exports = {
    name: 'pocketid-remote',
    inject: ['layout'],
    apply(ctx) {
      if (typeof document === 'undefined' || !window.matchMedia?.('(pointer: coarse)').matches) return;
      ctx.effect(() => installSwipe(document, () => ctx.layout.toggleSidebar()), 'pocketid-remote: drawer swipe');
    },
    swipeAction,
    installSwipe,
  };
  return module.exports;
} });
