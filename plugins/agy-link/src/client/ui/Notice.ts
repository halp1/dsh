import { uiIcon, type UiIconKey } from '../icons.ts';
import { h } from '../react.ts';

export type NoticeTone = 'ok' | 'info' | 'warn' | 'error';

const ICONS: Record<NoticeTone, UiIconKey> = { ok: 'check', info: 'info', warn: 'alert', error: 'alert' };

export function notice(tone: NoticeTone, children: unknown[], attrs: Record<string, unknown> = {}): unknown {
	const { className, ...rest } = attrs;
	return h('div', {
		...rest,
		'data-tone': tone,
		className: `agy-notice${typeof className === 'string' ? ` ${className}` : ''}`,
	}, uiIcon(ICONS[tone], 14), ...children);
}
