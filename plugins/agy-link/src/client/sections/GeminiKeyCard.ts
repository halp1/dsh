// Peer card & add-form for Gemini Developer API Keys rendered alongside
// Google OAuth accounts inside the unified AccountsPanel credential grid.
import { credentialTokenForKey } from '../../common/credential-order.ts';
import type { GeminiKeySavePayload, GeminiKeySummary } from '../../common/routing-types.ts';
import { win } from '../api.ts';
import type { Translator } from '../hooks/useTranslation.ts';
import { uiIcon } from '../icons.ts';
import { h, useEffect, useRef, useState } from '../react.ts';
import { Button } from '../ui/Button.ts';
import { registerEscapeHandler } from '../ui/Modal.ts';
import { Spinner } from '../ui/Spinner.ts';

export interface AddGeminiKeyFormProps {
	t: Translator;
	busy: boolean;
	onSave: (payload: GeminiKeySavePayload) => Promise<unknown>;
	onCancel: () => void;
}

export interface GeminiKeyCardProps {
	t: Translator;
	entry: GeminiKeySummary;
	unifiedIndex: number;
	unifiedTotal: number;
	isActive: boolean;
	isPinned?: boolean;
	inactiveInStrategy: boolean;
	busy: boolean;
	reorderBusy: boolean;
	onSave: (payload: GeminiKeySavePayload) => Promise<unknown>;
	onMove?: (token: string, delta: number) => Promise<void>;
}

function formatKeyWait(until: number, now: number): string {
	const sec = Math.max(1, Math.ceil((until - now) / 1000));
	if (sec < 60) return `${sec}s`;
	return `${Math.ceil(sec / 60)}m`;
}

function keyStatusMeta(t: Translator, key: GeminiKeySummary, now: number): { color: string; label: string; cooling: boolean } {
	if (!key.enabled) return { color: 'var(--agy-status-muted)', label: t('geminiKey.statusDisabled'), cooling: false };
	if (key.authInvalid) return { color: 'var(--agy-status-err)', label: t('geminiKey.statusInvalid'), cooling: false };
	if (typeof key.cooldownUntil === 'number' && key.cooldownUntil > now) {
		return { color: 'var(--agy-status-warn)', label: `${t('geminiKey.statusCooling')} (${formatKeyWait(key.cooldownUntil, now)})`, cooling: true };
	}
	return { color: 'var(--agy-status-ok)', label: t('geminiKey.statusReady'), cooling: false };
}

function KeyDraftFields(opts: {
	t: Translator;
	aliasDraft: string;
	setAliasDraft: (v: string) => void;
	keyDraft: string;
	setKeyDraft: (v: string) => void;
	baseDraft: string;
	setBaseDraft: (v: string) => void;
	proxyDraft: string;
	setProxyDraft: (v: string) => void;
	isEdit: boolean;
}): unknown {
	const { t, isEdit } = opts;
	return h('div', { className: 'agy-field-grid' },
		h('label', { className: 'agy-field' }, t('geminiKey.aliasLabel'), h('input', {
			type: 'text',
			className: 'agy-input',
			value: opts.aliasDraft,
			placeholder: t('geminiKey.aliasPlaceholder'),
			onChange: (e: { target?: { value?: string } }) => opts.setAliasDraft(e?.target?.value ?? ''),
		})),
		h('label', { className: 'agy-field' }, t('geminiKey.keyLabel'), h('input', {
			type: 'password',
			autoComplete: 'off',
			className: 'agy-input',
			value: opts.keyDraft,
			placeholder: isEdit ? t('geminiKey.replaceKeyPlaceholder') : t('geminiKey.keyPlaceholder'),
			'aria-label': t('geminiKey.keyLabel'),
			onChange: (e: { target?: { value?: string } }) => opts.setKeyDraft(e?.target?.value ?? ''),
		})),
		h('label', { className: 'agy-field' }, t('geminiKey.baseUrlLabel'), h('input', {
			type: 'url',
			className: 'agy-input',
			value: opts.baseDraft,
			placeholder: t('geminiKey.baseUrlPlaceholder'),
			onChange: (e: { target?: { value?: string } }) => opts.setBaseDraft(e?.target?.value ?? ''),
		})),
		h('label', { className: 'agy-field' }, t('geminiKey.proxyLabel'), h('input', {
			type: 'text',
			className: 'agy-input',
			value: opts.proxyDraft,
			placeholder: t('geminiKey.proxyPlaceholder'),
			onChange: (e: { target?: { value?: string } }) => opts.setProxyDraft(e?.target?.value ?? ''),
		})),
	);
}

/** Add-credential sub-form for creating a new Gemini API Key card. */
export function AddGeminiKeyForm(props: AddGeminiKeyFormProps): unknown {
	const { t, busy, onSave, onCancel } = props;
	const [aliasDraft, setAliasDraft] = useState('');
	const [keyDraft, setKeyDraft] = useState('');
	const [baseDraft, setBaseDraft] = useState('');
	const [proxyDraft, setProxyDraft] = useState('');
	const canSubmit = !busy && keyDraft.trim() !== '';

	const submit = async (): Promise<void> => {
		if (!canSubmit) return;
		const res = await onSave({
			action: 'add',
			apiKey: keyDraft.trim(),
			alias: aliasDraft.trim(),
			baseUrl: baseDraft.trim(),
			proxyUrl: proxyDraft.trim(),
		});
		if (res !== false) {
			setAliasDraft('');
			setKeyDraft('');
			setBaseDraft('');
			setProxyDraft('');
			onCancel();
		}
	};

	return h('div', { className: 'agy-stack-sm' },
		h('div', { className: 'agy-muted' }, t('geminiKey.desc')),
		KeyDraftFields({
			t,
			aliasDraft, setAliasDraft,
			keyDraft, setKeyDraft,
			baseDraft, setBaseDraft,
			proxyDraft, setProxyDraft,
			isEdit: false,
		}),
		h('div', { className: 'agy-inline' },
			h(Button, { variant: 'primary', disabled: !canSubmit, onClick: () => void submit() },
				busy ? Spinner() : null, busy ? t('proxy.save') : t('geminiKey.addBtn')),
			h(Button, { disabled: busy, onClick: onCancel }, t('cancel')),
		),
	);
}

function KeyCardOverflowMenu(props: {
	t: Translator;
	entry: GeminiKeySummary;
	unifiedIndex: number;
	unifiedTotal: number;
	busy: boolean;
	reorderBusy: boolean;
	editing: boolean;
	onToggleEdit: () => void;
	onSave: (payload: GeminiKeySavePayload) => Promise<unknown>;
	onMove?: (token: string, delta: number) => Promise<void>;
}): unknown {
	const { t, entry, unifiedIndex, unifiedTotal, busy, reorderBusy, onToggleEdit, onSave, onMove } = props;
	const [open, setOpen] = useState(false);
	const wrapRef = useRef<HTMLElement | null>(null);
	const token = credentialTokenForKey(entry.id);

	useEffect(() => {
		if (!open) return () => undefined;
		const doc = (win as unknown as {
			document?: {
				addEventListener?: (type: string, fn: (e: unknown) => void) => void;
				removeEventListener?: (type: string, fn: (e: unknown) => void) => void;
			};
		}).document;
		const unregisterEscape = registerEscapeHandler(() => setOpen(false));
		const onKey = (e: unknown): void => {
			const ev = e as { key?: string; defaultPrevented?: boolean; preventDefault?: () => void; stopPropagation?: () => void } | null;
			if (ev?.key === 'Escape' && !ev.defaultPrevented) {
				ev.preventDefault?.();
				ev.stopPropagation?.();
				setOpen(false);
			}
		};
		const onDown = (e: unknown): void => {
			const target = (e as { target?: unknown } | null)?.target;
			const node = wrapRef.current as { contains?: (n: unknown) => boolean } | null;
			if (node && node.contains?.(target) !== true) setOpen(false);
		};
		doc?.addEventListener?.('keydown', onKey);
		doc?.addEventListener?.('mousedown', onDown);
		return () => {
			unregisterEscape();
			doc?.removeEventListener?.('keydown', onKey);
			doc?.removeEventListener?.('mousedown', onDown);
		};
	}, [open]);

	const item = (
		key: string,
		label: string,
		onClick: () => void,
		opts?: { disabled?: boolean; danger?: boolean; ariaLabel?: string },
	): unknown => h('button', {
		key,
		type: 'button',
		role: 'menuitem',
		className: 'agy-overflow-item',
		disabled: opts?.disabled,
		...(opts?.danger ? { 'data-danger': 'true' } : {}),
		...(opts?.ariaLabel ? { 'aria-label': opts.ariaLabel } : {}),
		onClick: () => {
			setOpen(false);
			onClick();
		},
	}, h('span', null, label));

	return h('div', {
		className: 'agy-overflow-wrap',
		ref: (el: HTMLElement | null) => { wrapRef.current = el; },
	},
		h(Button, {
			variant: 'icon',
			title: t('account.moreActions'),
			'aria-label': t('account.moreActions'),
			'aria-haspopup': 'menu',
			'aria-expanded': open,
			onClick: () => setOpen((v) => !v),
		}, uiIcon('more', 16)),
		open ? h('div', { className: 'agy-overflow-menu', role: 'menu', 'aria-label': entry.alias },
			item('edit', t('geminiKey.editBtn'), onToggleEdit, { disabled: busy }),
			(unifiedTotal > 1 && onMove) ? h('div', { key: 'sep1', className: 'agy-overflow-sep' }) : null,
			(unifiedTotal > 1 && onMove) ? item('move-up', t('account.moveUp'), () => void onMove(token, -1), {
				disabled: unifiedIndex === 0 || reorderBusy,
				ariaLabel: t('account.moveUp'),
			}) : null,
			(unifiedTotal > 1 && onMove) ? item('move-down', t('account.moveDown'), () => void onMove(token, 1), {
				disabled: unifiedIndex >= unifiedTotal - 1 || reorderBusy,
				ariaLabel: t('account.moveDown'),
			}) : null,
			h('div', { key: 'sep2', className: 'agy-overflow-sep' }),
			item('toggle-en', entry.enabled ? t('account.disable') : t('account.enable'),
				() => void onSave({ action: 'enable', id: entry.id, enabled: !entry.enabled }), { disabled: busy }),
			item('remove', t('account.removeTitle'),
				() => void onSave({ action: 'remove', id: entry.id }),
				{ danger: true, disabled: busy, ariaLabel: t('account.removeTitle') }),
		) : null,
	);
}

/** Peer credential card for a single Gemini API Key in the unified credential grid. */
export function GeminiKeyCard(props: GeminiKeyCardProps): unknown {
	const { t, entry, unifiedIndex, unifiedTotal, isActive, isPinned, inactiveInStrategy, busy, reorderBusy, onSave, onMove } = props;
	const now = Date.now();
	const meta = keyStatusMeta(t, entry, now);
	const isActiveCard = isActive && !inactiveInStrategy && entry.enabled && !entry.authInvalid && !meta.cooling;
	const isPinnedCard = (isPinned ?? isActive) && !inactiveInStrategy && entry.enabled && !entry.authInvalid && !meta.cooling;
	const canActivate = entry.enabled && !entry.authInvalid && !meta.cooling && !isPinnedCard && !inactiveInStrategy;
	const [editing, setEditing] = useState(false);
	const [aliasDraft, setAliasDraft] = useState(entry.alias);
	const [keyDraft, setKeyDraft] = useState('');
	const [baseDraft, setBaseDraft] = useState(entry.baseUrl ?? '');
	const [proxyDraft, setProxyDraft] = useState(entry.proxyUrl ?? '');

	const openEditor = (): void => {
		if (editing) { setEditing(false); return; }
		setAliasDraft(entry.alias);
		setKeyDraft('');
		setBaseDraft(entry.baseUrl ?? '');
		setProxyDraft(entry.proxyUrl ?? '');
		setEditing(true);
	};

	const saveEdit = async (): Promise<void> => {
		const res = await onSave({
			action: 'update',
			id: entry.id,
			alias: aliasDraft.trim(),
			baseUrl: baseDraft.trim(),
			proxyUrl: proxyDraft.trim(),
			...(keyDraft.trim() !== '' ? { apiKey: keyDraft.trim() } : {}),
		});
		if (res !== false) setEditing(false);
	};

	return h('div', { key: `gkey:${entry.id}`, className: 'agy-card agy-account agy-card-hover', 'data-off': !entry.enabled || inactiveInStrategy },
		h('div', { className: 'agy-card-header' },
			h('div', { className: 'agy-card-head' },
				h('div', { className: 'agy-card-title-cluster' },
					unifiedTotal > 1 ? h('span', {
						className: 'agy-card-rank',
						title: t('account.priorityTitle', { num: unifiedIndex + 1 }),
					}, unifiedIndex + 1) : null,
					h('span', { className: 'agy-pulse-dot', role: 'img', 'aria-label': meta.label, title: entry.authError || entry.cooldownReason || meta.label, style: { background: meta.color } }),
					h('span', { className: 'agy-card-alias' }, entry.alias),
				),
				h('div', { className: 'agy-card-actions' },
					canActivate ? h(Button, {
						disabled: busy,
						onClick: () => void onSave({ action: 'set-active', id: entry.id }),
					}, t('geminiKey.setActive')) : null,
					(meta.cooling || entry.authInvalid) ? h(Button, {
						disabled: busy,
						onClick: () => void onSave({ action: 'clear-cooldown', id: entry.id }),
					}, t('geminiKey.clearCooldown')) : null,
					h(Button, { variant: 'ghost', disabled: busy, onClick: openEditor }, t('geminiKey.editBtn')),
					h(KeyCardOverflowMenu, {
						t, entry, unifiedIndex, unifiedTotal, busy, reorderBusy, editing,
						onToggleEdit: openEditor, onSave, ...(onMove ? { onMove } : {}),
					}),
				),
			),
			h('div', { className: 'agy-card-meta' },
				h('span', null, t('credential.typeApiKey')),
				h('span', { className: 'agy-code' }, entry.masked),
				meta.cooling || entry.authInvalid ? h('span', { className: 'agy-meta', 'data-tone': entry.authInvalid ? 'error' : 'warn' }, meta.label) : null,
				isActiveCard ? h('span', null, t('geminiKey.activeBadge')) : null,
				inactiveInStrategy ? h('span', null, t('credential.inactiveInStrategy')) : null,
				entry.baseUrl ? h('span', { title: entry.baseUrl }, 'URL') : null,
				entry.proxyUrl ? h('span', { title: entry.proxyUrl }, t('status.proxy')) : null,
			),
		),
		h('div', { className: 'agy-card-body' },
			h('div', { className: 'agy-muted' }, t('geminiKey.cardScopeHint')),
			editing ? h('div', { className: 'agy-stack-sm' },
				KeyDraftFields({
					t,
					aliasDraft, setAliasDraft,
					keyDraft, setKeyDraft,
					baseDraft, setBaseDraft,
					proxyDraft, setProxyDraft,
					isEdit: true,
				}),
				h('div', { className: 'agy-inline' },
					h(Button, { variant: 'primary', disabled: busy, onClick: () => void saveEdit() }, t('proxy.save')),
					h(Button, { disabled: busy, onClick: () => setEditing(false) }, t('cancel')),
				),
			) : null,
		),
	);
}
