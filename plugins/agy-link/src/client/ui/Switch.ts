// Two-state toggle, drawn like the shell's own Switch.

import { h } from '../react.ts';

export interface SwitchProps {
	checked: boolean;
	label: string;
	disabled?: boolean;
	onChange: (next: boolean) => void;
}

export function Switch({ checked, label, disabled, onChange }: SwitchProps): unknown {
	return h('button', {
		type: 'button',
		role: 'switch',
		className: 'agy-switch',
		'aria-checked': checked,
		'aria-label': label,
		disabled,
		onClick: () => onChange(!checked),
	}, h('span', { className: 'agy-switch-thumb' }));
}
