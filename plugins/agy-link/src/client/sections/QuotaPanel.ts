// Quota presentation: the shared reset-countdown formatter and one family's
// 5h/weekly bars (brand mark, coloured progress, cooldown note). Module-level
// so the settings section and the Plugins-page dashboard render IDENTICAL
// quota visuals from one implementation.

import { bindVerificationAccountHint } from '../../common/action-url.ts';
import { effectiveFamilyCooldown, modelFamilyOf, type ManagedAccount, type ModelFamily } from '../../common/pool-types.ts';
import { isFamilyCooling, isFamilyInCooldown } from '../../common/quota-bench.ts';
import { computeQuotaPacing } from '../../common/quota-pacing.ts';
import type { AgyLocaleKey } from '../locales.ts';
import { h, useState } from '../react.ts';
import { brandIcon, FAMILY_BRAND } from '../icons.ts';
import { Button } from '../ui/Button.ts';
import { notice } from '../ui/Notice.ts';
import { Spinner } from '../ui/Spinner.ts';

export interface FamilyBarActions {
	isActive?: boolean;
	/** `isActive` came from the eligibility PREDICTION, not from a real use/pin. */
	predicted?: boolean;
	canSetActive?: boolean;
	settingActive?: boolean;
	clearingCooldown?: boolean;
	unactivated5h?: boolean;
	unactivatedWeekly?: boolean;
	onSetActive?: () => void;
	onClearCooldown?: () => void;
	lowQuotaCooldown?: boolean;
}

/**
 * Format reset timestamp into readable date/time + relative countdown.
 */
export function formatQuotaWindow(t: (key: AgyLocaleKey) => string, resetTimeStr?: string): {
	resetText: string;
	countdown: string;
	/** resetTime exists but is already in the past (window has rolled over). */
	expired: boolean;
} {
	if (!resetTimeStr) return { resetText: '', countdown: '', expired: false };
	try {
		const d = new Date(resetTimeStr);
		const diffMs = d.getTime() - Date.now();
		// A stale (already passed) resetTime means the window has ROLLED OVER —
		// the backend keeps reporting the previous boundary once the quota is
		// back at 100%, and a countdown into the past would be nonsense. Hide
		// the time but tell the caller so it can say "已重置" instead of a
		// mysterious blank (2026-10-16: every full 5h row lost its ↻ note).
		if (Number.isNaN(d.getTime()) || diffMs <= 0) return { resetText: '', countdown: '', expired: true };

		const totalMins = Math.ceil(diffMs / 60000);
		const days = Math.floor(totalMins / 1440);
		const hours = Math.floor((totalMins % 1440) / 60);
		const mins = totalMins % 60;
		const isWeekly = days >= 1;

		const countdown = days > 0
			? `${days}${t('duration.day')} ${hours}${t('duration.hour')}`
			: hours > 0 ? `${hours}${t('duration.hour')} ${mins}${t('duration.minute')}` : `${mins}${t('duration.minute')}`;
		const hh = d.getHours().toString().padStart(2, '0');
		const mm = d.getMinutes().toString().padStart(2, '0');
		const resetText = isWeekly
			? `${d.getMonth() + 1}/${d.getDate()} ${hh}:${mm} (${countdown})`
			: `${hh}:${mm} (${countdown})`;

		return { resetText, countdown, expired: false };
	} catch {
		return { resetText: '', countdown: '', expired: true };
	}
}

type QuotaLevel = 'none' | 'empty' | 'low' | 'ok';

function quotaLevel(pct: number): QuotaLevel {
	if (pct < 0) return 'none';
	if (pct <= 20) return 'empty';
	return pct <= 50 ? 'low' : 'ok';
}

const FIVE_H_MS = 5 * 3_600_000;
const SEVEN_D_MS = 7 * 24 * 3_600_000;

function describePacing(
	t: (key: AgyLocaleKey, vars?: Record<string, string | number>) => string,
	windowDurationMs: number,
	resetStr: string,
	rawFraction?: number,
	rawReset?: string,
	unactivated = false,
) {
	const pacing = typeof rawFraction === 'number'
		? computeQuotaPacing(rawFraction, rawReset, windowDurationMs, Date.now(), unactivated ? { unactivated: true } : undefined)
		: null;
	const paceLabel = pacing === null ? ''
		: pacing.status === 'surplus' ? t('quota.paceSurplus', { pct: Math.round(Math.abs(pacing.surplus) * 100) })
		: pacing.status === 'burning_fast' ? t('quota.paceFast', { pct: Math.round(Math.abs(pacing.surplus) * 100) })
		: pacing.status === 'on_track' ? t('quota.paceOnTrack')
		: pacing.status === 'unactivated' ? t('quota.unactivatedTitle')
		: '';
	const tooltipText = typeof rawFraction === 'number'
		? [`${(rawFraction * 100).toFixed(1)}%`, paceLabel, resetStr].filter(Boolean).join(', ')
		: resetStr || undefined;
	const fullWindowStart = typeof rawFraction === 'number' && rawFraction >= 0.999 && pacing !== null && pacing.elapsedFraction < 0.04;
	const showTimeMarker = pacing !== null && !fullWindowStart && (pacing.status === 'surplus' || pacing.status === 'on_track' || pacing.status === 'burning_fast');
	const markerLeftPct = showTimeMarker ? Math.max(2, Math.min(98, Math.round(pacing.timeRemainingFraction * 100))) : 0;
	return { pacing, tooltipText, showTimeMarker, markerLeftPct };
}

const renderLine = (
	t: (key: AgyLocaleKey, vars?: Record<string, string | number>) => string,
	windowName: string,
	percent: number,
	resetStr: string,
	resetAt: string,
	windowDurationMs: number,
	rawFraction?: number,
	rawReset?: string,
	isRefreshing = false,
	unactivated = false,
): unknown => {
	// Only animate shimmer while an active quota refresh is running — never pin
	// infinite animations on every static `—` (unreported) bar, which caused
	// Chromium/Electron scroll flicker across multi-account lists.
	const isShimmer = isRefreshing;
	const { pacing, tooltipText, showTimeMarker, markerLeftPct } = describePacing(t, windowDurationMs, resetStr, rawFraction, rawReset, unactivated);
	const note = pacing?.status === 'unactivated'
		? { text: t('quota.unactivated'), title: t('quota.unactivatedTitle') }
		: resetStr ? { text: resetStr, title: resetAt || resetStr } : null;
	return h('div', { className: 'agy-quota-line', 'data-level': quotaLevel(percent) },
		h('span', { className: 'agy-quota-label' }, windowName),
		h('div', { className: `agy-quota-track${isShimmer ? ' agy-shimmer-track' : ''}`, title: tooltipText },
			h('div', { className: 'agy-progress-fill', style: { width: `${Math.max(0, percent)}%` } }),
			showTimeMarker ? h('span', {
				className: 'agy-quota-marker',
				title: t('quota.timeMarkerTitle'),
				style: { left: `${markerLeftPct}%` },
			}) : null,
		),
		h('span', { className: 'agy-quota-pct', title: tooltipText }, percent < 0 ? '-' : `${percent}%`),
		h('span', { className: 'agy-quota-reset', title: note?.title }, note?.text),
	);
};

function formatCooldownCountdown(
	t: (key: AgyLocaleKey, vars?: Record<string, string | number>) => string,
	familyKey: 'google' | 'argon' | 'anthropic' | 'openai',
	acc: ManagedAccount,
	now: number,
): { badge: string; tip: string } {
	const cd = effectiveFamilyCooldown(acc, familyKey);
	if (cd && cd.cooldownUntil > now) {
		const mins = Math.max(1, Math.ceil((cd.cooldownUntil - now) / 60_000));
		const hours = Math.floor(mins / 60);
		const rem = mins % 60;
		const left = hours > 0 ? `${hours}${t('duration.hour')}${rem}${t('duration.minute')}` : `${mins}${t('duration.minute')}`;
		return { badge: `${t('status.cooldown')} (${left})`, tip: `${cd.reason} (${left})` };
	}
	return { badge: t('status.cooldown'), tip: t('status.cooldown') };
}

function renderFamilyHeaderActions(
	t: (key: AgyLocaleKey, vars?: Record<string, string | number>) => string,
	cooling: boolean,
	cooldownText: { badge: string; tip: string },
	familyActions?: FamilyBarActions,
): unknown {
	if (cooling) {
		return h('div', { className: 'agy-inline' },
			h('span', { key: 'cd-badge', className: 'agy-meta agy-muted', 'data-tone': 'warn', title: cooldownText.tip }, cooldownText.badge),
			familyActions?.onClearCooldown ? h(Button, {
				key: 'clear-cd',
				disabled: familyActions.clearingCooldown,
				onClick: familyActions.onClearCooldown,
			}, familyActions.clearingCooldown ? Spinner() : null, t('account.clearCooldown')) : null,
		);
	}
	if (familyActions?.isActive) {
		// A family with no real pin resolves to "who WOULD be picked", so say it is
		// predicted and offer the pin that makes it real.
		const predicted = familyActions.predicted === true;
		const badge = h('span', { key: 'fam-active', className: 'agy-status' },
			predicted ? null : h('span', { className: 'agy-pulse-dot', style: { background: 'var(--agy-status-ok)' } }),
			predicted ? t('account.predictedInUse') : t('status.inUse'),
		);
		if (!predicted) return badge;
		return h('div', { key: 'fam-predicted', className: 'agy-inline' },
			badge,
			familyActions.canSetActive && familyActions.onSetActive ? setActiveButton(t, familyActions) : null,
		);
	}
	if (familyActions?.canSetActive && familyActions.onSetActive) {
		return setActiveButton(t, familyActions);
	}
	return null;
}

/** The per-family "设为当前" pin, shared by the plain and predicted paths. */
function setActiveButton(
	t: (key: AgyLocaleKey) => string,
	familyActions: FamilyBarActions,
): unknown {
	return h(Button, {
		key: 'fam-set-active',
		disabled: familyActions.settingActive,
		onClick: familyActions.onSetActive,
	}, familyActions.settingActive ? Spinner() : null, familyActions.settingActive ? t('account.settingActive') : t('account.setActive'));
}

/**
 * One family's quota block: brand mark, per-family active/cooling controls,
 * and 5h/weekly bars with reset countdowns. Module-level so the settings
 * section and the Plugins-page dashboard render IDENTICAL quota visuals.
 */
export function renderFamilyQuotaBar(
	t: (key: AgyLocaleKey, vars?: Record<string, string | number>) => string,
	label: string,
	familyKey: 'google' | 'argon' | 'anthropic' | 'openai',
	acc: ManagedAccount,
	isRefreshing = false,
	familyActions?: FamilyBarActions,
): unknown {
	const info = acc.quotas[familyKey];
	const now = Date.now();
	const cooling = isFamilyCooling(acc, familyKey, now, familyActions?.lowQuotaCooldown !== false);
	const inLocalCooldown = isFamilyInCooldown(acc, familyKey, now);
	const cooldownText = inLocalCooldown
		? formatCooldownCountdown(t, familyKey, acc, now)
		: { badge: t('status.cooldown'), tip: t('status.cooldown') };

	// 5-Hour limit
	const has5h = typeof info?.remainingFraction === 'number' && Number.isFinite(info.remainingFraction);
	const pct5h = has5h ? Math.max(0, Math.min(100, Math.round(info!.remainingFraction! * 100))) : -1;
	const w5h = formatQuotaWindow(t, info?.resetTime);

	// Weekly limit
	const hasWeekly = typeof info?.weeklyFraction === 'number' && Number.isFinite(info.weeklyFraction);
	const pctWeekly = hasWeekly ? Math.max(0, Math.min(100, Math.round(info!.weeklyFraction! * 100))) : -1;
	const wWeekly = formatQuotaWindow(t, info?.weeklyResetTime);

	const note5h = w5h.resetText ? t('quota.resets', { time: w5h.countdown }) : staleResetNote(t, w5h.expired, has5h, pct5h, info?.updatedAt);
	const noteWeekly = wWeekly.resetText ? t('quota.resets', { time: wWeekly.countdown }) : staleResetNote(t, wWeekly.expired, hasWeekly, pctWeekly, info?.updatedAt);
	const unactivated5h = Boolean(familyActions?.unactivated5h);
	const unactivatedWeekly = Boolean(familyActions?.unactivatedWeekly);
	return h('div', {
		// Stable hook: tests and diagnostics need to count rendered buckets without
		// matching localized label text.
		'data-family': familyKey,
		className: 'agy-quota',
	},
		h('div', { className: 'agy-quota-head' },
			h('span', { className: 'agy-quota-name' }, brandIcon(FAMILY_BRAND[familyKey], 14), label),
			renderFamilyHeaderActions(t, cooling, cooldownText, familyActions),
		),
		// Hide the 5-hour row when a family is weekly-only (e.g. Free-tier Gemini or
		// dedicated Argon weekly bucket) so the card reflects the real quota structure.
		(has5h || (!hasWeekly && familyKey !== 'argon')) ? renderLine(t, t('quota.fiveHour'), pct5h, note5h, w5h.resetText, FIVE_H_MS, info?.remainingFraction, info?.resetTime, isRefreshing, unactivated5h) : null,
		renderLine(t, t('quota.weekly'), pctWeekly, noteWeekly, wWeekly.resetText, SEVEN_D_MS, info?.weeklyFraction, info?.weeklyResetTime, isRefreshing, unactivatedWeekly),
		renderModelPauses(t, acc, familyKey, now),
	);
}

/**
 * Model buckets that are paused while the family stays healthy — scoped strictly
 * to `familyKey` so Gemini image pauses do not bleed into Claude or GPT-OSS.
 */
function renderModelPauses(
	t: (key: AgyLocaleKey) => string,
	acc: ManagedAccount,
	familyKey: ModelFamily,
	now: number,
): unknown {
	const paused = Object.entries(acc.modelCooldowns ?? {})
		.filter(([model, cd]) => cd.cooldownUntil > now && modelFamilyOf(model) === familyKey)
		.sort(([a], [b]) => a.localeCompare(b));
	if (paused.length === 0) return null;
	const label = paused
		.map(([model, cd]) => `${model} (${new Date(cd.cooldownUntil).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })})`)
		.join(', ');
	return h('div', { className: 'agy-meta agy-muted', 'data-tone': 'warn' }, `${t('quota.modelPaused')}: ${label}`);
}

/**
 * Note for a quota row whose reset boundary is ALREADY IN THE PAST.
 *
 * A passed boundary means the window rolled over, so the stored fraction
 * describes the PREVIOUS window, not the current one. At 100% that is exactly
 * "reset · available". Below 100% the row used to render a bare percentage with
 * no time marker at all, which reads as a live figure — reported 2026-11-23 on
 * an account stuck at 91% whose 5-hour boundary had passed 33 hours earlier.
 */
function staleResetNote(
	t: (key: AgyLocaleKey, vars?: Record<string, string | number>) => string,
	expired: boolean,
	hasValue: boolean,
	percent: number,
	updatedAt?: number,
): string {
	if (!expired || !hasValue) return '';
	if (percent >= 100) return t('quota.windowReset');
	return typeof updatedAt === 'number' && updatedAt > 0
		? t('quota.windowResetStale', { time: formatSnapshotStamp(updatedAt) })
		: '';
}

/** Short absolute stamp for "this data is from …" notes (past tense). */
function formatSnapshotStamp(ms: number): string {
	const d = new Date(ms);
	const hh = d.getHours().toString().padStart(2, '0');
	const mm = d.getMinutes().toString().padStart(2, '0');
	return `${d.getMonth() + 1}/${d.getDate()} ${hh}:${mm}`;
}

/**
 * One-line "quota unavailable" note for an account whose last refresh produced
 * no authoritative snapshot.
 *
 * WHY (live 2026-11-19): `buildFamilyQuotas` deliberately keeps the previous
 * complete value when the summary failed — a partial fallback must never
 * overwrite good data — so a refused account renders yesterday's percentages
 * with nothing to say they are old. The user reported exactly that as "the
 * second account is stuck". The numbers stay honest; the freshness does not
 * get to hide.
 */
function CopyVerifyLinkButton(props: {
	t: (key: AgyLocaleKey, vars?: Record<string, string | number>) => string;
	url: string;
}): unknown {
	const { t, url } = props;
	const [copied, setCopied] = useState(false);
	const copy = () => {
		const clip = (globalThis as { navigator?: { clipboard?: { writeText(text: string): Promise<void> } } }).navigator?.clipboard;
		if (!clip) return;
		void clip.writeText(url).then(() => {
			setCopied(true);
			setTimeout(() => setCopied(false), 1800);
		}).catch(() => undefined);
	};
	return h(Button, { onClick: copy }, copied ? t('quota.verifyLinkCopied') : t('quota.copyVerifyLink'));
}

export function renderQuotaUnavailableNote(
	t: (key: AgyLocaleKey, vars?: Record<string, string | number>) => string,
	acc: ManagedAccount,
): unknown {
	const state = acc.quotaUnavailable;
	if (!state) return null;
	const stamps = Object.values(acc.quotas).map((q) => q?.updatedAt ?? 0).filter((ts) => ts > 0);
	const oldest = stamps.length > 0 ? Math.min(...stamps) : 0;
	// `no_summary_access` only DESCRIBES a free-tier shape when the account has no
	// 5-hour window at all. A paid account that already reported one is being
	// refused transiently; calling it "free-tier" contradicted its own Pro badge
	// and 5h bar in the SAME card (reported 2026-11-23).
	//
	// The 5h reading only counts as evidence while it is NEWER than the refusal:
	// a 5h bar frozen from before the account was refused says nothing about the
	// plan it has NOW (a lapsed Pro account keeps its old 100% row and would
	// otherwise be described as a refused paid account — reported 2026-11-23).
	const has5hEvidence = Object.values(acc.quotas).some(
		(q) => typeof q?.remainingFraction === 'number' && (q?.updatedAt ?? 0) > state.since,
	);
	const reasonKey = state.reason === 'no_summary_access' && has5hEvidence
		? 'quota.unavailable.no_summary_access_paid'
		: `quota.unavailable.${state.reason}`;
	const reason = t(reasonKey as AgyLocaleKey);
	const isCritical = state.reason === 'validation_required' || state.reason === 'tos_violation';
	const rawActionUrl = typeof state.actionUrl === 'string' && state.actionUrl.startsWith('https://') ? state.actionUrl : undefined;
	const actionUrl = rawActionUrl ? bindVerificationAccountHint(rawActionUrl, acc.email) : undefined;
	return notice(isCritical ? 'error' : 'warn', [
		h('span', { key: 'reason' }, `${t('quota.unavailableTitle')}: ${reason}`),
		actionUrl
			? h('a', { key: 'verify', href: actionUrl, target: '_blank', rel: 'noopener noreferrer' }, t('quota.verifyNow'))
			: null,
		actionUrl ? h(CopyVerifyLinkButton, { key: 'copy', t, url: actionUrl }) : null,
		oldest > 0
			? h('span', { key: 'since', className: 'agy-muted' }, t('quota.unavailableSince', { time: formatSnapshotStamp(oldest) }))
			: null,
	], { key: 'agy-quota-unavailable' });
}
