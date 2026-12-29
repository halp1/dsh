// Native dropdown. color-scheme is set in the global CSS so the popup list
// follows the shell theme.

import { h } from '../react.ts';

export interface SelectOption {
	value: string;
	label: string;
}

export interface SelectProps {
	value: string;
	options: ReadonlyArray<SelectOption>;
	onChange: (e: { target?: { value?: string } }) => void;
	ariaLabel?: string;
	title?: string;
	disabled?: boolean;
}

export function Select({ value, options, onChange, ariaLabel, title, disabled }: SelectProps): unknown {
	return h('select', {
		className: 'agy-select',
		...(ariaLabel !== undefined ? { 'aria-label': ariaLabel } : {}),
		...(title !== undefined ? { title } : {}),
		value,
		disabled,
		onChange,
	}, options.map((option) => h('option', { key: option.value, value: option.value }, option.label)));
}
