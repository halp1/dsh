import { uiIcon } from '../icons.ts';
import { h } from '../react.ts';

export function DisclosureButton({ open, label, onToggle }: { open: boolean; label: unknown; onToggle: () => void }): unknown {
	return h('button', {
		type: 'button',
		className: 'agy-disclosure-btn',
		'aria-expanded': open,
		onClick: onToggle,
	}, h('span', null, label), uiIcon(open ? 'chevronUp' : 'chevronDown', 14));
}
