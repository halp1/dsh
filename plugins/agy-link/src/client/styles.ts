// One-time global stylesheet injection for the console and header chips.

import { GLOBAL_CSS } from './global-css.ts';

export function injectGlobalStyles(): void {
	if (typeof document === 'undefined') return;
	const styleId = 'dsh-agy-link-global-css';
	const existing = document.getElementById(styleId);
	if (existing !== null) {
		if (existing.textContent !== GLOBAL_CSS) existing.textContent = GLOBAL_CSS;
		return;
	}
	const st = document.createElement('style');
	st.id = styleId;
	st.textContent = GLOBAL_CSS;
	const host = document.head ?? document.documentElement;
	if (host) host.appendChild(st);
}
