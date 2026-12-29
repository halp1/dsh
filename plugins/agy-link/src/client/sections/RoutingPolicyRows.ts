// AI Credits and warmup rows grouped inside the Routing & Schedule card.
import type { Translator } from '../hooks/useTranslation.ts';
import { h, useState } from '../react.ts';
import type { StatusPayload } from '../status.ts';
import { DisclosureButton } from '../ui/Disclosure.ts';
import { notice } from '../ui/Notice.ts';
import { renderBoolConfigRow } from './RuntimeControlsRows.ts';
import { warmupConfigRows } from './WarmupConfigRows.ts';

export interface RoutingScheduleRowsProps {
	t: Translator;
	status: StatusPayload;
	loadingAction: string | null;
	setCfg: (key: string, value: unknown) => Promise<void>;
}

function WarmupAdvancedBlock(props: {
	t: Translator;
	status: StatusPayload;
	loadingAction: string | null;
	setCfg: (key: string, value: unknown) => Promise<void>;
}): unknown {
	const { t, status, loadingAction, setCfg } = props;
	const [open, setOpen] = useState(false);
	const emptyModels = (status.warmupModels ?? []).length === 0;
	return h('div', { className: 'agy-rows' },
		status.autoWarmup === true && emptyModels
			? h('div', { key: 'empty-warn' }, notice('warn', [h('span', { key: 'text' }, t('warmup.emptyModelsWarn'))]))
			: null,
		h('div', { key: 'toggle' }, h(DisclosureButton, { open, label: t('config.warmupAdvanced'), onToggle: () => setOpen((v) => !v) })),
		...(open ? warmupConfigRows({ t, status, loadingAction, setCfg }) : []),
	);
}

export function renderRoutingScheduleRows(p: RoutingScheduleRowsProps): unknown[] {
	const { t, status, loadingAction, setCfg } = p;
	return [
		renderBoolConfigRow({
			t,
			title: t('config.useG1Credits'),
			desc: t('config.useG1CreditsDesc'),
			cfgKey: 'useG1Credits',
			value: status.useG1Credits === true,
			loadingAction,
			setCfg,
		}),
		renderBoolConfigRow({
			t,
			title: t('config.autoWarmup'),
			desc: t('config.autoWarmupDesc'),
			cfgKey: 'autoWarmup',
			value: status.autoWarmup === true,
			loadingAction,
			setCfg,
		}),
		h(WarmupAdvancedBlock, { key: 'warmup-adv', t, status, loadingAction, setCfg }),
	];
}
