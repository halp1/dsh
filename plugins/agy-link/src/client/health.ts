// Shared health-state calculation used by BOTH the conversation header badge
// (SessionStatus) and the console header (SettingsSection / ConsoleDialog) so
// both surfaces always agree on ready / warning / error / unauthenticated state.
import { isAccountCriticalAuth, isAccountFullyCooling } from '../common/quota-bench.ts';
import type { ManagedAccount } from '../common/pool-types.ts';
import type { GeminiKeySummary } from '../common/routing-types.ts';
import type { StatusPayload } from './status.ts';

export type ConsoleHealthState = 'loading' | 'ready' | 'warn' | 'error' | 'needsAuth';

export interface ConsoleHealth {
	state: ConsoleHealthState;
	color: string;
	isReady: boolean;
}

function isKeyHealthy(key: GeminiKeySummary, now: number): boolean {
	if (!key.enabled || key.authInvalid === true) return false;
	return !(typeof key.cooldownUntil === 'number' && key.cooldownUntil > now);
}

function isAccountCreditsAvailable(acc: ManagedAccount, globalCredits: boolean, now: number): boolean {
	if (!acc.enabled || isAccountCriticalAuth(acc)) return false;
	const allowed = acc.useG1Credits !== undefined ? acc.useG1Credits : globalCredits;
	if (!allowed) return false;
	if (typeof acc.aiCreditsBalance === 'number' && acc.aiCreditsBalance <= 0) return false;
	const cdUntil = acc.creditsCooldown?.cooldownUntil;
	return !(typeof cdUntil === 'number' && cdUntil > now);
}

function hasHealthyFallbackKey(status: StatusPayload, now: number): boolean {
	const keys = status.geminiKeyPool?.keys;
	if (keys && keys.length > 0) return keys.some((k) => isKeyHealthy(k, now));
	return status.geminiKeyPool === undefined && Boolean(status.geminiApiKey?.configured);
}

export function resolveConsoleHealth(status: StatusPayload | null, now = Date.now()): ConsoleHealth {
	if (status === null) {
		return { state: 'loading', color: 'var(--agy-status-muted)', isReady: false };
	}
	if (status.dormantReason) {
		return { state: 'warn', color: 'var(--agy-status-warn)', isReady: false };
	}
	const keys = status.geminiKeyPool?.keys;
	if (status.authMode === 'gemini_api_key') {
		if (keys && keys.length > 0) {
			if (keys.some((k) => isKeyHealthy(k, now))) {
				return { state: 'ready', color: 'var(--agy-status-ok)', isReady: true };
			}
			const enabledKeys = keys.filter((k) => k.enabled);
			if (enabledKeys.length > 0 && enabledKeys.every((k) => k.authInvalid === true)) {
				return { state: 'error', color: 'var(--agy-status-err)', isReady: false };
			}
			return { state: 'warn', color: 'var(--agy-status-warn)', isReady: false };
		}
		if (status.geminiApiKey?.configured) {
			return { state: 'ready', color: 'var(--agy-status-ok)', isReady: true };
		}
		return { state: 'needsAuth', color: 'var(--agy-status-warn)', isReady: false };
	}
	const accounts = status.pool?.accounts ?? [];
	const enabled = accounts.filter((a) => a.enabled);
	const healthyL1 = enabled.filter((a) => !isAccountCriticalAuth(a) && !isAccountFullyCooling(a, now, status.lowQuotaCooldown !== false));
	if (healthyL1.length > 0) {
		return { state: 'ready', color: 'var(--agy-status-ok)', isReady: true };
	}
	const globalCredits = status.useG1Credits === true;
	if (enabled.some((a) => isAccountCreditsAvailable(a, globalCredits, now))) {
		return { state: 'ready', color: 'var(--agy-status-ok)', isReady: true };
	}
	if (status.authMode === 'pool_fallback' && hasHealthyFallbackKey(status, now)) {
		return { state: 'ready', color: 'var(--agy-status-ok)', isReady: true };
	}
	if (accounts.length === 0 && status.auth?.phase === 'ok') {
		return { state: 'ready', color: 'var(--agy-status-ok)', isReady: true };
	}
	if (enabled.length > 0 && enabled.every((a) => isAccountCriticalAuth(a))) {
		return { state: 'error', color: 'var(--agy-status-err)', isReady: false };
	}
	if (accounts.length > 0) {
		return { state: 'warn', color: 'var(--agy-status-warn)', isReady: false };
	}
	if (status.authMode === 'pool_fallback' && keys && keys.length > 0) {
		const enabledKeys = keys.filter((k) => k.enabled);
		if (enabledKeys.length > 0 && enabledKeys.every((k) => k.authInvalid === true)) {
			return { state: 'error', color: 'var(--agy-status-err)', isReady: false };
		}
		return { state: 'warn', color: 'var(--agy-status-warn)', isReady: false };
	}
	return { state: 'needsAuth', color: 'var(--agy-status-warn)', isReady: false };
}
