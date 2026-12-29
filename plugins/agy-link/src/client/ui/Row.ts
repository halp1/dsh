// Shared settings-row shell: the label/description block on the left and a
// control cluster on the right. Callers pass prebuilt nodes so the exact DOM
// (and every i18n key) stays with the section that owns the copy.

import { h } from '../react.ts';

export interface RowProps {
	left: unknown;
	right: unknown;
}

export function rowCaption(title: string, desc?: string): unknown {
	return h('div', { className: 'agy-row-text' },
		h('span', { className: 'agy-row-title' }, title),
		desc !== undefined ? h('span', { className: 'agy-muted' }, desc) : null,
	);
}

export function Row({ left, right }: RowProps): unknown {
	return h('div', { className: 'agy-row' }, left, right);
}
