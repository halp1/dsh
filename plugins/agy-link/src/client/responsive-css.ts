// Three-tier responsive styles & Samsung Galaxy Z Fold cover/unfolded/landscape
// layout rules composed at the end of GLOBAL_CSS.

export const RESPONSIVE_CSS = `
.agy-console {
	container-type: inline-size;
	container-name: agy-console;
}
.agy-console.agy-console-stacked {
	container-name: agy-console-stacked;
}
.agy-account-grid {
	display: grid;
	grid-template-columns: 1fr;
	gap: 12px;
	width: 100%;
	min-width: 0;
	box-sizing: border-box;
}
.agy-card-hover:has(.agy-overflow-menu) {
	position: relative;
	z-index: 25;
	contain: style;
}
.agy-console-tabs {
	display: grid;
	grid-template-columns: repeat(4, minmax(0, 1fr));
	padding: 4px;
	border-radius: var(--dsw-radius-lg);
	background: var(--agy-bg-subbox);
}
.agy-console-tabs-wrap {
	position: sticky;
	top: 0;
	z-index: 15;
	background: var(--agy-bg-panel);
	padding: 12px 0;
	margin: 0 0 8px 0;
}
.agy-toolbar {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: 8px;
	flex-wrap: wrap;
	min-width: 0;
}
.agy-card-email {
	min-width: 0;
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
}
.agy-overflow-wrap {
	position: relative;
	display: inline-flex;
	flex-shrink: 0;
}
.agy-overflow-menu {
	position: absolute;
	right: 0;
	top: calc(100% + 4px);
	z-index: 30;
	min-width: 184px;
	max-width: calc(100vw - 24px);
	border: 0.5px solid var(--agy-border-divider);
	background: var(--dsw-alias-bg-layer-3);
	border-radius: var(--dsw-radius-md);
	box-shadow: var(--dsw-elevation-panel);
	padding: 4px;
	display: flex;
	flex-direction: column;
	gap: 2px;
}
.agy-overflow-item {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: 12px;
	width: 100%;
	min-height: 32px;
	padding: 0 10px;
	border: none;
	border-radius: var(--dsw-radius-sm);
	background: transparent;
	color: var(--agy-text-primary);
	font: inherit;
	font-size: 13px;
	line-height: 20px;
	text-align: start;
	cursor: pointer;
}
.agy-overflow-item > :nth-child(2) {
	color: var(--agy-text-tertiary);
	font-size: 12px;
}
.agy-overflow-item:disabled {
	opacity: 0.4;
	cursor: default;
}
.agy-overflow-item[data-danger="true"] {
	color: var(--agy-status-err);
}
.agy-overflow-sep {
	height: 0.5px;
	background: var(--agy-border-divider);
	margin: 2px 10px;
}

@media (hover: hover) {
	.agy-overflow-item:hover:not(:disabled) {
		background: var(--agy-bg-hover);
	}
}

/* Wide console containers (Plugins page, desktop modal, Z Fold unfolded): 2-column account grid.
   Scoped to container width so narrow hosts auto-stack; .agy-console-stacked (DSH Settings) stays 1-column. */
@container agy-console (min-width: 720px) {
	.agy-account-grid {
		grid-template-columns: repeat(2, minmax(0, 1fr));
		align-items: start;
	}
	.agy-account-grid > :only-child {
		grid-column: 1 / -1;
	}
	.agy-account-grid .agy-quota-line {
		grid-template-columns: 52px minmax(40px, 1fr) 36px 124px;
		gap: 8px;
	}
}

/* Z Fold unfolded inner display & small tablets: viewport-sized modal panel */
@media (min-width: 720px) {
	.agy-modal-panel {
		max-width: min(94vw, 840px);
	}
}

@media (min-width: 960px) {
	.agy-modal-panel {
		max-width: min(92vw, 900px);
	}
}

/* Z Fold unfolded landscape & short viewports */
@media (max-height: 720px) and (min-width: 521px) {
	.agy-modal-backdrop {
		padding: 8px 12px !important;
	}
	.agy-modal-panel {
		max-height: calc(100dvh - 16px) !important;
	}
	.agy-modal-head {
		padding: 8px 14px !important;
	}
	.agy-modal-body {
		padding: 0 12px 14px 12px !important;
	}
	.agy-console-tabs-wrap {
		padding: 8px 0 8px 0;
		margin-bottom: 4px;
	}
}

/* Compact viewports & phone headers (keeps Z Fold cover full-height sheet) */
@media (max-width: 680px) {
	.agy-session-status-label {
		display: none !important;
	}
	.agy-session-status-btn {
		padding: 4px 6px !important;
		min-width: 0 !important;
	}
	.agy-modal-backdrop {
		padding: 0 !important;
		align-items: stretch !important;
		justify-content: stretch !important;
	}
	.agy-modal-panel {
		width: 100% !important;
		max-width: none !important;
		height: 100dvh !important;
		max-height: 100dvh !important;
		border: 0 !important;
		border-radius: 0 !important;
	}
	.agy-modal-head {
		padding: 12px 14px !important;
		padding-top: max(12px, env(safe-area-inset-top)) !important;
	}
	.agy-modal-head {
		scrollbar-gutter: auto;
	}
	.agy-modal-body {
		scrollbar-gutter: auto;
		padding: 0 10px calc(18px + env(safe-area-inset-bottom)) 10px !important;
		-webkit-overflow-scrolling: touch;
	}
}

/* Cover display / mobile layout (Z Fold cover 320-375px .. 520px) */
@media (max-width: 520px) {
	.agy-row {
		flex-direction: column;
		align-items: stretch;
	}
	.agy-row-text {
		flex-basis: auto;
	}
	.agy-row:has(> .agy-switch) {
		flex-flow: row nowrap;
		align-items: center;
		gap: 16px;
	}
	.agy-seg-group {
		display: flex;
	}
	.agy-seg-group > button {
		flex: 1 1 0;
	}
	.agy-seg-group[data-count="4"],
	.agy-seg-group[data-count="5"],
	.agy-seg-group[data-count="6"] {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
	}
	:is(.agy-console, .agy-modal-panel) .agy-select {
		flex: 1 1 0;
		width: auto;
	}
	.agy-tab {
		font-size: 13px;
	}
	.agy-account-grid .agy-quota-line {
		grid-template-columns: auto 1fr auto;
		grid-template-areas:
			"label pct reset"
			"bar bar bar";
		gap: 4px 8px;
		margin-bottom: 4px;
	}
	.agy-quota-label { grid-area: label; }
	.agy-quota-track { grid-area: bar; }
	.agy-quota-pct { grid-area: pct; text-align: start; }
	.agy-quota-reset { grid-area: reset; }
	.agy-header-actions {
		display: grid;
		grid-template-columns: 1fr 1fr;
		width: 100%;
	}
	.agy-header-actions > button:first-child {
		grid-column: 1 / -1;
	}
}

/* Ultra-compact Z Fold cover portrait (<= 380px) */
@media (max-width: 380px) {
	.agy-modal-head {
		padding: 8px 10px !important;
		padding-top: max(8px, env(safe-area-inset-top)) !important;
	}
	.agy-modal-body {
		padding: 0 6px calc(14px + env(safe-area-inset-bottom)) 6px !important;
	}
}
`;
