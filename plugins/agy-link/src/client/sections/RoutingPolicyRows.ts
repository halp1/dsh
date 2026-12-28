// AI Credits and warmup rows grouped inside the Routing & Schedule card.
import type { Translator } from '../hooks/useTranslation.ts';
import { h, useState } from '../react.ts';
import type { StatusPayload } from '../status.ts';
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
	return h('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px' } },
		!open && status.autoWarmup === true && emptyModels ? h('div', {
			style: {
				padding: '6px 9px', borderRadius: '6px',
				background: 'var(--agy-warn-bg)', color: 'var(--agy-warn-text)',
				border: '1px solid var(--agy-warn-border)', fontSize: '11.5px', fontWeight: 600,
			},
		}, t('warmup.emptyModelsWarn')) : null,
		h('button', {
			type: 'button',
			className: 'agy-disclosure-btn',
			onClick: () => setOpen((v) => !v),
		}, `${t('config.warmupAdvanced')} ${open ? '▾' : '▸'}`),
		open ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: '10px', paddingTop: '4px' } },
			...warmupConfigRows({ t, status, loadingAction, setCfg }),
		) : null,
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
