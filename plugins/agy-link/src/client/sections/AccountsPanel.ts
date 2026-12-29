// Account pool card list: per-account header (priority, status dot, actions,
// email/auth/dedicated-proxy badges) and per-family quota blocks (Gemini, Argon,
// Claude, GPT-OSS) where active selection and cooldown controls live.
//
// Rendering lives here; async actions come in as handlers from useAccounts so
// busy scoping and host-derived progress survive modal close/reopen.

import { resolveAccountVerificationUrl } from '../../common/action-url.ts';
import { accountHasFamilyAccess, buildAccountModelRows, type AccountModelDisplayItem } from '../../common/account-models.ts';
import { resolveUnifiedCredentialOrder } from '../../common/credential-order.ts';
import { accountHasArgon, argonSharesGoogleGroup, type AccountPlanTier, type AccountPoolData, type ManagedAccount } from '../../common/pool-types.ts';
import type { AuthMode, GeminiKeySavePayload, GeminiKeySummary, PoolSelectionPolicy } from '../../common/routing-types.ts';
import { renderDuplicateBadge } from './duplicate-badge.ts';
import { resolveFamilyActiveIds, resolveFamilyPinnedIds } from './active-account-ids.ts';
import { accountDisplayAlias as aliasOf, type AliasTranslator } from './account-alias.ts';
import { resolveAccountPlanTier } from '../../common/plan-tier.ts';
import {
	accountAuthState,
	isAccountFullyCooling,
	isFamilyCooling,
	type AccountAuthState,
	type QuotaFamily,
} from '../../common/quota-bench.ts';
import type { WarmupStatusSnapshot } from '../../common/warmup-types.ts';
import type { AgyLocaleKey } from '../locales.ts';
import type { CatalogModelView } from '../status.ts';
import { h } from '../react.ts';
import { uiIcon } from '../icons.ts';
import { DisclosureButton } from '../ui/Disclosure.ts';
import type { Translator } from '../hooks/useTranslation.ts';
import { renderFamilyQuotaBar, renderQuotaUnavailableNote } from './QuotaPanel.ts';
import {
	renderActionButtons,
	renderAliasEditor,
	renderBankedResetsBar,
	renderCardWarmupNote,
	renderChildModels,
	renderCollapsedHints,
	renderProxyEditor,
	type AccountsPanelHandlers,
} from './AccountCardParts.ts';
import { GeminiKeyCard } from './GeminiKeyCard.ts';

export type { AccountsPanelHandlers };

export interface AccountsPanelProps {
	t: Translator;
	pool: AccountPoolData | undefined;
	accounts: ManagedAccount[];
	accountModels?: Readonly<Record<string, ReadonlyArray<CatalogModelView>>>;
	loadingAction: string | null;
	/** Account ids the HOST reports as refreshing right now (survives modal close/reopen). */
	quotaRefreshing?: readonly string[];
	/** Live + last-run warmup status from the host. */
	warmupState?: WarmupStatusSnapshot | null;
	lowQuotaCooldown?: boolean;
	proxyInputs: Record<string, string>;
	setProxyInputs: (next: Record<string, string>) => void;
	editingProxyId: string | null;
	setEditingProxyId: (id: string | null) => void;
	aliasInputs: Record<string, string>;
	setAliasInputs: (next: Record<string, string>) => void;
	editingAliasId: string | null;
	setEditingAliasId: (id: string | null) => void;
	expandedModels: Record<string, boolean>;
	toggleExpand: (accId: string) => void;
	optimisticActiveId?: string | null;
	optimisticActiveByFamily?: Partial<Record<QuotaFamily, string>>;
	geminiKeys?: readonly GeminiKeySummary[];
	activeGeminiKeyId?: string;
	pinnedGeminiKeyId?: string;
	geminiKeyManualPinAt?: number;
	poolSelectionPolicy?: PoolSelectionPolicy;
	credentialOrder?: readonly string[];
	authMode?: AuthMode;
	handlers: AccountsPanelHandlers;
}

function resolveCardWarmupState(
	warmupState: WarmupStatusSnapshot | null | undefined,
	loadingAction: string | null,
	accId: string,
) {
	const curIdx = warmupState?.currentAccountId ? warmupState.activeAccountIds.indexOf(warmupState.currentAccountId) : -1;
	const accIdx = warmupState?.running ? warmupState.activeAccountIds.indexOf(accId) : -1;
	const isWarming = loadingAction === `warmup:${accId}` || (
		warmupState?.running === true && (
			warmupState.currentAccountId ? warmupState.currentAccountId === accId : (warmupState.scope === accId && accIdx >= 0)
		)
	);
	const isWarmupQueued = !isWarming
		&& warmupState?.running === true
		&& warmupState.scope === 'all'
		&& accIdx >= 0
		&& (curIdx < 0 || accIdx > curIdx);
	const accWarmup = warmupState?.accountStates?.[accId];
	const unactivated = new Set(accWarmup?.unactivatedWindows ?? []);
	return { isWarming, isWarmupQueued, accWarmup, unactivated };
}

/** One family's quota bar with its active/predicted/pinnable state resolved. */
function renderFamilyBar(params: {
	t: Translator
	label: string
	familyKey: QuotaFamily
	acc: ManagedAccount
	isSyncing: boolean
	now: number
	authRequired: boolean
	activeIds: Partial<Record<QuotaFamily, string>>
	pinnedIds: Partial<Record<QuotaFamily, string>>
	loadingAction: string | null
	unactivated: { has: (key: string) => boolean }
	handlers: AccountsPanelHandlers
	lowQuotaCooldown?: boolean
}): unknown {
	const { t, label, familyKey, acc, isSyncing, now, authRequired, activeIds, pinnedIds, loadingAction, unactivated, handlers, lowQuotaCooldown = true } = params
	const cooling = isFamilyCooling(acc, familyKey, now, lowQuotaCooldown)
	const isFamActive = Boolean(acc.enabled && !authRequired && !cooling && activeIds[familyKey] === acc.id)
	const isFamPinned = Boolean(isFamActive && pinnedIds[familyKey] === acc.id)
	// A prediction must be pinnable, otherwise the account serves a family
	// with no way to confirm it.
	return renderFamilyQuotaBar(t, label, familyKey, acc, isSyncing, {
		isActive: isFamActive,
		predicted: Boolean(isFamActive && !isFamPinned),
		canSetActive: Boolean(acc.enabled && !authRequired && !cooling && !isFamPinned),
		settingActive: loadingAction === `active:${acc.id}:${familyKey}`,
		clearingCooldown: loadingAction === `clearCooldown:${acc.id}:${familyKey}`,
		unactivated5h: unactivated.has(`${familyKey}:5h`),
		unactivatedWeekly: unactivated.has(`${familyKey}:weekly`),
		onSetActive: () => void handlers.setActiveAccount?.(acc.id, familyKey),
		onClearCooldown: () => void handlers.clearCooldown(acc.id, familyKey),
		lowQuotaCooldown,
	})
}

function renderOAuthAccountCard(params: {
	props: AccountsPanelProps;
	acc: ManagedAccount;
	accIndex: number;
	unifiedIndex: number;
	unifiedTotal: number;
	inactiveInStrategy: boolean;
	activeIds: Partial<Record<QuotaFamily, string>>;
	pinnedIds: Partial<Record<QuotaFamily, string>>;
	now: number;
}): unknown {
	const { props, acc, accIndex, unifiedIndex, unifiedTotal, inactiveInStrategy, activeIds, pinnedIds, now } = params;
	const {
		t, pool, accounts, accountModels, loadingAction, quotaRefreshing = [], warmupState, lowQuotaCooldown = props.lowQuotaCooldown !== false,
		proxyInputs, setProxyInputs, editingProxyId, setEditingProxyId, aliasInputs, setAliasInputs,
		editingAliasId, setEditingAliasId, expandedModels, toggleExpand, handlers,
	} = props;
	const accountActionBusy = (target: ManagedAccount, action: string): boolean => loadingAction === `${action}:${target.id}`;
	const authState = accountAuthState(acc);
	const isAuthRequired = authState !== 'healthy';
	const isFullyCooling = isAccountFullyCooling(acc, now, lowQuotaCooldown);
	const isSyncing = loadingAction === `refresh:${acc.id}` || (loadingAction === 'refresh:all' && acc.enabled) || quotaRefreshing.includes(acc.id);
	const { isWarming, isWarmupQueued, accWarmup, unactivated } = resolveCardWarmupState(warmupState, loadingAction, acc.id);
	const hasClaude = accountHasFamilyAccess(acc, 'anthropic', accountModels?.[acc.id], now);
	const hasOpenAi = accountHasFamilyAccess(acc, 'openai', accountModels?.[acc.id], now);
	const hasArgon = accountHasArgon(acc, undefined, accountModels?.[acc.id] !== undefined ? { source: 'discovered', models: accountModels[acc.id] } : undefined);
	const dot = accountDot(acc.enabled, authState, isAuthRequired, isFullyCooling);
	const isEditingProxy = editingProxyId === acc.id;
	const isEditingAlias = editingAliasId === acc.id;
	const isExpanded = expandedModels[acc.id] ?? false;

	const displayAlias = accountDisplayAlias(acc, accIndex, t);
	const childModels = buildAccountModelRows(acc, accountModels?.[acc.id]);
	const canExpand = hasClaude || hasOpenAi || childModels.length > 0;
	const renderQuotaBar = (label: string, familyKey: QuotaFamily): unknown =>
		renderFamilyBar({ t, label, familyKey, acc, isSyncing, now, authRequired: isAuthRequired, activeIds, pinnedIds, loadingAction, unactivated, handlers, lowQuotaCooldown });

	return h('div', { key: acc.id, className: 'agy-card agy-account agy-card-hover', 'data-off': !acc.enabled || inactiveInStrategy },
		renderCardHeader(t, acc, {
			isAuthRequired, authState, dot, isEditingProxy, isSyncing, isWarming, isWarmupQueued, isEditingAlias,
			inactiveInStrategy, displayAlias, accountModelIds: accountModels?.[acc.id]?.map((m) => m.id),
			accIndex, unifiedIndex, unifiedTotal, accounts, pool, loadingAction, accountActionBusy, handlers, setEditingProxyId, setEditingAliasId,
		}),
		h('div', { key: 'agy-body', className: 'agy-card-body' },
			renderQuotaUnavailableNote(t, acc),
			renderCardWarmupNote(t, accWarmup),
			renderBankedResetsBar(t, acc, loadingAction, handlers),
			renderQuotaBar('Gemini', 'google'),
			(!argonSharesGoogleGroup(acc) && hasArgon) ? renderQuotaBar('Argon', 'argon') : null,
			canExpand ? h(DisclosureButton, {
				open: isExpanded,
				label: [
					t((hasClaude || hasOpenAi) ? (isExpanded ? 'account.collapseOthers' : 'account.expandOthers') : (isExpanded ? 'account.collapseModels' : 'account.expandModels')),
					...renderCollapsedHints({ t, acc, hasClaude, hasOpenAi, isExpanded, now, lowQuotaCooldown: props.lowQuotaCooldown !== false }),
				],
				onToggle: () => toggleExpand(acc.id),
			}) : null,
			canExpand && isExpanded ? h('div', { key: 'expanded-details', className: 'agy-card-body', style: { marginTop: 0 } },
				hasClaude ? renderQuotaBar('Claude', 'anthropic') : null,
				hasOpenAi ? renderQuotaBar('GPT-OSS', 'openai') : null,
				childModels.length > 0 ? renderChildModels(t, childModels) : null,
			) : null,
		),
		isEditingAlias ? renderAliasEditor(t, acc, aliasInputs, setAliasInputs, setEditingAliasId, displayAlias, accountActionBusy, handlers) : null,
		isEditingProxy ? renderProxyEditor(t, acc, pool, proxyInputs, setProxyInputs, setEditingProxyId, accountActionBusy, handlers) : null,
	);
}

export function AccountsPanel(props: AccountsPanelProps): unknown {
	const {
		t, pool, accounts, loadingAction,
		optimisticActiveId, optimisticActiveByFamily,
		geminiKeys = [], activeGeminiKeyId, pinnedGeminiKeyId, geminiKeyManualPinAt,
		poolSelectionPolicy, credentialOrder, authMode, handlers,
	} = props;

	const activeIds = resolveFamilyActiveIds(pool, optimisticActiveByFamily, optimisticActiveId);
	const pinnedIds = resolveFamilyPinnedIds(pool, optimisticActiveByFamily, optimisticActiveId);
	const now = Date.now();
	const unified = resolveUnifiedCredentialOrder(accounts.map((a) => a.id), geminiKeys.map((k) => k.id), credentialOrder);
	const accountMap = new Map(accounts.map((a, accIndex) => [a.id, { acc: a, accIndex }]));
	const keyMap = new Map(geminiKeys.map((k) => [k.id, k]));
	const isManualFallback = authMode === 'pool_fallback' && poolSelectionPolicy === 'manual_order';
	const oauthGooglePinAt = Math.max(
		pool?.activeAccountIds?.google ? (pool.manualPinAt ?? 0) : 0,
		pool?.manualPinAtByFamily?.google ?? 0,
		pool?.manualPinAtByFamily?.argon ?? 0,
	);
	const keyPinAt = pinnedGeminiKeyId ? (geminiKeyManualPinAt ?? 0) : 0;
	const pinnedKey = pinnedGeminiKeyId ? keyMap.get(pinnedGeminiKeyId) : undefined;
	const pinnedKeyReady = Boolean(
		pinnedKey && pinnedKey.enabled && !pinnedKey.authInvalid && !(typeof pinnedKey.cooldownUntil === 'number' && pinnedKey.cooldownUntil > now),
	);
	const keyPreemptsGoogle = isManualFallback && !optimisticActiveByFamily?.google && !optimisticActiveId && pinnedKeyReady && keyPinAt > 0 && keyPinAt >= oauthGooglePinAt;
	if (keyPreemptsGoogle) {
		delete pinnedIds.google;
		delete activeIds.google;
	}
	const hasReadyOAuth = accounts.some((a) => a.enabled && accountAuthState(a) === 'healthy' && !isFamilyCooling(a, 'google', now, props.lowQuotaCooldown !== false));
	const unifiedTotal = unified.length;
	const isOAuthInactive = authMode === 'gemini_api_key';
	const isKeyInactive = authMode === undefined || authMode === 'google_pool';
	const keyBusy = loadingAction === 'config:geminiKey';
	const reorderBusy = loadingAction === 'pool:reorder';
	const saveKey = (payload: GeminiKeySavePayload): Promise<unknown> =>
		handlers.saveGeminiKey ? handlers.saveGeminiKey(payload) : Promise.resolve(false);
	const moveKey = handlers.moveCredential;

	return h('div', { className: 'agy-account-grid' }, ...unified.map((ref, unifiedIndex) => {
		if (ref.kind === 'gemini_key') {
			const entry = keyMap.get(ref.id);
			if (!entry) return null;
			const isKeyPinned = isManualFallback ? (keyPreemptsGoogle && entry.id === pinnedGeminiKeyId) : (entry.id === pinnedGeminiKeyId);
			const isKeyActive = isManualFallback ? (isKeyPinned || (!hasReadyOAuth && entry.id === activeGeminiKeyId)) : (entry.id === activeGeminiKeyId);
			return h(GeminiKeyCard, {
				key: ref.token,
				t,
				entry,
				unifiedIndex,
				unifiedTotal,
				isActive: isKeyActive,
				isPinned: isKeyPinned,
				inactiveInStrategy: isKeyInactive,
				busy: keyBusy,
				reorderBusy,
				onSave: saveKey,
				...(moveKey ? { onMove: moveKey } : {}),
			});
		}
		const found = accountMap.get(ref.id);
		if (!found) return null;
		return renderOAuthAccountCard({
			props,
			acc: found.acc,
			accIndex: found.accIndex,
			unifiedIndex,
			unifiedTotal,
			inactiveInStrategy: isOAuthInactive,
			activeIds,
			pinnedIds,
			now,
		});
	}));
}

function accountDot(enabled: boolean, authState: AccountAuthState, isAuthRequired: boolean, isFullyCooling: boolean): { color: string; label: AgyLocaleKey } {
	if (!enabled) return { color: 'var(--agy-status-muted)', label: 'status.disabled' };
	if (authState === 'review') return { color: 'var(--agy-status-warn)', label: 'status.authReview' };
	if (isFullyCooling) return { color: 'var(--agy-status-warn)', label: 'status.cooldown' };
	if (isAuthRequired) return { color: 'var(--agy-status-err)', label: 'status.authRequired' };
	return { color: 'var(--agy-status-ok)', label: 'status.ready' };
}

/** Card label: a generated default alias is re-rendered in the active locale. */
function accountDisplayAlias(acc: ManagedAccount, accIndex: number, t: Translator): string {
	return aliasOf(t as unknown as AliasTranslator, acc, accIndex);
}

interface CardHeaderCtx {
	isAuthRequired: boolean;
	authState: AccountAuthState;
	dot: { color: string; label: AgyLocaleKey };
	isEditingProxy: boolean;
	isEditingAlias: boolean;
	isSyncing: boolean;
	isWarming: boolean;
	isWarmupQueued: boolean;
	inactiveInStrategy: boolean;
	displayAlias: string;
	accountModelIds?: readonly string[];
	accIndex: number;
	unifiedIndex: number;
	unifiedTotal: number;
	accounts: ManagedAccount[];
	pool: AccountPoolData | undefined;
	loadingAction: string | null;
	accountActionBusy: (acc: ManagedAccount, action: string) => boolean;
	handlers: AccountsPanelHandlers;
	setEditingProxyId: (id: string | null) => void;
	setEditingAliasId: (id: string | null) => void;
}

function renderPlanTierBadge(t: Translator, tier: AccountPlanTier | undefined): unknown {
	if (!tier || tier === 'unknown') return null;
	return h('span', { key: 'plan', className: `agy-plan-badge agy-plan-${tier}` }, t(`plan.${tier}` as never));
}

function renderStatusBadges(t: Translator, acc: ManagedAccount, ctx: CardHeaderCtx): unknown[] {
	const { isAuthRequired, authState } = ctx;
	const planTier = resolveAccountPlanTier(acc, ctx.accountModelIds);
	// The badge must say which KIND of problem this is: only `relogin`/`tos` mean
	// "your login is gone". `review` is a flag awaiting proof, so it is amber and
	// tells the user the plugin is re-checking instead of begging for a re-login.
	const authLabel = authState === 'tos'
		? t('status.tosBanned')
		: authState === 'validation'
			? t('status.validationRequired')
			: authState === 'review'
				? t('status.authReview')
				: t('status.authRequired');
	const authTitle = authState === 'review'
		? `${acc.authError || authLabel}. ${t('status.authReviewHint')}`
		: (acc.authError || authLabel);
	const actionUrl = isAuthRequired ? resolveAccountVerificationUrl(acc) : undefined;
	return [
		acc.email ? h('span', { key: 'email', className: 'agy-card-email', title: acc.email }, acc.email) : null,
		renderPlanTierBadge(t, planTier),
		(acc.aiCreditsBalance !== undefined || acc.useG1Credits === true) ? h('span', { key: 'credits', title: t('account.creditsOverride') },
			acc.aiCreditsBalance !== undefined
				? t('account.creditsBadgeBalance', { count: acc.aiCreditsBalance })
				: t('account.creditsBadgeOn')) : null,
		(typeof acc.creditsCooldown?.cooldownUntil === 'number' && acc.creditsCooldown.cooldownUntil > Date.now()) ? h('span', {
			key: 'credits-cooling',
			className: 'agy-meta',
			'data-tone': 'warn',
			title: acc.creditsCooldown.reason || t('account.creditsCooling'),
		}, `${t('account.creditsCooling')} (${Math.max(1, Math.ceil((acc.creditsCooldown.cooldownUntil - Date.now()) / 60_000))}m)`) : null,
		// Shown only when this account overrides the global proxy.
		acc.proxyUrl ? h('span', { key: 'proxy', title: acc.proxyUrl }, t('status.proxy')) : null,
		isAuthRequired ? h(actionUrl ? 'a' : 'span', {
			key: 'auth',
			className: 'agy-meta',
			'data-tone': authState === 'review' ? 'warn' : 'error',
			...(actionUrl ? { href: actionUrl, target: '_blank', rel: 'noopener noreferrer' } : {}),
			title: authTitle,
		}, uiIcon('alert', 14), authLabel) : null,
		!acc.enabled ? h('span', { key: 'disabled' }, t('status.disabled')) : null,
		ctx.inactiveInStrategy ? h('span', { key: 'inactive' }, t('credential.inactiveInStrategy')) : null,
		renderDuplicateBadge(t, acc, ctx.accounts),
	];
}

function renderHeaderBadges(t: Translator, acc: ManagedAccount, ctx: CardHeaderCtx): unknown {
	const { dot, displayAlias, unifiedIndex, unifiedTotal, isEditingAlias, setEditingAliasId } = ctx;
	const priorityNum = unifiedIndex + 1;
	return h('div', { className: 'agy-card-title-cluster' },
		unifiedTotal > 1 ? h('span', {
			className: 'agy-card-rank',
			title: t('account.priorityTitle', { num: priorityNum }),
		}, priorityNum) : null,
		h('span', { className: 'agy-pulse-dot', role: 'img', 'aria-label': t(dot.label), title: t(dot.label), style: { background: dot.color } }),
		h('span', {
			className: 'agy-card-alias',
			title: t('account.renameTitle'),
			// Inline rename: the label is the affordance, with no separate button.
			onClick: () => setEditingAliasId(isEditingAlias ? null : acc.id),
			onKeyDown: (e: { key?: string; preventDefault?: () => void }) => {
				if (e.key === 'Enter' || e.key === ' ') {
					e.preventDefault?.();
					setEditingAliasId(isEditingAlias ? null : acc.id);
				}
			},
			role: 'button',
			tabIndex: 0,
		}, displayAlias),
	);
}

function renderMetaRow(t: Translator, acc: ManagedAccount, ctx: CardHeaderCtx): unknown {
	const badges = renderStatusBadges(t, acc, ctx).filter(Boolean);
	if (badges.length === 0) return null;
	return h('div', { className: 'agy-card-meta' }, ...badges);
}

function renderCardHeader(t: Translator, acc: ManagedAccount, ctx: CardHeaderCtx): unknown {
	const {
		isEditingProxy, isEditingAlias, isAuthRequired, isSyncing, isWarming, isWarmupQueued, displayAlias, accIndex, unifiedIndex, unifiedTotal, accounts, pool, loadingAction, accountActionBusy, handlers, setEditingProxyId, setEditingAliasId,
	} = ctx;
	return h('div', { className: 'agy-card-header' },
		h('div', { className: 'agy-card-head' },
			renderHeaderBadges(t, acc, ctx),
			renderActionButtons(t, acc, {
				accIndex, unifiedIndex, unifiedTotal, accounts, isEditingProxy, isEditingAlias, isAuthRequired, isSyncing, isWarming, isWarmupQueued, displayAlias,
				pool, loadingAction, accountActionBusy, handlers, setEditingProxyId, setEditingAliasId,
			}),
		),
		renderMetaRow(t, acc, ctx),
	);
}
