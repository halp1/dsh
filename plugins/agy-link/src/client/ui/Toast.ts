// Transient toast banner. Type drives the leading icon and its colour.

import { h } from '../react.ts';
import { uiIcon } from '../icons.ts';
import { Button } from './Button.ts';
import { notice, type NoticeTone } from './Notice.ts';

export interface ToastNotice {
	text: string;
	type: 'success' | 'info' | 'warn' | 'error';
	id: number;
}

export type ToastType = ToastNotice['type'];
export type ShowToast = (text: string, type?: ToastType) => void;

export interface ToastProps {
	toast: ToastNotice | null;
	onClose: () => void;
	t: (key: any) => string;
}

export function Toast({ toast, onClose, t }: ToastProps): unknown {
	if (!toast) return null;
	const tone: NoticeTone = toast.type === 'success' ? 'ok' : toast.type;
	return notice(tone, [
		h('span', { key: 'text' }, toast.text),
		h(Button, { key: 'close', variant: 'icon', 'aria-label': t('aria.closeToast'), onClick: onClose }, uiIcon('x', 14)),
	], { role: 'status' });
}
