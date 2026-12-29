// Header control for agy's LIVE subagents, styled like DSH's background-job
// list but fed from our own /status snapshot.
//
// Why not register them as DSH jobs: the job registry caps `running + stopping`
// at maxConcurrentJobsPerOwner (default 10) SHARED with bash background jobs,
// and every settlement notifies the owning agent — which here is agy itself, so
// it would inject a "background job … finished" message agy never started. Agy
// turns can spawn 10 subagents at once (observed 2026-11-23), so that path would
// hit JOB_LIMIT_REACHED and pollute the model's context. This control reuses the
// LOOK, not the job ledger: no notices, no cap, no cross-session leakage.
import { h, useEffect, useRef, useState } from '../react.ts';
import { win } from '../api.ts';
import { isUiVisible, useAgyStatus } from '../status.ts';
import { uiIcon } from '../icons.ts';
import { Button } from '../ui/Button.ts';
import { portalToBody } from '../ui/Modal.ts';
import { canOpenOrchestrationTab, openOrchestrationTab } from '../orchestration/tab.ts';

/** Background tasks share the status snapshot transport (`task:*` / `Background Task`) but must not appear as native subagents (#258). */
export function isRealSubagentItem(item: Pick<SubagentItem, 'conversationId' | 'typeName'>): boolean {
	return item.typeName !== 'Background Task' && !item.conversationId.startsWith('task:');
}

export interface SubagentItem {
	conversationId: string
	role: string
	typeName: string
	state?: string
	running: boolean
	lastAction: string
	startedAt: number
	lastAt: number
}

export interface DurationWords {
	day: string
	hour: string
	minute: string
	second: string
}

/** Split a flat list into the running/finished sections the panel renders. */
export function groupSubagents(items: readonly SubagentItem[]): { running: SubagentItem[]; finished: SubagentItem[] } {
	const running: SubagentItem[] = []
	const finished: SubagentItem[] = []
	for (const it of items) (it.running ? running : finished).push(it)
	return { running, finished }
}

/** Compact elapsed label: `2天 3小时`, `1小时 05分钟`, `4分钟 12秒`, `9秒`. */
export function formatElapsed(ms: number, w: DurationWords): string {
	const total = Math.max(0, Math.floor(ms / 1000))
	const d = Math.floor(total / 86400)
	const hh = Math.floor((total % 86400) / 3600)
	const mm = Math.floor((total % 3600) / 60)
	const ss = total % 60
	if (d > 0) return `${d}${w.day} ${hh}${w.hour}`
	if (hh > 0) return `${hh}${w.hour} ${String(mm).padStart(2, '0')}${w.minute}`
	if (mm > 0) return `${mm}${w.minute} ${ss}${w.second}`
	return `${ss}${w.second}`
}

function durationWords(t: (key: string) => string): DurationWords {
	return {
		day: t('duration.day'),
		hour: t('duration.hour'),
		minute: t('duration.minute'),
		second: t('duration.second'),
	}
}

function row(t: (key: string) => string, it: SubagentItem, now: number): unknown {
	const words = durationWords(t)
	const end = it.running ? now : it.lastAt
	const elapsed = formatElapsed(end - it.startedAt, words)
	return h('div', { key: `sub-${it.conversationId}`, className: 'agy-list-row' },
		h('div', null,
			h('div', { className: 'agy-truncate' }, it.role, ' ', h('span', { className: 'agy-muted' }, it.typeName)),
			h('div', { className: 'agy-muted agy-truncate', title: it.lastAction }, it.lastAction),
		),
		h('span', { className: 'agy-list-aside' }, elapsed),
	)
}

/**
 * The dropdown body. Pure (takes `now`), so it is unit-testable as markup.
 *
 * Mirrors DSH's own background-task list: ONLY live work is shown. agy keeps
 * finished subagent descriptors around (and never flips them off ALIVE), so a
 * history section here produced a permanent "已结束 45" panel on idle sessions.
 */
export function renderSubagentList(
	t: (key: string) => string,
	items: readonly SubagentItem[],
	now: number,
): unknown {
	const running = items.filter((it) => it.running)
	return h('div', { className: 'agy-list', style: { padding: '4px 12px 8px', width: 'min(300px, calc(100vw - 16px))' } },
		...running.map((it) => row(t, it, now)),
		running.length === 0 ? h('div', { className: 'agy-muted' }, t('subagent.empty')) : null,
	)
}

/**
 * Header control: a compact count pill that opens the live subagent panel.
 * Renders nothing when the session has no tracked subagents.
 */
export function SubagentControl(props: {
	t: (key: string, vars?: Record<string, string | number>) => string
	items: readonly SubagentItem[]
}): unknown {
	const { t, items } = props
	const { status } = useAgyStatus()
	const [open, setOpen] = useState(false)
	const [, setTick] = useState(0)
	const triggerRef = useRef<HTMLElement | null>(null)
	const panelRef = useRef<HTMLElement | null>(null)

	useEffect(() => {
		if (!open) return () => undefined
		const timer = setInterval(() => setTick((n) => n + 1), 1000)
		const onKey = (e: unknown): void => { if ((e as { key?: string } | null)?.key === 'Escape') setOpen(false) }
		const onDown = (e: unknown): void => {
			const target = (e as { target?: unknown } | null)?.target
			const panelNode = panelRef.current as { contains?: (n: unknown) => boolean } | null
			const triggerNode = triggerRef.current as { contains?: (n: unknown) => boolean } | null
			const insidePanel = panelNode !== null && panelNode.contains?.(target) === true
			const insideTrigger = triggerNode !== null && triggerNode.contains?.(target) === true
			if (!insidePanel && !insideTrigger) setOpen(false)
		}
		const doc = (win as unknown as {
			document?: {
				addEventListener?: (type: string, handler: (e: unknown) => void) => void
				removeEventListener?: (type: string, handler: (e: unknown) => void) => void
			}
		}).document
		doc?.addEventListener?.('keydown', onKey)
		doc?.addEventListener?.('mousedown', onDown)
		return () => {
			clearInterval(timer)
			doc?.removeEventListener?.('keydown', onKey)
			doc?.removeEventListener?.('mousedown', onDown)
		}
	}, [open])

	if (!isUiVisible(status, 'nativeSubagents')) return null

	// One door per header: on a host that can open the 编排 page, that page's own
	// chip already carries the live count (`OrchestrationButton`), so this pill
	// would only be a second button leading to the same place (v0.6.107 showed
	// both). The popover stays for hosts without a right Sidebar.
	if (canOpenOrchestrationTab(status)) return null

	// Idle sessions must not show a count pill at all: agy's descriptor files
	// outlive the run, so "finished" history is not a reason to occupy the header.
	// Background Task rows are excluded here so only real native subagents count (#258).
	const runningItems = items.filter((i) => i.running && isRealSubagentItem(i))
	if (runningItems.length === 0) return null
	const runningCount = runningItems.length

	const trigger = h(Button, {
		variant: 'pill',
		title: t('subagent.triggerTitle'),
		className: 'agy-subagent-chain',
		'aria-expanded': open,
		// Merged into the 编排 page: the popover only remains for hosts without a right
	// Sidebar, where there is nowhere else to show the list.
	onClick: () => {
		if (openOrchestrationTab()) return
		setOpen((v) => !v)
	},
	},
		h('span', { className: 'agy-pulse-dot', style: { background: 'var(--agy-status-ok)' } }),
		h('span', null, String(runningCount)),
	)

	let panel: unknown = null
	if (open) {
		const rect = triggerRef.current?.getBoundingClientRect?.()
		const top = rect === undefined ? 64 : Math.round(rect.bottom + 6)
		const viewportWidth = (win as unknown as { innerWidth?: number }).innerWidth ?? 1024
		const right = rect === undefined ? 16 : Math.max(8, Math.round(viewportWidth - rect.right))
		panel = portalToBody(h('div', {
			ref: (el: HTMLElement | null) => { panelRef.current = el },
			role: 'dialog',
			style: {
				position: 'fixed', top: `${top}px`, right: `${right}px`, zIndex: 2147483000,
				background: 'var(--dsw-alias-bg-layer-3)', borderRadius: 'var(--dsw-radius-md)',
				boxShadow: 'var(--dsw-elevation-panel)', color: 'var(--agy-text-primary)', fontFamily: 'var(--agy-font-family)',
				maxHeight: '60vh', overflow: 'auto',
			},
		},
			h('div', { className: 'agy-card-head', style: { padding: '8px 8px 0 12px' } },
				h('span', { className: 'agy-group-title' }, `${t('subagent.title')} (${runningCount})`),
				h(Button, { variant: 'icon', 'aria-label': t('console.close'), title: t('console.close'), onClick: () => setOpen(false) }, uiIcon('x', 14)),
			),
			renderSubagentList(t, runningItems, Date.now()),
		))
	}

	return h('span', {
		ref: (el: HTMLElement | null) => { triggerRef.current = el },
		style: { display: 'inline-flex', alignItems: 'center' },
	}, trigger, panel)
}
