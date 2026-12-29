// Shared button primitive. Each variant is a class in console-css.ts, so hover,
// focus and disabled states live in the stylesheet instead of inline styles.

import { h } from '../react.ts';

export type ButtonVariant = 'default' | 'primary' | 'danger' | 'ghost' | 'icon' | 'seg' | 'chip' | 'pill';

export interface ButtonProps {
	variant?: ButtonVariant;
	/** Selected state of a `seg` or `chip` button. */
	pressed?: boolean;
	className?: string;
	children?: unknown;
	[key: string]: unknown;
}

export function Button(props: ButtonProps): unknown {
	const { variant = 'default', pressed, className, children, ...rest } = props;
	const attrs: Record<string, unknown> = {
		type: 'button',
		...rest,
		...(pressed !== undefined ? { 'aria-pressed': pressed } : {}),
		className: `agy-btn agy-btn-${variant}${className ? ` ${className}` : ''}`,
	};
	return Array.isArray(children)
		? h('button', attrs, ...children)
		: h('button', attrs, children);
}
