// Sign-in flow for agy's own login: `agy login --no-browser` on the host prints
// the consent URL, the panel opens it, and the pasted code is piped back.

import type { ManagedAccount } from '../../common/pool-types.ts';
import { postJson } from '../api.ts';
import { useState } from '../react.ts';
import type { StatusPayload } from '../status.ts';
import type { ShowToast } from '../ui/Toast.ts';
import type { Translator } from './useTranslation.ts';

export interface AuthFlowDeps {
	status: StatusPayload | null;
	refresh: () => Promise<void>;
	showToast: ShowToast;
	setLoadingAction: (value: string | null) => void;
	t: Translator;
}

type AuthPhase = 'idle' | 'waiting' | 'exchanging' | 'done' | 'failed';

export interface AuthFlow {
	addingAccount: boolean;
	setAddingAccount: (value: boolean) => void;
	authCodeInput: string;
	setAuthCodeInput: (value: string) => void;
	authUrl: string | undefined;
	authMessage: string | undefined;
	handleBeginSignIn: () => Promise<void>;
	handleBeginReauth: (acc: ManagedAccount) => Promise<void>;
	handleSubmitCode: () => Promise<void>;
	handleCancelSignIn: () => Promise<void>;
	flowPhase: AuthPhase;
	flowActive: boolean;
}

function toFlowPhase(phase: string | undefined): AuthPhase {
	if (phase === 'pending') return 'waiting';
	if (phase === 'submitting') return 'exchanging';
	if (phase === 'ok') return 'done';
	if (phase === 'failed') return 'failed';
	return 'idle';
}

export function useAuthFlow({ status, refresh, showToast, setLoadingAction, t }: AuthFlowDeps): AuthFlow {
	const [addingAccount, setAddingAccount] = useState(false);
	const [authCodeInput, setAuthCodeInput] = useState('');

	const handleBeginSignIn = async (): Promise<void> => {
		setLoadingAction('auth:begin');
		const res = await postJson('/plugins/agy-link/auth', {});
		setLoadingAction(null);
		await refresh();
		if (res?.phase === 'pending' && typeof res.url === 'string') {
			const opened = (globalThis as { open?: (url: string, target?: string) => unknown }).open?.(res.url, '_blank');
			showToast(opened ? t('auth.browserOpened') : t('auth.browserManual'), opened ? 'info' : 'warn');
		} else if (res?.phase === 'ok') {
			setAddingAccount(false);
			showToast(t('auth.code.primary_activated'), 'success');
		} else {
			showToast(typeof res?.message === 'string' ? res.message : t('auth.startFailed'), 'error');
		}
	};

	const handleSubmitCode = async (): Promise<void> => {
		const code = authCodeInput.trim();
		if (code === '') return;
		setLoadingAction('auth:code');
		const res = await postJson('/plugins/agy-link/auth-code', { code });
		setLoadingAction(null);
		await refresh();
		if (res?.phase === 'ok') {
			setAuthCodeInput('');
			setAddingAccount(false);
			showToast(t('auth.code.primary_activated'), 'success');
		} else {
			showToast(typeof res?.message === 'string' ? res.message : t('api.genericError'), 'error');
		}
	};

	const handleCancelSignIn = async (): Promise<void> => {
		await postJson('/plugins/agy-link/auth-cancel', {});
		setAuthCodeInput('');
		setAddingAccount(false);
		await refresh();
	};

	const handleBeginReauth = async (_acc: ManagedAccount): Promise<void> => {
		setAddingAccount(true);
		setAuthCodeInput('');
		await handleBeginSignIn();
	};

	const flowPhase = toFlowPhase(status?.auth?.phase);
	return {
		addingAccount, setAddingAccount, authCodeInput, setAuthCodeInput,
		authUrl: status?.auth?.url,
		authMessage: status?.auth?.message,
		handleBeginSignIn, handleBeginReauth, handleSubmitCode, handleCancelSignIn,
		flowPhase, flowActive: flowPhase === 'waiting' || flowPhase === 'exchanging',
	};
}
