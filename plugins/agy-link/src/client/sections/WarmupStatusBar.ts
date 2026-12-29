// Host-backed warmup progress and last-run summary indicator so status
// persists cleanly across closing and re-opening the console modal.

import type { ManagedAccount } from '../../common/pool-types.ts';
import type { WarmupStatusSnapshot } from '../../common/warmup-types.ts';
import { accountDisplayAlias } from './account-alias.ts';
import type { Translator } from '../hooks/useTranslation.ts';
import { h } from '../react.ts';
import { Spinner } from '../ui/Spinner.ts';

function formatClock(ms: number): string {
	const d = new Date(ms);
	const hh = d.getHours().toString().padStart(2, '0');
	const mm = d.getMinutes().toString().padStart(2, '0');
	return `${hh}:${mm}`;
}

export function WarmupStatusBar(props: {
	t: Translator;
	warmupState: WarmupStatusSnapshot | null | undefined;
	accounts: readonly ManagedAccount[];
}): unknown {
	const { t, warmupState, accounts } = props;
	if (!warmupState) return null;

	if (warmupState.running) {
		const currentIdx = warmupState.currentAccountId
			? accounts.findIndex((a) => a.id === warmupState.currentAccountId)
			: -1;
		const current = currentIdx >= 0 ? accounts[currentIdx] : undefined;
		const accountLabel = current
			? accountDisplayAlias(t as never, current, currentIdx)
			: (warmupState.currentAccountId || '');
		const label = accountLabel
			? t('warmup.progressCurrent', {
				completed: warmupState.completed,
				total: warmupState.total,
				account: accountLabel,
			})
			: t('warmup.progress', {
				completed: warmupState.completed,
				total: warmupState.total,
			});
		return h('span', { key: 'warmup-running-badge', className: 'agy-status' }, Spinner(), label);
	}

	const last = warmupState.lastRun;
	if (!last) return null;
	const detail = last.accounts
		.map((a) => {
			const extra = a.lastError
				? ` (${a.lastError.slice(0, 120)})`
				: a.probed === 0 && a.skipReason
					? ` (${a.skipReason.slice(0, 120)})`
					: '';
			return `${a.alias}: ok=${a.succeeded}, skip=${a.skipped}, fail=${a.failed}${extra}`;
		})
		.join('\n');
	return h('span', {
		key: 'warmup-last-run',
		title: detail || undefined,
		className: 'agy-meta agy-muted',
		'data-tone': last.failed > 0 ? 'warn' : undefined,
	}, t('warmup.lastRun', {
		time: formatClock(last.finishedAt),
		ok: last.succeeded,
		skipped: last.skipped,
		failed: last.failed,
	}));
}
