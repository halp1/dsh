// Issue #107: opt-in pool-wide model catalog. Extracted from the runtime
// settings rows so the panel stays within the file/function size budget.
import type { Translator } from '../hooks/useTranslation.ts';
import type { StatusPayload } from '../status.ts';
import { renderBoolConfigRow } from './RuntimeControlsRows.ts';

export function renderPoolWideCatalogRow(args: {
	t: Translator;
	status: StatusPayload;
	loadingAction: string | null;
	setCfg: (key: string, value: unknown) => Promise<void>;
}): unknown {
	const { t, status, loadingAction, setCfg } = args;
	return renderBoolConfigRow({
		t,
		title: t('config.poolWideCatalog'),
		desc: t('config.poolWideCatalogDesc'),
		cfgKey: 'poolWideCatalog',
		value: status.poolWideCatalog === true,
		loadingAction,
		setCfg,
	});
}
