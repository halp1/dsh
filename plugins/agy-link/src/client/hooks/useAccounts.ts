// Account-pool action handlers. All writes go through the existing /pool/*
// endpoints; busy state stays per-action so one action never disables every
// control on the panel (see test/busy-scoping.test.ts).

import type { ManagedAccount } from '../../common/pool-types.ts';
import type { QuotaFamily } from '../../common/quota-bench.ts';
import { postPool } from '../api.ts';
import type { StatusPayload } from '../status.ts';
import type { ShowToast } from '../ui/Toast.ts';
import type { Translator } from './useTranslation.ts';
import { accountDisplayAlias, type AliasTranslator } from '../sections/account-alias.ts';

export interface AccountsDeps {
	status: StatusPayload | null;
	refresh: () => Promise<void>;
	showToast: ShowToast;
	setLoadingAction: (value: string | null) => void;
	t: Translator;
	proxyInputs: Record<string, string>;
	setEditingProxyId: (id: string | null) => void;
	aliasInputs: Record<string, string>;
	setEditingAliasId: (id: string | null) => void;
	setOptimisticActiveByFamily: (updater: (prev: Partial<Record<QuotaFamily, string>>) => Partial<Record<QuotaFamily, string>>) => void;
}

export interface AccountActions {
	toggleAccountEnabled: (acc: ManagedAccount) => Promise<void>;
	refreshQuota: (id?: string) => Promise<void>;
	warmupAccount: (id?: string) => Promise<void>;
	saveProxy: (id: string) => Promise<void>;
	saveAlias: (id: string) => Promise<void>;
	clearCooldown: (id?: string, family?: QuotaFamily) => Promise<void>;
	setAccountCreditsOverride: (id: string, useG1Credits: boolean | null) => Promise<void>;
	refreshAccountCredits: (id: string) => Promise<void>;
}

export function useAccounts(deps: AccountsDeps): AccountActions {
	const actionFailed = (): void => {
		deps.showToast(deps.t('api.genericError'), 'error');
	};
	return {
		...lifecycleActions(deps, actionFailed),
		...quotaActions(deps, actionFailed),
		...extrasActions(deps, actionFailed),
	};
}

function lifecycleActions(
	deps: AccountsDeps,
	actionFailed: () => void,
): Pick<AccountActions, 'toggleAccountEnabled' | 'saveAlias'> {
	const { refresh, showToast, setLoadingAction, t, setOptimisticActiveByFamily, aliasInputs, setEditingAliasId } = deps;

	const saveAlias = async (id: string): Promise<void> => {
		const alias = (aliasInputs[id] ?? '').trim();
		if (alias === '') {
			// An empty label would leave the card nameless; keep the editor open.
			showToast(t('account.renameEmpty'), 'error');
			return;
		}
		setLoadingAction(`alias:${id}`);
		try {
			const res = await postPool('alias', { id, alias });
			if (res === null || res?.ok === false) {
				actionFailed();
				return;
			}
			await refresh();
			setEditingAliasId(null);
			showToast(t('account.renamed'), 'success');
		} finally {
			setLoadingAction(null);
		}
	};

	const toggleAccountEnabled = async (acc: ManagedAccount): Promise<void> => {
		const nextState = !acc.enabled;
		setLoadingAction(`enable:${acc.id}`);
		const res = await postPool('enable', { id: acc.id, enabled: nextState });
		if (res === null || res?.ok === false) {
			setLoadingAction(null);
			actionFailed();
			return;
		}
		await refresh();
		setLoadingAction(null);
		const accounts = deps.status?.pool?.accounts ?? [];
		const displayAlias = accountDisplayAlias(deps.t as unknown as AliasTranslator, acc, accounts.indexOf(acc));
		showToast(t(nextState ? 'account.enabledToast' : 'account.disabledToast', { alias: displayAlias }), 'success');
	};

	return { toggleAccountEnabled, saveAlias };
}

function quotaActions(
	deps: AccountsDeps,
	actionFailed: () => void,
): Pick<AccountActions, 'refreshQuota' | 'warmupAccount' | 'saveProxy' | 'clearCooldown'> {
	const { refresh, showToast, setLoadingAction, t, proxyInputs, setEditingProxyId } = deps;


	const refreshQuota = async (id?: string): Promise<void> => {
		setLoadingAction(id ? `refresh:${id}` : 'refresh:all');
		try {
			const res = await postPool('refresh-quota', { id });
			if (res === null || res?.ok === false) {
				actionFailed();
				return;
			}
			await refresh();
			// The host answers `alreadyRunning` when this key was still in flight.
			// Saying "已开始刷新" then was a lie: the click did nothing for up to
			// QUOTA_REFRESH_DEDUP_MS, which is why a slow pool looked stuck.
			if (res?.alreadyRunning === true) {
				showToast(t('quota.refreshInProgress'), 'info');
				return;
			}
			// The host answers immediately and refreshes in the background; the
			// 3s status poll delivers the new numbers. Saying "refreshed" here
			// used to be a lie (and the old blocking request left the spinner
			// spinning for the whole network cascade).
			showToast(res?.pending === true ? t('quota.refreshStarted') : t('quota.refreshed'), res?.pending === true ? 'info' : 'success');
		} finally {
			setLoadingAction(null);
		}
	};

	const warmupAccount = async (id?: string): Promise<void> => {
		setLoadingAction(id ? `warmup:${id}` : 'warmup:all');
		try {
			const res = await postPool('warmup', {
				...(id ? { id } : { all: true }),
				force: false,
				ignoreFailureBackoff: true,
			});
			if (res === null || res?.ok === false) {
				actionFailed();
				return;
			}
			await refresh();
			if (res?.alreadyRunning === true) {
				showToast(t('warmup.alreadyRunning'), 'info');
				return;
			}
			showToast(t('warmup.started'), 'info');
		} finally {
			setLoadingAction(null);
		}
	};

	const saveProxy = async (id: string): Promise<void> => {
		setLoadingAction(`proxy:${id}`);
		const proxyUrl = proxyInputs[id];
		const res = await postPool('proxy', { id, proxyUrl });
		if (res === null || res?.ok === false) {
			setLoadingAction(null);
			actionFailed();
			return;
		}
		setEditingProxyId(null);
		await refresh();
		setLoadingAction(null);
		showToast(t('proxy.saved'), 'success');
	};

	const clearCooldown = async (id?: string, family?: QuotaFamily): Promise<void> => {
		setLoadingAction(`clearCooldown:${id ?? 'all'}:${family ?? 'all'}`);
		const res = await postPool('clear-cooldown', {
			...(id ? { id } : {}),
			...(family ? { family } : {}),
		});
		if (res === null || res?.ok === false) {
			setLoadingAction(null);
			actionFailed();
			return;
		}
		await refresh();
		setLoadingAction(null);
		showToast(t('account.clearCooldownDone'), 'success');
	};

	return { refreshQuota, warmupAccount, saveProxy, clearCooldown };
}

function extrasActions(
	deps: AccountsDeps,
	actionFailed: () => void,
): Pick<AccountActions, 'setAccountCreditsOverride' | 'refreshAccountCredits'> {
	const { refresh, showToast, setLoadingAction, t } = deps;

	const setAccountCreditsOverride = async (id: string, useG1Credits: boolean | null): Promise<void> => {
		setLoadingAction(`credits:${id}`);
		try {
			const res = await postPool('credits', { id, useG1Credits });
			if (res === null || res?.ok === false) {
				actionFailed();
				return;
			}
			await refresh();
			showToast(t('account.creditsSaved'), 'success');
		} finally {
			setLoadingAction(null);
		}
	};

	const refreshAccountCredits = async (id: string): Promise<void> => {
		setLoadingAction(`creditsCheck:${id}`);
		try {
			const res = await postPool('credits', { id, refresh: true });
			if (res === null || res?.ok === false) {
				actionFailed();
				return;
			}
			await refresh();
			showToast(
				typeof res.balance === 'number'
					? t('account.creditsBalanceToast', { count: res.balance })
					: t('account.creditsCheckUnavailable'),
				typeof res.balance === 'number' ? 'success' : 'info',
			);
		} finally {
			setLoadingAction(null);
		}
	};

	return { setAccountCreditsOverride, refreshAccountCredits };
}
