// Global stylesheet for the Antigravity console and plugins-page dashboard.
// Kept as one template literal: the theme tokens, keyframes, modal-isolation
// rules and the phone-web overrides all target the same `agy-*` class names.

import { CONSOLE_CSS } from './console-css.ts'
import { MODAL_CSS } from './modal-css.ts'
import { RESPONSIVE_CSS } from './responsive-css.ts'

export const GLOBAL_CSS = `${MODAL_CSS}

@keyframes agy-spin {
	0% { transform: rotate(0deg); }
	100% { transform: rotate(360deg); }
}

body {
	--agy-font-family: var(--dsw-font-family, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif);
	--agy-bg-panel: var(--dsw-alias-bg-layer-2);
	--agy-bg-card: var(--dsw-alias-settings-card-fill);
	--agy-bg-subbox: var(--dsw-alias-bg-module-platform);
	--agy-bg-input: var(--dsw-alias-bg-layer-3);
	--agy-bg-hover: var(--dsw-alias-interactive-bg-hover);
	--agy-bg-active: var(--dsw-alias-interactive-bg-active);

	--agy-border-card: var(--dsw-alias-settings-card-stroke);
	--agy-border-control: var(--dsw-alias-border-l3);
	--agy-border-divider: var(--dsw-alias-border-l2);

	--agy-text-primary: var(--dsw-alias-label-primary);
	--agy-text-secondary: var(--dsw-alias-label-secondary);
	--agy-text-tertiary: var(--dsw-alias-label-tertiary);

	--agy-status-ok: var(--dsw-alias-state-success-primary);
	--agy-status-warn: var(--dsw-alias-state-warn-primary);
	--agy-status-err: var(--dsw-alias-state-error-primary);
	--agy-status-muted: var(--dsw-alias-label-tertiary);
	--agy-warn-text: var(--dsw-alias-state-warn-label);

	--agy-shadow-modal: var(--dsw-elevation-panel);
	--agy-modal-backdrop: var(--dsw-alias-bg-mask-1);
	--agy-ease: cubic-bezier(0.22, 1, 0.36, 1);
}

.agy-spinner {
	display: inline-block;
	width: 11px;
	height: 11px;
	border: 1.5px solid currentColor;
	border-top-color: transparent;
	border-radius: 50%;
	corner-shape: round;
	animation: agy-spin 0.75s linear infinite;
	vertical-align: middle;
	margin-right: 4px;
	flex-shrink: 0;
	box-sizing: border-box;
}
.agy-btn > .agy-spinner {
	margin-right: 0;
}
.agy-card-hover {
	contain: layout style;
}

@keyframes agy-shimmer {
	0% { background-position: 200% 0; }
	100% { background-position: -200% 0; }
}
.agy-shimmer-track {
	position: relative;
	overflow: hidden;
	/* No contain: paint / transform: translateZ(0) / isolation: isolate here:
	   forcing GPU layer promotion on quota tracks inside a scrolling settings
	   menu/modal triggers Chromium/Electron backing-layer drop flicker. */
}
.agy-shimmer-track::after {
	content: '';
	position: absolute;
	top: 0; left: 0; right: 0; bottom: 0;
	background: linear-gradient(90deg, transparent 0%, rgba(255, 255, 255, 0.22) 50%, transparent 100%);
	background-size: 200% 100%;
	/* Paint-only background-position sweep avoids per-bar GPU transform layer
	   promotion/teardown during quota refreshes and page scrolls; also no
	   will-change: transform so no idle compositor layer is pinned. */
	animation: agy-shimmer 1.8s infinite ease-in-out;
	pointer-events: none;
}
.agy-console {
	color: var(--agy-text-primary);
	font-family: var(--agy-font-family);
	font-size: 13px;
	line-height: 20px;
	max-width: 100%;
	box-sizing: border-box;
	overflow-x: clip;
	overflow-clip-margin: 10px;
	overflow-anchor: none;
	padding: 0 4px 4px 4px;
}
.agy-console *, .agy-console *::before, .agy-console *::after {
	box-sizing: border-box;
}
/* Native dropdowns: the closed control carries inline colours, but the popup
   list follows color-scheme, so mirror the shell theme here too. */
select.agy-select { color-scheme: light; }
body[data-ds-dark-theme] select.agy-select { color-scheme: dark; }

${CONSOLE_CSS}
${RESPONSIVE_CSS}
`;
