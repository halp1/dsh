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

/**
 * Keeps an opaque `theme-color` ahead of the theme presenter's, which copies
 * the body background and turns transparent under dsh-plugin-background.
 * Chrome ignores a translucent theme-color and paints the system bars with
 * the manifest's white instead.
 * @param {Window} win
 * @param {string} media
 */
export function installThemeColor(win, media) {
  const doc = win.document;
  const META_ID = 'dsh-mobile-theme-color';
  const FALLBACK = { dark: 'rgb(21, 21, 23)', light: 'rgb(255, 255, 255)' };
  const query = win.matchMedia(media);

  const opaqueBase = () => {
    const probe = doc.createElement('span');
    probe.style.cssText = 'position:absolute;width:0;height:0;visibility:hidden;background-color:var(--dsw-alias-bg-base)';
    doc.body.append(probe);
    const color = win.getComputedStyle(probe).backgroundColor;
    probe.remove();
    const m = /^rgba?\(\s*([\d.]+)[ ,]+([\d.]+)[ ,]+([\d.]+)(?:[ ,/]+([\d.]+))?\s*\)$/.exec(color ?? '');
    if (m === null || (m[4] !== undefined && Number(m[4]) < 1)) return undefined;
    return `rgb(${m[1]}, ${m[2]}, ${m[3]})`;
  };

  const refresh = () => {
    let meta = doc.getElementById(META_ID);
    if (!query.matches) {
      meta?.remove();
      return;
    }
    const color = opaqueBase() ?? FALLBACK[doc.body.hasAttribute('data-ds-dark-theme') ? 'dark' : 'light'];
    if (meta === null) {
      meta = doc.createElement('meta');
      meta.id = META_ID;
      meta.name = 'theme-color';
    }
    if (meta.content !== color) meta.content = color;
    if (doc.head.firstChild !== meta) doc.head.prepend(meta);
  };

  refresh();
  new win.MutationObserver(refresh).observe(doc.body, { attributes: true, attributeFilter: ['data-ds-dark-theme', 'style', 'class'] });
  new win.MutationObserver(refresh).observe(doc.head, { childList: true });
  query.addEventListener('change', refresh);
}

export const THEME_COLOR_SCRIPT = `(${installThemeColor.toString()})(window, ${JSON.stringify(PHONE_MEDIA)});`;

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
  /* DSH locks the session list until its scroll-state query sees the outer
     viewport at its end, which a touch drag at a fractional pixel ratio never
     reaches. Desktop has a wheel hand-off for this; touch has none. */
  [data-sidebar-drawer] [data-sidebar-scrollport] [data-sidebar-list-area] {
    overflow-y: auto !important;
  }
}`;

/** @returns {Array<{ kind: 'style', text: string } | { kind: 'script', placement: 'body', text: string }>} */
export function mobileRows() {
  return [
    { kind: 'script', placement: 'body', text: VIEWPORT_SCRIPT },
    { kind: 'script', placement: 'body', text: THEME_COLOR_SCRIPT },
    { kind: 'style', text: MOBILE_CSS },
  ];
}
