// Image generation settings row + CLI command copy box. Extracted from
// SettingsSection.ts to keep the console well under the module size budget.
import { geminiCatalogModels, translateEffortOptions, translateModelOptions, type EffortLabels } from '../config-options.ts';
import type { Translator } from '../hooks/useTranslation.ts';
import { h, useState } from '../react.ts';
import type { CatalogModelView, StatusPayload } from '../status.ts';
import { Button } from '../ui/Button.ts';
import { DisclosureButton } from '../ui/Disclosure.ts';
import { Row, rowCaption } from '../ui/Row.ts';
import { Select } from '../ui/Select.ts';

export const IMAGE_CLI_SAMPLE = 'dsh-agy-image -p "…" -a 16:9 -o ./image.jpg';

function ImageCliSampleRow(props: { t: Translator; copyImageCommand: () => void }): unknown {
	const { t, copyImageCommand } = props;
	const [open, setOpen] = useState(false);
	return h('div', { className: 'agy-stack-sm' },
		h('div', { className: 'agy-card-head' },
			h(DisclosureButton, { open, label: t('image.cliToggle'), onToggle: () => setOpen((v) => !v) }),
			h(Button, { title: IMAGE_CLI_SAMPLE, onClick: copyImageCommand }, t('config.imageCopy')),
		),
		open ? h('code', { className: 'agy-code' }, IMAGE_CLI_SAMPLE) : null,
	);
}

export function renderImageRow(
	t: Translator,
	status: StatusPayload,
	catalogModels: ReadonlyArray<CatalogModelView>,
	loadingAction: string | null,
	setCfg: (key: string, value: unknown) => Promise<void>,
	copyImageCommand: () => void,
	labels: EffortLabels,
): unknown {
	return h('div', { className: 'agy-rows' },
		h(Row, {
			left: rowCaption(t('config.image'), t('config.imageDesc')),
			right: h('div', { className: 'agy-inline' },
				h(Select, {
					value: status.imageModel ?? '',
					ariaLabel: t('config.imageModel'),
					title: t('config.imageModelDesc'),
					disabled: loadingAction === 'config:imageModel',
					onChange: (e: { target?: { value?: string } }) => void setCfg('imageModel', e?.target?.value ?? ''),
					options: translateModelOptions(status.imageModel ?? '', geminiCatalogModels(catalogModels), t('config.translateModelAuto')),
				}),
				h(Select, {
					value: status.imageEffort ?? '',
					ariaLabel: t('config.imageEffort'),
					title: t('config.imageEffortDesc'),
					disabled: loadingAction === 'config:imageEffort',
					onChange: (e: { target?: { value?: string } }) => void setCfg('imageEffort', e?.target?.value ?? ''),
					options: translateEffortOptions(status.imageEffort ?? '', labels, status.imageModel ?? '', catalogModels),
				}),
			),
		}),
		h(ImageCliSampleRow, { t, copyImageCommand }),
	);
}
