// Collapsible Antigravity ecosystem panel in Settings: lists primary/workspace
// plugins (with enable/disable toggle), MCP servers, custom agents, skills, and
// rules, and triggers on-demand multi-account sync.
import type { EcosystemSnapshot } from '../../common/ecosystem-types.ts';
import { getJson, postJson } from '../api.ts';
import type { Translator } from '../hooks/useTranslation.ts';
import { h, useEffect, useState } from '../react.ts';
import { uiIcon } from '../icons.ts';
import { Button } from '../ui/Button.ts';
import { rowCaption } from '../ui/Row.ts';
import { Switch } from '../ui/Switch.ts';
import type { ToastType } from '../ui/Toast.ts';

export interface EcosystemPanelProps {
	t: Translator;
	currentAgent: string;
	loadingAction: string | null;
	setCfg: (key: string, value: unknown) => Promise<void>;
	showToast: (text: string, type?: ToastType) => void;
	defaultExpanded?: boolean;
}

function groupHeading(text: string): unknown {
	return h('div', { className: 'agy-muted' }, text);
}

function entryLabel(name: string, source: string, description?: string): unknown {
	return h('div', null,
		h('div', { className: 'agy-truncate', title: `${name} (${source})` }, name),
		description ? h('div', { className: 'agy-muted agy-truncate', title: description }, description) : null,
	);
}

function renderPluginsGroup(
	t: Translator,
	snap: EcosystemSnapshot,
	busyId: string | null,
	onToggle: (id: string, enabled: boolean) => void,
): unknown {
	if (snap.plugins.length === 0) return null;
	return h('div', { className: 'agy-list' },
		groupHeading(t('eco.plugins', { count: snap.plugins.length })),
		...snap.plugins.map((p) => h('div', { key: 'pl-' + p.id, className: 'agy-list-row' },
			entryLabel(p.name, p.source, p.description),
			h(Switch, {
				checked: p.enabled,
				label: p.name,
				disabled: busyId === p.id,
				onChange: (next: boolean) => onToggle(p.id, next),
			}),
		)),
	);
}

function renderAgentsGroup(
	t: Translator,
	snap: EcosystemSnapshot,
	currentAgent: string,
	loadingAction: string | null,
	setCfg: (key: string, value: unknown) => Promise<void>,
): unknown {
	if (snap.agents.length === 0) return null;
	return h('div', { className: 'agy-list' },
		groupHeading(t('eco.agents', { count: snap.agents.length })),
		...snap.agents.map((a) => {
			const active = currentAgent.trim() === a.name;
			return h('div', { key: 'ag-' + a.name + ':' + a.source, className: 'agy-list-row' },
				entryLabel(a.name, a.source, a.description),
				h(Button, {
					variant: 'chip',
					pressed: active,
					disabled: loadingAction === 'config:agent',
					onClick: () => void setCfg('agent', active ? '' : a.name),
				}, active ? t('eco.activeAgent') : t('eco.useAgent')),
			);
		}),
	);
}

function renderCompactSummaryList(
	t: Translator,
	snap: EcosystemSnapshot,
): unknown {
	const items: unknown[] = [];
	const row = (key: string, label: string, names: readonly string[]): unknown =>
		h('div', { key, className: 'agy-list-row' },
			h('span', null, label),
			h('span', { className: 'agy-muted agy-truncate', title: names.join(', ') }, names.join(', ')),
		);
	if (snap.mcpServers.length > 0) {
		items.push(row('mcp', t('eco.mcp', { count: snap.mcpServers.length }), snap.mcpServers.map((m) => m.name)));
	}
	if (snap.skills.length > 0) {
		items.push(row('skills', t('eco.skills', { count: snap.skills.length }), snap.skills.map((s) => s.name)));
	}
	if (snap.rules.length > 0) {
		items.push(row('rules', t('eco.rules', { count: snap.rules.length }), snap.rules.map((r) => r.name)));
	}
	if (items.length === 0 && snap.plugins.length === 0 && snap.agents.length === 0) {
		items.push(h('div', { key: 'empty', className: 'agy-muted' }, t('eco.empty')));
	}
	return h('div', { className: 'agy-list' }, ...items);
}

export function EcosystemPanel(props: EcosystemPanelProps): unknown {
	const { t, currentAgent, loadingAction, setCfg, showToast, defaultExpanded = false } = props;
	const [expanded, setExpanded] = useState(defaultExpanded);
	const [snap, setSnap] = useState<EcosystemSnapshot | null>(null);
	const [syncing, setSyncing] = useState(false);
	const [togglingPlugin, setTogglingPlugin] = useState<string | null>(null);

	const loadSnapshot = async (): Promise<void> => {
		const data = await getJson<EcosystemSnapshot & { ok?: boolean }>('/plugins/agy-link/ecosystem');
		if (data && Array.isArray(data.plugins)) {
			setSnap(data);
		}
	};

	useEffect(() => {
		void loadSnapshot();
	}, []);

	const handleSync = async (): Promise<void> => {
		setSyncing(true);
		try {
			const res = await postJson('/plugins/agy-link/ecosystem/sync', {});
			if (res && res.ok) {
				if (res.snapshot) setSnap(res.snapshot as EcosystemSnapshot);
				const r = res.report as { syncedAccounts?: unknown[]; copiedFiles?: number; removedFiles?: number } | undefined;
				showToast(t('eco.synced', {
					accounts: Array.isArray(r?.syncedAccounts) ? r!.syncedAccounts.length : 0,
					copied: r?.copiedFiles ?? 0,
					removed: r?.removedFiles ?? 0,
				}), 'success');
			} else {
				showToast(t('eco.syncFailed'), 'warn');
			}
		} finally {
			setSyncing(false);
		}
	};

	const handleTogglePlugin = async (id: string, enabled: boolean): Promise<void> => {
		setTogglingPlugin(id);
		try {
			const res = await postJson('/plugins/agy-link/ecosystem/plugin', { id, enabled });
			if (res && res.ok && res.snapshot) {
				setSnap(res.snapshot as EcosystemSnapshot);
				showToast(t('eco.pluginToggled', { id }), 'success');
			} else {
				showToast(t('eco.toggleFailed'), 'warn');
			}
		} finally {
			setTogglingPlugin(null);
		}
	};

	const summary = snap ? [
		t('eco.plugins', { count: snap.plugins.length }),
		t('eco.mcp', { count: snap.mcpServers.length }),
		t('eco.agents', { count: snap.agents.length }),
		t('eco.skills', { count: snap.skills.length }),
		t('eco.rules', { count: snap.rules.length }),
	].join(', ') : t('eco.desc');

	return h('div', { className: 'agy-stack-sm' },
		h('div', { className: 'agy-row' },
			rowCaption(t('eco.heading'), summary),
			h('div', { className: 'agy-inline' },
				h(Button, { disabled: syncing, onClick: () => void handleSync() }, syncing ? t('eco.syncing') : t('eco.syncNow')),
				h(Button, {
					variant: 'ghost',
					'aria-expanded': expanded,
					onClick: () => {
						const next = !expanded;
						setExpanded(next);
						if (next && !snap) void loadSnapshot();
					},
				}, expanded ? t('eco.collapse') : t('eco.expand'), uiIcon(expanded ? 'chevronUp' : 'chevronDown', 14)),
			),
		),
		expanded && snap
			? h('div', { className: 'agy-stack-sm agy-stack-md' },
				renderPluginsGroup(t, snap, togglingPlugin, (id, en) => void handleTogglePlugin(id, en)),
				renderAgentsGroup(t, snap, currentAgent, loadingAction, setCfg),
				renderCompactSummaryList(t, snap),
			)
			: null,
	);
}
