// Issue #105: the header status badge and the per-message "translate to plain
// language" button are user-hideable. These tests drive the real components
// (SSR for the header, jsdom-free pure helpers for the visibility rule) instead
// of string-matching a bundle, so a refactor cannot silently drop the switch.
import '../helpers/client-render.ts';
import { React, renderToStaticMarkup } from '../helpers/client-render.ts';

import assert from 'node:assert/strict';
import test from 'node:test';

import {
	disposeStatusPolling,
	isUiVisible,
	publishStatusSnapshot,
	type StatusPayload,
} from '../../src/client/status.ts';
import { createSessionStatus } from '../../src/client/sections/SessionStatus.ts';
import { renderOrchestrationVisibilityRows, renderVisibilityRows } from '../../src/client/sections/VisibilityRows.ts';

const createElement = (React as { createElement: (type: unknown, props?: unknown, ...children: unknown[]) => unknown }).createElement;

const locale = {
	subscribe: () => () => {},
	bind: () => (key: string) => key,
};

const SettingsSection = () => null;

function renderBadge(): string {
	const Badge = createSessionStatus(locale, SettingsSection);
	return renderToStaticMarkup(createElement(Badge));
}

test('isUiVisible is opt-out: only an explicit false hides an affordance', () => {
	assert.equal(isUiVisible(null, 'showHeaderBadge'), true, 'no status yet (startup) stays visible')
	assert.equal(isUiVisible(undefined, 'showTranslateAction'), true)
	assert.equal(isUiVisible({}, 'showHeaderBadge'), true, 'older hosts without the field stay visible')
	assert.equal(isUiVisible({ showTranslateAction: true }, 'showTranslateAction'), true)
	assert.equal(isUiVisible({ showTranslateAction: false }, 'showTranslateAction'), false)
	assert.equal(isUiVisible({ showHeaderBadge: false }, 'showHeaderBadge'), false)
	// The switches are independent and cover showOrchestration / nativeSubagents (#258).
	assert.equal(isUiVisible({ showHeaderBadge: false }, 'showTranslateAction'), true)
	assert.equal(isUiVisible(null, 'showOrchestration'), true)
	assert.equal(isUiVisible({ showOrchestration: false }, 'showOrchestration'), false)
	assert.equal(isUiVisible(undefined, 'nativeSubagents'), true)
	assert.equal(isUiVisible({ nativeSubagents: false }, 'nativeSubagents'), false)
})

type SwitchProps = { checked: boolean; disabled: boolean; onChange: (next: boolean) => void }

test('orchestration visibility rows render showOrchestration and nativeSubagents switches (#258)', () => {
	const written: Array<[string, unknown]> = []
	const rows = renderOrchestrationVisibilityRows({
		t: ((key: string) => key) as never,
		status: { showOrchestration: false, nativeSubagents: true },
		loadingAction: 'config:showOrchestration',
		setCfg: async (key, value) => { written.push([key, value]) },
	}) as Array<{ props: { right: { props: SwitchProps } } }>
	assert.equal(rows.length, 2)
	const html = renderToStaticMarkup(createElement('div', null, ...rows))
	assert.match(html, /config\.showOrchestration/)
	assert.match(html, /config\.nativeSubagents/)
	assert.deepEqual(rows.map((row) => row.props.right.props.checked), [false, true])
	for (const row of rows) {
		for (const next of [true, false]) row.props.right.props.onChange(next)
	}
	assert.deepEqual(written, [
		['showOrchestration', true], ['showOrchestration', false],
		['nativeSubagents', true], ['nativeSubagents', false],
	])
})

test('visibility rows: both switches render and write the correct config keys', () => {
	const written: Array<[string, unknown]> = []
	const rows = renderVisibilityRows({
		t: ((key: string) => key) as never,
		status: { showHeaderBadge: false, showTranslateAction: true },
		loadingAction: 'config:showHeaderBadge',
		setCfg: async (key, value) => { written.push([key, value]) },
	}) as Array<{ props: { right: { props: SwitchProps & { children: Array<{ props: { onClick: () => void; pressed: boolean } }> } } } }>
	assert.equal(rows.length, 3)
	const html = renderToStaticMarkup(createElement('div', null, ...rows))
	assert.match(html, /config\.showHeaderBadge/)
	assert.match(html, /config\.showTranslateAction/)
	assert.match(html, /config\.translateDisplay/)

	const header = rows[0]!.props.right.props
	assert.equal(header.checked, false)
	assert.equal(header.disabled, true, 'a write in flight disables the control')
	const translate = rows[1]!.props.right.props
	assert.equal(translate.checked, true)
	assert.equal(translate.disabled, false)
	// Display mode defaults to the card when the status omits it.
	const display = rows[2]!.props.right.props.children
	assert.deepEqual(display.map((button) => button.props.pressed), [true, false])

	for (const control of [header, translate]) {
		for (const next of [true, false]) control.onChange(next)
	}
	for (const button of display) button.props.onClick()
	assert.deepEqual(written, [
		['showHeaderBadge', true], ['showHeaderBadge', false],
		['showTranslateAction', true], ['showTranslateAction', false],
		['translateDisplay', 'card'], ['translateDisplay', 'replace'],
	])
})

test('issue #105: an explicit status opt-out removes the header badge but keeps the console portal', () => {
	try {
		publishStatusSnapshot({ showHeaderBadge: true, showTranslateAction: true } satisfies StatusPayload)
		assert.match(renderBadge(), /agy-session-status-btn/, 'badge is visible by default')

		publishStatusSnapshot({ showHeaderBadge: false } satisfies StatusPayload)
		assert.doesNotMatch(renderBadge(), /agy-session-status-btn/, 'badge must not render when hidden')

		publishStatusSnapshot({ showHeaderBadge: true } satisfies StatusPayload)
		assert.match(renderBadge(), /agy-session-status-btn/, 'turning the switch back on restores the badge')
	} finally {
		publishStatusSnapshot({ showHeaderBadge: true, showTranslateAction: true } satisfies StatusPayload)
		disposeStatusPolling()
	}
})
