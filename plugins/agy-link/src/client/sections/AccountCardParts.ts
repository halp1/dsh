// Sub-renderers split out of AccountsPanel.ts to keep account card assembly
// within the module line budget while preserving shared card/editor behavior.

import type { AccountModelDisplayItem } from '../../common/account-models.ts';
import type { AccountPoolData, ManagedAccount } from '../../common/pool-types.ts';
import { isFamilyCooling, type QuotaFamily } from '../../common/quota-bench.ts';
import type { WarmupAccountState } from '../../common/warmup-types.ts';
import { effortLabel } from '../../common/reasoning.ts';
import { h } from '../react.ts';
import { Button } from '../ui/Button.ts';
import { notice } from '../ui/Notice.ts';
import { Spinner } from '../ui/Spinner.ts';
import { renderInlineEditor } from './inline-editor.ts';
import type { Translator } from '../hooks/useTranslation.ts';
import { formatQuotaWindow } from './QuotaPanel.ts';
import { AccountOverflowMenu, type AccountsPanelHandlers } from './AccountOverflowMenu.ts';

export type { AccountsPanelHandlers };

export const FAMILY_DISPLAY_NAME: Record<QuotaFamily, string> = {
	google: 'Gemini',
	argon: 'Argon',
	anthropic: 'Claude',
	openai: 'GPT-OSS',
};

export function renderCollapsedHints(opts: {
	t: Translator;
	acc: ManagedAccount;
	hasClaude: boolean;
	hasOpenAi: boolean;
	isExpanded: boolean;
	now: number;
	lowQuotaCooldown?: boolean;
}): unknown[] {
	const { t, acc, hasClaude, hasOpenAi, isExpanded, now, lowQuotaCooldown = true } = opts;
	if (isExpanded) return [];
	const collapsed = (['anthropic', 'openai'] as const).filter((f) => (f === 'anthropic' ? hasClaude : hasOpenAi));
	const cooling = collapsed.filter((f) => isFamilyCooling(acc, f, now, lowQuotaCooldown)).map((f) => FAMILY_DISPLAY_NAME[f]);
	return cooling.length > 0
		? [h('span', { key: 'c-cool', className: 'agy-meta', 'data-tone': 'warn' }, t('account.collapsedCoolingHint', { families: cooling.join(', ') }))]
		: [];
}

export function renderActionButtons(t: Translator, acc: ManagedAccount, ctx: {
	accIndex: number;
	unifiedIndex?: number;
	unifiedTotal?: number;
	accounts: ManagedAccount[];
	isEditingProxy: boolean;
	isEditingAlias: boolean;
	isAuthRequired: boolean;
	isSyncing: boolean;
	isWarming: boolean;
	isWarmupQueued?: boolean;
	displayAlias: string;
	pool: AccountPoolData | undefined;
	loadingAction: string | null;
	accountActionBusy: (acc: ManagedAccount, action: string) => boolean;
	handlers: AccountsPanelHandlers;
	setEditingProxyId: (id: string | null) => void;
	setEditingAliasId: (id: string | null) => void;
}): unknown {
	const {
		accIndex, unifiedIndex, unifiedTotal, accounts, isEditingProxy, isEditingAlias, isAuthRequired, isSyncing,
		isWarming, isWarmupQueued = false, displayAlias, pool, loadingAction, accountActionBusy,
		handlers, setEditingProxyId, setEditingAliasId,
	} = ctx;
	return h('div', { className: 'agy-card-actions' },
		isAuthRequired && handlers.beginReauth ? h(Button, {
			variant: 'primary',
			title: t('account.reauthTitle'),
			disabled: accountActionBusy(acc, 'reauth'),
			onClick: () => void handlers.beginReauth!(acc),
		}, ...(loadingAction === `reauth:${acc.id}` ? [Spinner(), t('account.reauthing')] : [t('account.reauth')])) : null,
		h(Button, {
			variant: 'ghost',
			title: t('account.syncTitle'),
			disabled: isSyncing,
			onClick: () => void handlers.refreshQuota(acc.id),
		}, ...(isSyncing ? [Spinner(), t('account.syncing')] : [t('account.sync')])),
		acc.enabled && !isAuthRequired ? h(Button, {
			variant: 'ghost',
			title: isWarmupQueued ? t('account.warmupQueuedTitle') : t('account.warmupTitle'),
			disabled: isWarming || isWarmupQueued,
			onClick: () => void handlers.warmupAccount(acc.id),
		}, ...(isWarming
			? [Spinner(), t('account.warmingUp')]
			: [isWarmupQueued ? t('account.warmupQueued') : t('account.warmup')])) : null,
		h(AccountOverflowMenu, {
			t, acc, accIndex,
			...(unifiedIndex !== undefined ? { unifiedIndex } : {}),
			...(unifiedTotal !== undefined ? { unifiedTotal } : {}),
			accounts, pool, displayAlias, isEditingProxy, isEditingAlias,
			loadingAction, accountActionBusy, handlers, setEditingProxyId, setEditingAliasId,
		}),
	);
}

export function renderChildModels(t: Translator, childModels: readonly AccountModelDisplayItem[]): unknown {
	return h('div', { className: 'agy-list' },
		childModels.map((model) => {
			const pct = typeof model.remainingFraction === 'number' ? Math.round(model.remainingFraction * 100) : null;
			const w = formatQuotaWindow(t, model.resetTime);
			const efforts = model.efforts.map(effortLabel).join(', ');
			return h('div', { key: `${model.family}-${model.id}`, className: 'agy-list-row agy-submodel-row' },
				h('span', { key: 'label', className: 'agy-truncate', title: `${model.familyLabel}: ${model.name}` }, model.name),
				h('span', { key: 'right', className: 'agy-list-aside' },
					efforts,
					pct !== null ? h('span', { key: 'pct' }, `${pct}%`) : null,
					w.countdown ? h('span', { key: 'reset', title: w.resetText }, t('quota.resets', { time: w.countdown })) : null,
				),
			);
		}),
	);
}

export function renderAliasEditor(
	t: Translator,
	acc: ManagedAccount,
	aliasInputs: Record<string, string>,
	setAliasInputs: (next: Record<string, string>) => void,
	setEditingAliasId: (id: string | null) => void,
	displayAlias: string,
	accountActionBusy: (acc: ManagedAccount, action: string) => boolean,
	handlers: AccountsPanelHandlers,
): unknown {
	return renderInlineEditor(t, {
		key: 'alias-body',
		value: aliasInputs[acc.id] ?? displayAlias,
		placeholder: t('account.renamePlaceholder'),
		ariaLabel: t('aria.aliasInput'),
		saveLabel: t('proxy.save'),
		cancelLabel: t('cancel'),
		busy: accountActionBusy(acc, 'alias'),
		onChange: (next) => setAliasInputs({ ...aliasInputs, [acc.id]: next }),
		onSave: () => void handlers.saveAlias(acc.id),
		onCancel: () => setEditingAliasId(null),
	});
}

export function renderProxyEditor(
	t: Translator,
	acc: ManagedAccount,
	pool: AccountPoolData | undefined,
	proxyInputs: Record<string, string>,
	setProxyInputs: (next: Record<string, string>) => void,
	setEditingProxyId: (id: string | null) => void,
	accountActionBusy: (acc: ManagedAccount, action: string) => boolean,
	handlers: AccountsPanelHandlers,
): unknown {
	return renderInlineEditor(t, {
		key: 'proxy-body',
		value: proxyInputs[acc.id] ?? acc.proxyUrl ?? '',
		placeholder: pool?.systemProxy ? `${t('proxy.placeholder')} (${pool.systemProxy})` : t('proxy.placeholder'),
		ariaLabel: t('aria.proxyInput'),
		saveLabel: t('proxy.save'),
		cancelLabel: t('cancel'),
		busy: accountActionBusy(acc, 'proxy'),
		onChange: (next) => setProxyInputs({ ...proxyInputs, [acc.id]: next }),
		onSave: () => void handlers.saveProxy(acc.id),
		onCancel: () => setEditingProxyId(null),
	});
}

export function renderCardWarmupNote(
	t: Translator,
	state: WarmupAccountState | undefined,
): unknown {
	if (state?.lastStatus !== 'failed') return null;
	const rawErr = state.lastError?.trim() ?? '';
	const compactErr = rawErr.length > 76 ? `${rawErr.slice(0, 75)}…` : rawErr;
	const label = compactErr ? t('warmup.cardFailedWithError', { error: compactErr }) : t('warmup.cardFailed');
	return notice('error', [h('span', { key: 'label' }, label)], {
		key: 'agy-card-warmup-note',
		className: 'agy-card-warmup-note agy-card-warmup-failed',
		title: rawErr || label,
	});
}

export function renderBankedResetsBar(
	t: Translator,
	acc: ManagedAccount,
	loadingAction: string | null,
	handlers: AccountsPanelHandlers,
): unknown {
	const resets = (acc.bankedResets ?? []).filter((r) => (r.remainingCount ?? 0) > 0 || r.claimable === true);
	if (resets.length === 0) return null;
	return h('div', { key: 'agy-banked-resets', className: 'agy-list' },
		...resets.map((r) => {
			const busy = loadingAction === `claimReset:${acc.id}:${r.resetId}`;
			const label = r.displayLabel || t('account.resetCardDefault');
			const countText = r.remainingCount !== undefined ? ` ×${r.remainingCount}` : '';
			return h('div', { key: r.resetId, className: 'agy-list-row' },
				h('span', null, `${label}${countText}`),
				handlers.claimResetCard ? h(Button, {
					disabled: busy || r.claimable === false,
					title: r.claimable === false ? (r.ineligibleReason || t('account.resetIneligible')) : t('account.resetClaimTitle'),
					onClick: () => void handlers.claimResetCard!(acc.id, r.resetId),
				}, busy ? Spinner() : null, t('account.resetClaim')) : null,
			);
		}),
	);
}
