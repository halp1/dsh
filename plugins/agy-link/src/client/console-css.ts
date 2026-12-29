// Console components, sized and coloured like the shell's own settings pages.

export const CONSOLE_CSS = `
.agy-stack { display: flex; flex-direction: column; gap: 24px; }
.agy-stack-sm { display: flex; flex-direction: column; gap: 8px; }
.agy-stack-md { gap: 16px; }
.agy-inline { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; min-width: 0; max-width: 100%; }
.agy-muted { color: var(--agy-text-tertiary); font-size: 12px; line-height: 18px; }
.agy-truncate { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.agy-code {
	font-family: var(--ds-font-family-code);
	font-size: 12px;
	line-height: 18px;
	color: var(--agy-text-secondary);
	overflow-wrap: anywhere;
}
.agy-loading { display: flex; align-items: center; gap: 8px; padding: 16px 0; color: var(--agy-text-tertiary); }

.agy-head { display: flex; align-items: center; flex-wrap: wrap; gap: 4px 12px; min-width: 0; }
.agy-title { margin: 0; color: var(--agy-text-primary); font-size: 18px; font-weight: 500; line-height: 28px; }
.agy-modal-head .agy-title { font-size: 16px; line-height: 24px; }
.agy-status { display: inline-flex; align-items: center; gap: 6px; color: var(--agy-text-secondary); font-size: 12px; line-height: 18px; white-space: nowrap; }
.agy-pulse-dot { display: inline-block; flex: none; width: 8px; height: 8px; border-radius: 50%; corner-shape: round; background: var(--agy-status-muted); }

.agy-tab {
	height: 34px;
	min-width: 0;
	padding: 0 8px;
	border: 0.5px solid transparent;
	border-radius: var(--dsw-radius-md);
	background: transparent;
	color: var(--agy-text-secondary);
	font: inherit;
	font-size: 14px;
	line-height: 20px;
	white-space: nowrap;
	overflow: hidden;
	text-overflow: ellipsis;
	cursor: pointer;
	transition: color 0.15s var(--agy-ease), background-color 0.15s var(--agy-ease);
}
.agy-tab[aria-selected="true"] {
	background: var(--dsw-alias-button-ghost-active-fill);
	border-color: var(--agy-border-control);
	color: var(--agy-text-primary);
	font-weight: 500;
}

.agy-btn {
	display: inline-flex;
	align-items: center;
	justify-content: center;
	gap: 6px;
	flex-shrink: 0;
	box-sizing: border-box;
	height: 28px;
	padding: 0 10px;
	border: 0.5px solid transparent;
	border-radius: var(--dsw-radius-sm);
	background: transparent;
	color: var(--agy-text-primary);
	font: inherit;
	font-size: 12px;
	line-height: 18px;
	white-space: nowrap;
	text-decoration: none;
	cursor: pointer;
	user-select: none;
	transition: color 0.15s var(--agy-ease), background-color 0.15s var(--agy-ease), opacity 0.15s var(--agy-ease);
}
.agy-btn:disabled { cursor: default; opacity: 0.4; }
.agy-btn-default, .agy-btn-chip, .agy-btn-pill { border-color: var(--agy-border-control); }
.agy-btn-primary { background: var(--dsw-alias-button-primary-fill); color: var(--dsw-alias-label-primary-foreground); }
.agy-btn-danger { color: var(--agy-status-err); }
.agy-btn-ghost { color: var(--agy-text-secondary); }
.agy-btn-icon { width: 28px; padding: 0; color: var(--agy-text-secondary); }
.agy-btn-chip { color: var(--agy-text-tertiary); }
.agy-btn-chip[aria-pressed="true"] { background: var(--dsw-alias-button-ghost-active-fill); color: var(--agy-text-primary); }
.agy-btn-seg { padding: 0 12px; color: var(--agy-text-secondary); }
.agy-btn-seg[aria-pressed="true"] { background: var(--dsw-alias-button-ghost-active-fill); border-color: var(--agy-border-control); color: var(--agy-text-primary); }
.agy-btn-pill { height: 26px; background: var(--agy-bg-panel); font-variant-numeric: tabular-nums; }
.agy-seg-group {
	display: inline-flex;
	flex-wrap: wrap;
	gap: 2px;
	max-width: 100%;
	padding: 2px;
	border-radius: calc(var(--dsw-radius-sm) + 2px);
	background: var(--agy-bg-hover);
}
.agy-disclosure-btn {
	display: inline-flex;
	align-items: center;
	gap: 6px;
	padding: 0;
	border: none;
	border-radius: var(--dsw-radius-xs);
	background: transparent;
	color: var(--agy-text-secondary);
	font: inherit;
	font-size: 13px;
	line-height: 20px;
	text-align: start;
	cursor: pointer;
	transition: color 0.15s var(--agy-ease);
}
@media (hover: hover) {
	.agy-tab:hover, .agy-disclosure-btn:hover, .agy-btn-ghost:hover:not(:disabled), .agy-btn-seg:hover:not(:disabled), .agy-btn-chip:hover:not(:disabled) { color: var(--agy-text-primary); }
	.agy-btn-default:hover:not(:disabled), .agy-btn-ghost:hover:not(:disabled), .agy-btn-pill:hover:not(:disabled), .agy-btn-icon:hover:not(:disabled) { background: var(--agy-bg-hover); }
	.agy-btn-danger:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover-danger); }
	.agy-btn-primary:hover:not(:disabled) { background: var(--dsw-alias-button-primary-hover); }
}
.agy-btn-default:active:not(:disabled), .agy-btn-ghost:active:not(:disabled), .agy-btn-icon:active:not(:disabled) { background: var(--agy-bg-active); }

.agy-switch {
	flex: none;
	box-sizing: border-box;
	width: 36px;
	height: 20px;
	padding: 2px;
	border: 0;
	border-radius: 999px;
	corner-shape: round;
	background: var(--dsw-alias-border-l3);
	cursor: pointer;
	transition: background-color 0.15s var(--agy-ease);
}
.agy-switch[aria-checked="true"] { background: var(--dsw-alias-brand-primary); }
.agy-switch:disabled { cursor: default; opacity: 0.5; }
.agy-switch-thumb {
	display: block;
	width: 16px;
	height: 16px;
	border-radius: 50%;
	corner-shape: round;
	background: var(--dsw-alias-switch-thumb);
	transition: transform 0.15s var(--agy-ease);
}
.agy-switch[aria-checked="true"] .agy-switch-thumb { background: var(--dsw-alias-label-primary-foreground); transform: translateX(16px); }

.agy-input, .agy-select {
	box-sizing: border-box;
	height: 32px;
	min-width: 0;
	border: 0.5px solid var(--dsw-alias-border-l4);
	border-radius: var(--dsw-radius-sm);
	background-color: var(--agy-bg-input);
	color: var(--agy-text-primary);
	font: inherit;
	font-size: 13px;
	line-height: 20px;
}
.agy-input { width: 100%; padding: 0 10px; }
.agy-input::placeholder { color: var(--agy-text-tertiary); }
.agy-inline > .agy-input { flex: 1 1 160px; width: auto; }
.agy-row > .agy-inline:has(> .agy-input) { flex: 0 1 auto; flex-wrap: nowrap; }
.agy-row .agy-inline > .agy-input { flex: 0 1 180px; }
.agy-row .agy-inline > .agy-input[data-width="short"] { flex-basis: 72px; }
.agy-select {
	appearance: none;
	width: 136px;
	padding: 0 28px 0 10px;
	text-overflow: ellipsis;
	cursor: pointer;
	background-image:
		linear-gradient(45deg, transparent 50%, var(--agy-text-tertiary) 50%),
		linear-gradient(135deg, var(--agy-text-tertiary) 50%, transparent 50%);
	background-position: right 14px center, right 10px center;
	background-size: 4px 4px;
	background-repeat: no-repeat;
}
.agy-select:disabled { cursor: default; opacity: 0.5; }

.agy-group { display: flex; flex-direction: column; gap: 10px; min-width: 0; }
.agy-group-title { margin: 0; color: var(--agy-text-primary); font-size: 13px; font-weight: 500; line-height: 22px; }
.agy-card {
	box-sizing: border-box;
	min-width: 0;
	padding: 0 16px;
	border: 0.5px solid var(--agy-border-card);
	border-radius: var(--dsw-radius-xl);
	background: var(--agy-bg-card);
}
.agy-rows > * { padding: 14px 0; }
.agy-rows > * + * { border-top: 0.5px solid var(--agy-border-divider); }
.agy-rows > .agy-rows { padding: 0; }
.agy-row { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px 24px; min-width: 0; }
.agy-row-text { display: flex; flex: 1 1 180px; flex-direction: column; gap: 4px; min-width: 0; }
.agy-row-title { color: var(--agy-text-primary); font-size: 14px; line-height: 22px; }

.agy-notice {
	display: flex;
	align-items: center;
	flex-wrap: wrap;
	gap: 4px 8px;
	padding: 8px 12px;
	border-radius: var(--dsw-radius-sm);
	background: var(--agy-bg-subbox);
	color: var(--agy-text-primary);
	font-size: 12px;
	line-height: 18px;
	overflow-wrap: anywhere;
}
.agy-notice > svg { color: var(--agy-text-secondary); }
.agy-notice[data-tone="ok"] > svg { color: var(--agy-status-ok); }
.agy-notice[data-tone="warn"] > svg { color: var(--agy-status-warn); }
.agy-notice[data-tone="error"] > svg { color: var(--agy-status-err); }
.agy-notice a, .agy-link { color: var(--dsw-alias-link); }
.agy-notice > .agy-btn-icon { margin-inline-start: auto; }

.agy-account { padding: 14px 16px; }
.agy-account[data-off="true"] { opacity: 0.6; }
.agy-card-head { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 4px 8px; }
.agy-card-header > .agy-card-head { align-items: flex-start; flex-wrap: nowrap; }
.agy-card-header .agy-card-title-cluster { min-height: 28px; }
.agy-card-title-cluster { display: flex; align-items: center; gap: 8px; min-width: 0; }
.agy-card-rank { color: var(--agy-text-tertiary); font-size: 12px; line-height: 18px; font-variant-numeric: tabular-nums; }
.agy-card-alias { min-width: 0; overflow-wrap: anywhere; border-radius: var(--dsw-radius-xs); font-size: 14px; font-weight: 500; line-height: 22px; }
.agy-card-alias[role="button"] { cursor: text; }
.agy-card-actions { display: flex; align-items: center; flex-shrink: 0; gap: 4px; }
.agy-card-meta { display: flex; align-items: center; flex-wrap: wrap; gap: 2px 12px; min-width: 0; margin-top: 2px; color: var(--agy-text-tertiary); font-size: 12px; line-height: 18px; }
.agy-meta { display: inline-flex; align-items: center; gap: 4px; min-width: 0; color: inherit; }
.agy-meta[data-tone="warn"] { color: var(--agy-warn-text); }
.agy-meta[data-tone="error"] { color: var(--agy-status-err); }
.agy-card-body { display: flex; flex-direction: column; gap: 12px; margin-top: 12px; padding-top: 12px; border-top: 0.5px solid var(--agy-border-divider); }

.agy-quota { display: flex; flex-direction: column; gap: 4px; }
.agy-quota-head { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 4px 8px; min-height: 28px; }
.agy-quota-name { display: inline-flex; align-items: center; gap: 8px; font-size: 13px; font-weight: 500; line-height: 20px; }
.agy-quota-name > svg { color: var(--agy-text-secondary); }
.agy-quota-line {
	display: grid;
	grid-template-columns: 56px minmax(40px, 1fr) 40px 124px;
	align-items: center;
	gap: 12px;
	min-height: 24px;
	font-size: 12px;
	line-height: 18px;
	font-variant-numeric: tabular-nums;
}
.agy-quota-label { color: var(--agy-text-secondary); white-space: nowrap; }
.agy-quota-track { position: relative; height: 4px; border-radius: 2px; background: var(--agy-bg-active); }
.agy-progress-fill { height: 100%; border-radius: 2px; background: var(--agy-text-secondary); }
.agy-quota-line[data-level="low"] .agy-progress-fill { background: var(--agy-status-warn); }
.agy-quota-line[data-level="empty"] .agy-progress-fill { background: var(--agy-status-err); }
.agy-quota-marker { position: absolute; top: -3px; bottom: -3px; width: 2px; border-radius: 1px; background: var(--agy-text-tertiary); pointer-events: none; }
.agy-quota-pct { color: var(--agy-text-primary); text-align: end; }
.agy-quota-line[data-level="low"] .agy-quota-pct { color: var(--agy-warn-text); }
.agy-quota-line[data-level="empty"] .agy-quota-pct { color: var(--agy-status-err); }
.agy-quota-line[data-level="none"] .agy-quota-pct { color: var(--agy-text-tertiary); }
.agy-quota-reset { overflow: hidden; color: var(--agy-text-tertiary); text-align: end; text-overflow: ellipsis; white-space: nowrap; }

.agy-list { display: flex; flex-direction: column; }
.agy-list-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; min-width: 0; min-height: 32px; font-size: 12px; line-height: 18px; }
.agy-list-row > :first-child { flex: 1 1 0; min-width: 0; }
.agy-list-row > :last-child:not(:first-child) { flex: 0 1 auto; }
.agy-list-aside { display: flex; align-items: center; flex-shrink: 0; gap: 12px; color: var(--agy-text-tertiary); font-variant-numeric: tabular-nums; }
.agy-pre {
	max-height: 112px;
	margin: 0;
	padding: 8px 12px;
	overflow-y: auto;
	border-radius: var(--dsw-radius-sm);
	background: var(--agy-bg-subbox);
	color: var(--agy-text-secondary);
	font-family: var(--ds-font-family-code);
	font-size: 12px;
	line-height: 18px;
	white-space: pre-wrap;
	overflow-wrap: anywhere;
}
.agy-field-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 12px; }
.agy-field { display: flex; flex-direction: column; gap: 6px; color: var(--agy-text-secondary); font-size: 12px; line-height: 18px; }

.agy-console :is(button, input, select, a, [role="button"], [role="tabpanel"]):focus-visible,
.agy-modal-head button:focus-visible,
.agy-btn:focus-visible {
	outline: var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
	outline-offset: 1px;
}
@media (prefers-reduced-motion: reduce) {
	.agy-btn, .agy-tab, .agy-switch, .agy-switch-thumb, .agy-disclosure-btn, .agy-progress-fill { transition: none; }
}
`
