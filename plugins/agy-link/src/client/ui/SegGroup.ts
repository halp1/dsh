import { h } from '../react.ts';

export function segGroup(children: unknown[]): unknown {
	return h('div', {
		className: 'agy-seg-group',
		role: 'group',
		'data-count': String(children.filter(Boolean).length),
	}, ...children);
}
