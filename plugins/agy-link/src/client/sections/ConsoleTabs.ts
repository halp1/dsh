// Modular console tabs and card-grouped panels for SettingsSection.
// Separates high-frequency account/quota controls from model/orchestrator setup,
// translation/image assistants, and low-frequency runtime/ecosystem settings.
import type { AccountPoolData, ManagedAccount } from '../../common/pool-types.ts';
import type { AuthMode } from '../../common/routing-types.ts';
import type { QuotaFamily } from '../../common/quota-bench.ts';
import { isOrchestratorModel } from '../../common/orchestrator.ts';
import {
	catalogEfforts,
	geminiCatalogModels,
	translateEffortOptions,
	translateModelOptions,
	type EffortLabels,
} from '../config-options.ts';
import type { Translator } from '../hooks/useTranslation.ts';
import { h, useState } from '../react.ts';
import { isUiVisible, type CatalogModelView, type StatusPayload } from '../status.ts';
import { Button } from '../ui/Button.ts';
import { DisclosureButton } from '../ui/Disclosure.ts';
import { Row, rowCaption } from '../ui/Row.ts';
import { segGroup } from '../ui/SegGroup.ts';
import { Select } from '../ui/Select.ts';
import { Spinner } from '../ui/Spinner.ts';
import type { ToastType } from '../ui/Toast.ts';
import { AccountsPanel, type AccountsPanelHandlers } from './AccountsPanel.ts';
import { renderBtwRow } from './BtwSettingsRows.ts';
import { renderPoolWideCatalogRow } from './CatalogRows.ts';
import { ConversationsStorageRow } from './ConversationsStorageRow.ts';
import { EcosystemPanel } from './EcosystemPanel.ts';
import { renderImageRow } from './ImageSettingsRows.ts';
import { ModelsPanel } from './ModelsPanel.ts';
import { renderOrchestratorRows } from './OrchestratorSettingsRows.ts';
import { renderRoutingScheduleRows } from './RoutingPolicyRows.ts';
import {
	RuntimeControlsSection,
	renderBoolConfigRow,
	renderImageToolRow,
	renderSyncCustomizationsRow,
} from './RuntimeControlsRows.ts';
import { renderHeaderBadgeRow, renderOrchestrationVisibilityRows, renderTranslateVisibilityRows } from './VisibilityRows.ts';
import { WarmupStatusBar } from './WarmupStatusBar.ts';

export type ConsoleTabId = 'accounts' | 'models' | 'features' | 'runtime';

export interface ConsoleTabsProps {
	t: Translator;
	activeTab: ConsoleTabId;
	onSelectTab: (tab: ConsoleTabId) => void;
	status: StatusPayload;
	pool: AccountPoolData | undefined;
	accounts: ManagedAccount[];
	accountModels?: Readonly<Record<string, ReadonlyArray<CatalogModelView>>>;
	catalogModels: ReadonlyArray<CatalogModelView>;
	hiddenModelSet: Set<string>;
	selectedModelSet: Set<string>;
	loadingAction: string | null;
	effortLabels: EffortLabels;
	addAccountSection: unknown;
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
	optimisticActiveByFamily: Partial<Record<QuotaFamily, string>>;
	accountHandlers: AccountsPanelHandlers;
	setCfg: (key: string, value: unknown) => Promise<void>;
	setMode: (mode: string) => Promise<void>;
	setSelectedModels: (ids: ReadonlyArray<string>) => Promise<void>;
	setHiddenModels: (ids: ReadonlyArray<string>) => Promise<void>;
	copyImageCommand: () => void;
	showToast: (text: string, type?: ToastType) => void;
	addingAccount?: boolean;
	isWarmupAllBusy?: boolean;
	isRefreshAllBusy?: boolean;
	onAddAccount?: () => void;
	onWarmupAll?: () => void;
	onRefreshAll?: () => void;
}

function sectionCard(key: string, title: string, children: unknown[]): unknown {
	return h('section', { key, className: 'agy-group' },
		h('h3', { className: 'agy-group-title' }, title),
		h('div', { className: 'agy-card agy-rows' }, ...children),
	);
}

export function renderConsoleTabBar(params: {
	t: Translator;
	activeTab: ConsoleTabId;
	onSelectTab: (tab: ConsoleTabId) => void;
}): unknown {
	const { t, activeTab, onSelectTab } = params;
	const tabs: Array<{ id: ConsoleTabId; label: string }> = [
		{ id: 'accounts', label: t('tab.accounts') },
		{ id: 'models', label: t('tab.models') },
		{ id: 'features', label: t('tab.features') },
		{ id: 'runtime', label: t('tab.runtime') },
	];
	return h('div', { className: 'agy-console-tabs', role: 'tablist', 'aria-label': t('console.title') },
		...tabs.map((tab, idx) => {
			const active = activeTab === tab.id;
			const onKeyDown = (e: { key?: string; preventDefault?: () => void; currentTarget?: unknown }) => {
				let nextIdx: number | null = null;
				if (e.key === 'ArrowRight') nextIdx = (idx + 1) % tabs.length;
				else if (e.key === 'ArrowLeft') nextIdx = (idx - 1 + tabs.length) % tabs.length;
				else if (e.key === 'Home') nextIdx = 0;
				else if (e.key === 'End') nextIdx = tabs.length - 1;
				if (nextIdx === null) return;
				e.preventDefault?.();
				const nextTab = tabs[nextIdx]!;
				onSelectTab(nextTab.id);
				const parent = (e.currentTarget as { parentElement?: { querySelector?: (sel: string) => { focus?: () => void } | null } } | null)?.parentElement;
				parent?.querySelector?.(`[data-tab="${nextTab.id}"]`)?.focus?.();
			};
			return h('button', {
				key: tab.id,
				id: `agy-tab-${tab.id}`,
				type: 'button',
				role: 'tab',
				'aria-selected': active,
				'aria-controls': `agy-tabpanel-${tab.id}`,
				tabIndex: active ? 0 : -1,
				'data-tab': tab.id,
				className: 'agy-tab',
				onClick: () => onSelectTab(tab.id),
				onKeyDown,
			}, tab.label);
		}),
	);
}

function SlashDocsDisclosure(props: { t: Translator }): unknown {
	const { t } = props;
	const [open, setOpen] = useState(false);
	return h('div', { className: 'agy-rows' },
		h('div', { key: 'toggle' }, h(DisclosureButton, { open, label: t('slash.docsToggle'), onToggle: () => setOpen((v) => !v) })),
		...(open ? [
			h(Row, {
				key: 'slash-direct',
				left: rowCaption(t('slash.directTitle'), t('slash.directDesc')),
				right: h('code', { className: 'agy-code' }, t('slash.directList')),
			}),
			h(Row, {
				key: 'slash-meta',
				left: rowCaption(t('slash.metaTitle'), t('slash.metaDesc')),
				right: h('code', { className: 'agy-code' }, t('slash.metaList')),
			}),
		] : []),
	);
}

function renderAccountsToolbar(p: ConsoleTabsProps, count: number): unknown {
	const { t } = p;
	return h('div', { className: 'agy-toolbar' },
		h('h3', { className: 'agy-group-title' }, t('account.poolHeading', { count })),
		h('div', { className: 'agy-header-actions agy-inline' },
			(!p.addingAccount && p.onAddAccount) ? h(Button, { variant: 'primary', onClick: p.onAddAccount }, t('account.addCredential')) : null,
			p.onWarmupAll ? h(Button, {
				disabled: p.isWarmupAllBusy === true,
				onClick: p.onWarmupAll,
			}, ...(p.isWarmupAllBusy ? [Spinner(), t('header.warmingUp')] : [t('header.warmup')])) : null,
			p.onRefreshAll ? h(Button, {
				disabled: p.isRefreshAllBusy === true,
				onClick: p.onRefreshAll,
			}, ...(p.isRefreshAllBusy ? [Spinner(), t('header.refreshing')] : [t('header.refreshQuota')])) : null,
		),
	);
}

function renderAccountsTab(p: ConsoleTabsProps): unknown {
	const { t, status, pool, accounts, loadingAction, setCfg } = p;
	const curMode: AuthMode = status.authMode === 'gemini_api_key'
		? 'gemini_api_key'
		: (status.authMode === 'pool_fallback' ? 'pool_fallback' : 'google_pool');
	const geminiKeys = status.geminiKeyPool?.keys ?? [];
	const activeGeminiKeyId = status.geminiKeyPool?.activeKeyId ?? status.geminiKeyPool?.resolvedActiveKeyId;
	const pinnedGeminiKeyId = status.geminiKeyPool?.activeKeyId;
	const geminiKeyManualPinAt = status.geminiKeyPool?.manualPinAt;
	const totalCredentials = accounts.length + geminiKeys.length;

	return h('div', { className: 'agy-stack' },
		h('section', { className: 'agy-group' },
			renderAccountsToolbar(p, totalCredentials),
			h(WarmupStatusBar, { t, warmupState: status.warmupState ?? null, accounts }),
			p.addAccountSection,
			h(AccountsPanel, {
				t, pool, accounts, accountModels: p.accountModels, loadingAction,
				lowQuotaCooldown: status.lowQuotaCooldown !== false,
				quotaRefreshing: status.quotaRefreshing ?? [],
				warmupState: status.warmupState ?? null,
				proxyInputs: p.proxyInputs, setProxyInputs: p.setProxyInputs,
				editingProxyId: p.editingProxyId, setEditingProxyId: p.setEditingProxyId,
				aliasInputs: p.aliasInputs, setAliasInputs: p.setAliasInputs,
				editingAliasId: p.editingAliasId, setEditingAliasId: p.setEditingAliasId,
				expandedModels: p.expandedModels, toggleExpand: p.toggleExpand,
				optimisticActiveByFamily: p.optimisticActiveByFamily,
				geminiKeys,
				...(activeGeminiKeyId !== undefined ? { activeGeminiKeyId } : {}),
				...(pinnedGeminiKeyId !== undefined ? { pinnedGeminiKeyId } : {}),
				...(geminiKeyManualPinAt !== undefined ? { geminiKeyManualPinAt } : {}),
				...(status.poolSelectionPolicy !== undefined ? { poolSelectionPolicy: status.poolSelectionPolicy } : {}),
				...(status.credentialOrder !== undefined ? { credentialOrder: status.credentialOrder } : {}),
				authMode: curMode,
				handlers: p.accountHandlers,
			}),
		),
		sectionCard('pool-schedule', t('section.poolSchedule'), renderRoutingScheduleRows({ t, status, loadingAction, setCfg })),
	);
}

function renderDefaultEffortRow(p: ConsoleTabsProps, visibleCatalog: ReadonlyArray<CatalogModelView>): unknown {
	const { t, status, loadingAction, setCfg, effortLabels } = p;
	const value = status.defaultEffort ?? '';
	const levels = catalogEfforts(visibleCatalog);
	const configured = value.trim().toLowerCase();
	const shown = configured !== '' && !levels.includes(configured) ? [...levels, configured] : levels;
	return h(Row, {
		key: 'default-effort',
		left: rowCaption(t('config.defaultEffort'), t('config.defaultEffortDesc')),
		right: segGroup([
			h(Button, {
				variant: 'seg',
				pressed: value === '',
				disabled: loadingAction === 'config:defaultEffort',
				onClick: () => void setCfg('defaultEffort', ''),
			}, t('effort.auto')),
			...shown.map((level) => h(Button, {
				key: level,
				variant: 'seg',
				pressed: value === level,
				disabled: loadingAction === 'config:defaultEffort',
				onClick: () => void setCfg('defaultEffort', level),
			}, effortLabels.level(level))),
		]),
	});
}

function renderModelsTab(p: ConsoleTabsProps, visibleCatalog: ReadonlyArray<CatalogModelView>): unknown {
	const { t, status, hiddenModelSet, selectedModelSet, loadingAction, setCfg } = p;
	const showOrch = isUiVisible(status, 'showOrchestration');
	return h('div', { className: 'agy-stack' },
		sectionCard('model-catalog', t('section.modelCatalog'), [
			renderPoolWideCatalogRow({ t, status, loadingAction, setCfg }),
			h(ModelsPanel, {
				key: 'models',
				t, catalogModels: visibleCatalog, hiddenModelSet, selectedModelSet, loadingAction,
				setSelectedModels: p.setSelectedModels, setHiddenModels: p.setHiddenModels,
			}),
		]),
		sectionCard('thinking-orch', t('section.thinkingOrchestrator'), [
			renderDefaultEffortRow(p, visibleCatalog),
			...(showOrch ? renderOrchestratorRows(t, status, visibleCatalog, loadingAction, setCfg, p.effortLabels) : []),
		]),
	);
}

function renderFeaturesTab(p: ConsoleTabsProps, visibleCatalog: ReadonlyArray<CatalogModelView>): unknown {
	const { t, status, loadingAction, setCfg, effortLabels } = p;
	return h('div', { className: 'agy-stack' },
		sectionCard('translation', t('section.translation'), [
			renderBoolConfigRow({
				t,
				title: t('config.autoTranslate'),
				desc: t('config.autoTranslateDesc'),
				cfgKey: 'autoTranslate',
				value: status.autoTranslate === true,
				loadingAction,
				setCfg,
			}),
			h(Row, {
				key: 'tsl-model',
				left: rowCaption(t('config.translateModel')),
				right: h('div', { className: 'agy-inline' },
					h(Select, {
						value: status.translateModel ?? '',
						ariaLabel: t('config.translateModel'),
						title: t('config.translateModelDesc'),
						disabled: loadingAction === 'config:translateModel',
						onChange: (e: { target?: { value?: string } }) => void setCfg('translateModel', e?.target?.value ?? ''),
						options: translateModelOptions(status.translateModel ?? '', geminiCatalogModels(visibleCatalog), t('config.translateModelAuto')),
					}),
					h(Select, {
						value: status.translateEffort ?? '',
						ariaLabel: t('config.translateEffort'),
						title: t('config.translateEffortDesc'),
						disabled: loadingAction === 'config:translateEffort',
						onChange: (e: { target?: { value?: string } }) => void setCfg('translateEffort', e?.target?.value ?? ''),
						options: translateEffortOptions(status.translateEffort ?? '', effortLabels, status.translateModel ?? '', visibleCatalog),
					}),
				),
			}),
			...renderTranslateVisibilityRows({ t, status, loadingAction, setCfg }),
			renderBoolConfigRow({
				t,
				title: t('config.tslEnabled'),
				desc: t('config.tslEnabledDesc'),
				cfgKey: 'tslEnabled',
				value: status.tslEnabled !== false,
				loadingAction,
				setCfg,
			}),
		]),
		sectionCard('image-gen', t('section.imageGen'), [
			renderImageRow(t, status, visibleCatalog, loadingAction, setCfg, p.copyImageCommand, effortLabels),
			renderImageToolRow({ t, status, loadingAction, setCfg }),
		]),
		sectionCard('btw', t('section.btw'), [
			renderBtwRow(t, status, visibleCatalog, loadingAction, setCfg, effortLabels),
			renderBoolConfigRow({
				t,
				title: t('config.btwEnabled'),
				desc: t('config.btwEnabledDesc'),
				cfgKey: 'btwEnabled',
				value: status.btwEnabled !== false,
				loadingAction,
				setCfg,
			}),
		]),
		sectionCard('slash-commands', t('section.slashCommands'), [
			renderBoolConfigRow({
				t,
				title: t('config.slashCommandsEnabled'),
				desc: t('config.slashCommandsEnabledDesc'),
				cfgKey: 'slashCommandsEnabled',
				value: status.slashCommandsEnabled !== false,
				loadingAction,
				setCfg,
			}),
			h(SlashDocsDisclosure, { t }),
		]),
		sectionCard('ui-display', t('section.uiDisplay'), [
			renderHeaderBadgeRow({ t, status, loadingAction, setCfg }),
			...renderOrchestrationVisibilityRows({ t, status, loadingAction, setCfg }),
		]),
	);
}

function renderRuntimeTab(p: ConsoleTabsProps): unknown {
	const { t, status, loadingAction, setCfg, showToast } = p;
	return h('div', { className: 'agy-stack' },
		sectionCard('execution', t('section.execution'), [
			h(RuntimeControlsSection, {
				t, status, loadingAction, setCfg,
				exclude: { imageTool: true, syncCustomizations: true },
			}),
		]),
		sectionCard('ecosystem', t('section.ecosystem'), [
			renderSyncCustomizationsRow({ t, status, loadingAction, setCfg }),
			h(EcosystemPanel, {
				t, currentAgent: status.agent ?? '', loadingAction, setCfg, showToast,
				defaultExpanded: false,
			}),
			h(ConversationsStorageRow, { t, showToast }),
		]),
	);
}

export function renderConsoleTabContent(p: ConsoleTabsProps): unknown {
	const showOrch = isUiVisible(p.status, 'showOrchestration');
	const visibleCatalog = showOrch
		? p.catalogModels
		: p.catalogModels.filter((m) => !isOrchestratorModel(m.id));
	const bar = renderConsoleTabBar({
		t: p.t,
		activeTab: p.activeTab,
		onSelectTab: p.onSelectTab,
	});
	const body = p.activeTab === 'models'
		? renderModelsTab(p, visibleCatalog)
		: p.activeTab === 'features'
			? renderFeaturesTab(p, visibleCatalog)
			: p.activeTab === 'runtime'
				? renderRuntimeTab(p)
				: renderAccountsTab(p);
	return h('div', null,
		h('div', { className: 'agy-console-tabs-wrap' }, bar),
		h('div', {
			role: 'tabpanel',
			id: `agy-tabpanel-${p.activeTab}`,
			'aria-labelledby': `agy-tab-${p.activeTab}`,
			tabIndex: 0,
		}, body),
	);
}
