/** The gate's own HTML pages. */

const ENTITIES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

export const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (char) => ENTITIES[char]);

export function plainPage(res, status, title, linkHref, linkText) {
  const body = `<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title>`
    + '<body style="font:16px/1.5 system-ui,sans-serif;margin:0;min-height:100dvh;display:grid;place-content:center;gap:12px;text-align:center">'
    + `<h1 style="font-size:20px;margin:0">${title}</h1><a href="${linkHref}">${linkText}</a></body>`;
  res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
  res.end(body);
}

const FORM_CSS = `
:root { color-scheme: light dark; }
body { font: 16px/1.5 system-ui, sans-serif; margin: 0; min-height: 100dvh; display: grid; place-content: center; }
main { box-sizing: border-box; width: min(100vw, 420px); padding: 24px; display: grid; gap: 16px; }
h1 { font-size: 20px; margin: 0; overflow-wrap: anywhere; }
p { margin: 0; }
ul { margin: 0; padding-left: 20px; }
.muted { opacity: .7; font-size: 14px; }
.actions, .row { display: flex; align-items: center; gap: 16px; }
.row { justify-content: space-between; }
.row div { min-width: 0; overflow-wrap: anywhere; }
button { font: inherit; min-height: 44px; padding: 0 20px; border-radius: 8px; border: 1px solid currentColor; background: transparent; color: inherit; }
button.primary { background: CanvasText; color: Canvas; }
`;

/**
 * Send a page that carries a same-origin form. `body` must already be escaped.
 * Browsers apply form-action to redirects too, so `redirectScheme` names the
 * app scheme a submitted form may end at. The referrer policy keeps the form's
 * Origin header, which `no-referrer` would turn into "null".
 */
export function formPage(res, title, body, { redirectScheme } = {}) {
  const formAction = redirectScheme === undefined ? "'self'" : `'self' ${redirectScheme}:`;
  res.writeHead(200, {
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'no-store',
    'content-security-policy': `default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'; form-action ${formAction}`,
    'referrer-policy': 'same-origin',
    'x-content-type-options': 'nosniff',
  });
  res.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">`
    + `<title>${escapeHtml(title)}</title><style>${FORM_CSS}</style></head><body><main>${body}</main></body></html>`);
}
