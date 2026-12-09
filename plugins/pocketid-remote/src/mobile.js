/**
 * Phone layout corrections served with every shell. DSH already switches to a
 * drawer sidebar below 768px and sizes the composer for coarse pointers; these
 * rules cover what remains on a portrait phone: the dynamic viewport, notch and
 * home-indicator insets, the on-screen keyboard, and touch-sized hit areas.
 */

export const PHONE_MEDIA = '(pointer: coarse) and (max-width: 767px)';

/** Opts the page into safe-area insets and keyboard-aware resizing. Runs from the body, after the head's viewport tag exists. */
export const VIEWPORT_SCRIPT = `(() => {
  const meta = document.querySelector('meta[name="viewport"]');
  if (meta === null) return;
  const parts = meta.content.split(',').map((p) => p.trim()).filter(Boolean);
  for (const extra of ['viewport-fit=cover', 'interactive-widget=resizes-content']) {
    const key = extra.split('=')[0];
    if (!parts.some((p) => p.startsWith(key + '='))) parts.push(extra);
  }
  meta.content = parts.join(', ');
})();`;

export const MOBILE_CSS = `@media ${PHONE_MEDIA} {
  html, body, #root { height: 100dvh; }
  html, body { overscroll-behavior: none; }
  [data-sidebar-drawer] {
    padding-top: env(safe-area-inset-top);
    padding-left: env(safe-area-inset-left);
    padding-right: env(safe-area-inset-right);
    box-sizing: border-box;
  }
  [data-sidebar-drawer] [data-shell-bottom],
  [data-sidebar-drawer] [class*="_composerSeat"] {
    padding-bottom: env(safe-area-inset-bottom);
  }
  [data-sidebar-drawer] input,
  [data-sidebar-drawer] textarea,
  [data-sidebar-drawer] select,
  [data-sidebar-drawer] [contenteditable="true"] {
    font-size: max(16px, 1em);
  }
  [data-sidebar-drawer] button:not([class*="_chip"]) { min-height: 32px; min-width: 32px; }
}`;

/** @returns {Array<{ kind: 'style', text: string } | { kind: 'script', placement: 'body', text: string }>} */
export function mobileRows() {
  return [
    { kind: 'script', placement: 'body', text: VIEWPORT_SCRIPT },
    { kind: 'style', text: MOBILE_CSS },
  ];
}
