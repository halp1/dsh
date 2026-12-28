// Icons for the Antigravity UI: brand marks (Gemini / Claude / OpenAI), the
// Lucide outline set, and the Antigravity orbit glyph.

import { BRAND_COLORS, BRAND_PATHS, UI_PATHS } from './brand-icons.ts';
import { h } from './react.ts';

export type BrandKey = keyof typeof BRAND_PATHS;
export type UiIconKey = keyof typeof UI_PATHS;

/** Inline brand logo (Gemini / Claude / OpenAI) as a crisp SVG mark. */
export function brandIcon(key: BrandKey, size = 13): unknown {
	return h('svg', {
		viewBox: '0 0 24 24',
		width: size,
		height: size,
		'aria-hidden': true,
		style: { display: 'inline-block', verticalAlign: '-2px', flexShrink: 0 },
	}, h('path', { d: BRAND_PATHS[key], fill: BRAND_COLORS[key] }));
}

/** Clean outline/filled SVG icon (Lucide-style), zero emoji dependency. */
export function uiIcon(key: UiIconKey, size = 12, color = 'currentColor'): unknown {
	const p = UI_PATHS[key];
	const isFilled = key === 'star';
	return h('svg', {
		viewBox: '0 0 24 24',
		width: size,
		height: size,
		'aria-hidden': true,
		style: { display: 'inline-block', verticalAlign: '-1.5px', flexShrink: 0 },
	}, h('path', {
		d: p,
		fill: isFilled ? color : 'none',
		stroke: isFilled ? 'none' : color,
		'stroke-width': isFilled ? undefined : 2,
		'stroke-linecap': isFilled ? undefined : 'round',
		'stroke-linejoin': isFilled ? undefined : 'round',
	}));
}

export const FAMILY_BRAND: Record<'google' | 'argon' | 'anthropic' | 'openai', BrandKey> = {
	google: 'gemini',
	// Gemini 4 Argon is a Google model — it keeps the Gemini mark.
	argon: 'gemini',
	anthropic: 'claude',
	openai: 'openai',
};

/**
 * Antigravity mark (Lucide `orbit`), drawn like the shell's own settings glyphs:
 * a 24px outline in `currentColor`, scaled to the size the caller asks for.
 */
export function agyIcon(size = 16): unknown {
	return h('svg', {
		viewBox: '0 0 24 24',
		width: size,
		height: size,
		fill: 'none',
		stroke: 'currentColor',
		strokeWidth: 2,
		strokeLinecap: 'round',
		strokeLinejoin: 'round',
		'aria-hidden': true,
		style: { flexShrink: 0 },
	},
		h('path', { d: 'M20.341 6.484A10 10 0 0 1 10.266 21.85' }),
		h('path', { d: 'M3.659 17.516A10 10 0 0 1 13.74 2.152' }),
		h('circle', { cx: 12, cy: 12, r: 3 }),
		h('circle', { cx: 19, cy: 5, r: 2 }),
		h('circle', { cx: 5, cy: 19, r: 2 }),
	);
}
