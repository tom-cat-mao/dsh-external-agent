export const cssText = `
.ea-card { display: flex; flex-direction: column; min-width: 0; color: var(--dsw-alias-label-primary, #1f2328); font-size: 13px; }
.ea-card-body { display: flex; flex-direction: column; gap: 8px; padding: 6px 0 8px 24px; min-width: 0; }
.ea-summary-line { display: inline-flex; align-items: center; gap: 6px; min-width: 0; color: var(--dsw-alias-label-tertiary, #6b7280); font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 100%; }
.ea-chips { display: inline-flex; align-items: center; flex-wrap: wrap; gap: 4px; min-width: 0; }
.ea-pill { display: inline-flex; align-items: center; gap: 3px; padding: 1px 7px; border-radius: 999px; font-size: 11px; line-height: 17px; font-weight: 500; background: var(--dsw-alias-bg-layer-2, #f3f4f6); color: var(--dsw-alias-label-secondary, #4b5563); border: 0.5px solid var(--dsw-alias-border-l1, rgba(0,0,0,0.08)); white-space: nowrap; max-width: 180px; overflow: hidden; text-overflow: ellipsis; }
.ea-pill-mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 10.5px; }
.ea-pill-mode-readonly { background: color-mix(in srgb, var(--dsw-alias-state-business-primary, #3b6ef6) 10%, transparent); color: var(--dsw-alias-state-business-primary, #3b6ef6); }
.ea-pill-mode-write, .ea-pill-mode-yolo { background: color-mix(in srgb, var(--dsw-alias-state-warn-primary, #d97706) 12%, transparent); color: var(--dsw-alias-state-warn-label, #b45309); }
.ea-agent { font-weight: 500; }
.ea-agent-pi { background: color-mix(in srgb, #7c3aed 11%, transparent); color: #6d28d9; border-color: color-mix(in srgb, #7c3aed 20%, transparent); }
.ea-agent-codex { background: color-mix(in srgb, #059669 11%, transparent); color: #047857; border-color: color-mix(in srgb, #059669 20%, transparent); }
.ea-agent-claude { background: color-mix(in srgb, #ea580c 11%, transparent); color: #c2410c; border-color: color-mix(in srgb, #ea580c 20%, transparent); }
.ea-agent-kimi { background: color-mix(in srgb, #2563eb 11%, transparent); color: #1d4ed8; border-color: color-mix(in srgb, #2563eb 20%, transparent); }
.ea-agent-codebuddy { background: color-mix(in srgb, #0891b2 11%, transparent); color: #0e7490; border-color: color-mix(in srgb, #0891b2 20%, transparent); }
.ea-agent-qoder { background: color-mix(in srgb, #4f46e5 11%, transparent); color: #4338ca; border-color: color-mix(in srgb, #4f46e5 20%, transparent); }
.ea-agent-dsh { background: color-mix(in srgb, #db2777 10%, transparent); color: #be185d; border-color: color-mix(in srgb, #db2777 20%, transparent); }
.ea-agent-other { background: var(--dsw-alias-bg-layer-2, #f3f4f6); }
.ea-state-inline { display: inline-flex; align-items: center; gap: 4px; font-size: 11.5px; color: var(--dsw-alias-label-secondary, #4b5563); white-space: nowrap; }
.ea-state-inline[data-state="failed"], .ea-state-inline[data-state="error"], .ea-state-inline[data-state="refused"] { color: var(--dsw-alias-state-error-primary, #dc2626); }
.ea-state-inline[data-state="done"], .ea-state-inline[data-state="ok"] { color: var(--dsw-alias-state-success-primary, #16a34a); }
.ea-section { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
.ea-section-label { font-size: 11px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.04em; color: var(--dsw-alias-label-tertiary, #6b7280); }
.ea-pre { margin: 0; padding: 9px 11px; max-height: 320px; overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere; border-radius: var(--dsw-radius-md, 8px); border: 0.5px solid var(--dsw-alias-border-l1, rgba(0,0,0,0.08)); background: var(--dsw-alias-markdown-code-block, var(--dsw-alias-bg-layer-2, #f7f8fa)); color: var(--dsw-alias-label-primary, #1f2328); font: var(--dsw-font-markdown-code-block-small, 12px/1.55 ui-monospace, SFMono-Regular, Menlo, monospace); }
.ea-pre[data-error="true"] { color: var(--dsw-alias-state-error-primary, #dc2626); border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary, #dc2626) 28%, transparent); }
.ea-prompt-preview { margin: 0; color: var(--dsw-alias-label-secondary, #4b5563); font-size: 12.5px; line-height: 1.5; white-space: pre-wrap; overflow-wrap: anywhere; display: -webkit-box; -webkit-line-clamp: 5; -webkit-box-orient: vertical; overflow: hidden; }
.ea-prompt-preview-full { -webkit-line-clamp: unset; }
.ea-actions { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; margin-top: 2px; }
.ea-btn { display: inline-flex; align-items: center; justify-content: center; gap: 5px; padding: 4px 10px; min-height: 26px; border-radius: var(--dsw-radius-sm, 6px); border: 0.5px solid var(--dsw-alias-border-l2, rgba(0,0,0,0.12)); background: var(--dsw-alias-button-elevated-fill, var(--dsw-alias-bg-layer-1, #ffffff)); color: var(--dsw-alias-label-primary, #1f2328); font-size: 12px; font-weight: 500; line-height: 1.2; cursor: pointer; transition: background 120ms ease, border-color 120ms ease; }
.ea-btn:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover, #f0f2f5); }
.ea-btn:disabled { opacity: 0.55; cursor: not-allowed; }
.ea-btn:focus-visible { outline: 2px solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary, #3b6ef6)); outline-offset: 1px; }
.ea-btn-primary { background: var(--dsw-alias-button-primary-fill, var(--dsw-alias-state-business-primary, #3b6ef6)); border-color: transparent; color: #ffffff; }
.ea-btn-primary:hover:not(:disabled) { background: var(--dsw-alias-button-primary-hover, #2f5fe0); }
.ea-btn-danger { color: var(--dsw-alias-state-error-primary, #dc2626); border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary, #dc2626) 32%, transparent); }
.ea-btn-danger:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover-danger, rgba(220,38,38,0.08)); }
.ea-btn-ghost { border-color: transparent; background: transparent; color: var(--dsw-alias-label-secondary, #4b5563); }
.ea-btn-ghost:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover, #f0f2f5); }
.ea-icon-btn { display: inline-flex; align-items: center; justify-content: center; width: 26px; height: 26px; padding: 0; border-radius: var(--dsw-radius-sm, 6px); border: 0.5px solid transparent; background: transparent; color: var(--dsw-alias-label-secondary, #4b5563); cursor: pointer; }
.ea-icon-btn:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover, #f0f2f5); color: var(--dsw-alias-label-primary, #1f2328); }
.ea-compare-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(190px, 1fr)); gap: 8px; }
.ea-compare-slot { display: flex; flex-direction: column; gap: 6px; min-width: 0; padding: 9px 10px; border-radius: var(--dsw-radius-md, 8px); border: 0.5px solid var(--dsw-alias-border-l1, rgba(0,0,0,0.08)); background: var(--dsw-alias-card-fill, var(--dsw-alias-bg-layer-1, #ffffff)); }
.ea-compare-slot-head { display: flex; align-items: center; justify-content: space-between; gap: 6px; flex-wrap: wrap; }
.ea-compare-slot pre { max-height: 260px; }
.ea-notice { padding: 6px 9px; border-radius: var(--dsw-radius-sm, 6px); font-size: 12px; line-height: 1.45; background: color-mix(in srgb, var(--dsw-alias-state-warn-primary, #d97706) 10%, transparent); color: var(--dsw-alias-state-warn-label, #b45309); }
.ea-notice-error { background: color-mix(in srgb, var(--dsw-alias-state-error-primary, #dc2626) 9%, transparent); color: var(--dsw-alias-state-error-primary, #dc2626); }
.ea-muted { color: var(--dsw-alias-label-tertiary, #6b7280); font-size: 11.5px; }

.ea-panel { display: flex; flex-direction: column; height: 100%; min-height: 0; gap: 8px; padding: 10px; box-sizing: border-box; color: var(--dsw-alias-label-primary, #1f2328); font-family: var(--dsw-font-family, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif); font-size: 12.5px; }
.ea-panel-top { display: flex; flex-direction: column; gap: 8px; flex: none; }
.ea-summary-bar { display: flex; align-items: center; flex-wrap: wrap; gap: 8px 10px; padding: 8px 10px; border-radius: var(--dsw-radius-md, 8px); background: var(--dsw-alias-bg-layer-1, #f7f8fa); border: 0.5px solid var(--dsw-alias-border-l1, rgba(0,0,0,0.08)); }
.ea-summary-item { display: inline-flex; align-items: center; gap: 4px; font-size: 12px; color: var(--dsw-alias-label-secondary, #4b5563); }
.ea-summary-item strong { color: var(--dsw-alias-label-primary, #1f2328); font-weight: 600; }
.ea-summary-tokens { flex-basis: 100%; font-size: 11px; color: var(--dsw-alias-label-tertiary, #6b7280); font-variant-numeric: tabular-nums; }
.ea-toolbar { display: flex; align-items: center; justify-content: space-between; gap: 6px; flex-wrap: wrap; }
.ea-seg { display: inline-flex; padding: 2px; gap: 2px; border-radius: var(--dsw-radius-md, 8px); background: var(--dsw-alias-bg-layer-2, #f3f4f6); border: 0.5px solid var(--dsw-alias-border-l1, rgba(0,0,0,0.06)); }
.ea-seg-btn { border: 0; background: transparent; color: var(--dsw-alias-label-secondary, #4b5563); padding: 3px 9px; font-size: 11.5px; font-weight: 500; border-radius: var(--dsw-radius-sm, 6px); cursor: pointer; line-height: 1.4; }
.ea-seg-btn[data-active="true"] { background: var(--dsw-alias-bg-layer-1, #ffffff); color: var(--dsw-alias-label-primary, #1f2328); box-shadow: 0 1px 2px rgba(0,0,0,0.06); }
.ea-panel-list { flex: 1; min-height: 0; overflow-y: auto; display: flex; flex-direction: column; gap: 8px; padding-right: 1px; }
.ea-task-card { display: flex; flex-direction: column; gap: 7px; padding: 10px 11px; border-radius: var(--dsw-radius-lg, 12px); background: var(--dsw-alias-card-fill, var(--dsw-alias-bg-layer-1, #ffffff)); border: 0.5px solid var(--dsw-alias-border-l1, rgba(0,0,0,0.1)); transition: border-color 150ms ease, box-shadow 150ms ease; }
.ea-task-card[data-focused="true"] { border-color: var(--dsw-alias-state-business-primary, #3b6ef6); box-shadow: 0 0 0 2px color-mix(in srgb, var(--dsw-alias-state-business-primary, #3b6ef6) 18%, transparent); }
.ea-task-row1 { display: flex; align-items: center; gap: 6px; min-width: 0; }
.ea-task-title { display: inline-flex; align-items: center; gap: 5px; min-width: 0; font-weight: 600; color: var(--dsw-alias-label-primary, #1f2328); }
.ea-task-model { font-weight: 400; color: var(--dsw-alias-label-tertiary, #6b7280); font-size: 11.5px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ea-spacer { flex: 1; min-width: 4px; }
.ea-task-elapsed { font-size: 11px; color: var(--dsw-alias-label-tertiary, #6b7280); font-variant-numeric: tabular-nums; white-space: nowrap; }
.ea-task-row2 { display: flex; flex-direction: column; gap: 5px; min-width: 0; }
.ea-task-brief { margin: 0; font-size: 12.5px; line-height: 1.45; color: var(--dsw-alias-label-primary, #1f2328); cursor: pointer; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; overflow-wrap: anywhere; }
.ea-task-brief[data-open="true"] { -webkit-line-clamp: unset; }
.ea-task-meta { display: flex; align-items: center; flex-wrap: wrap; gap: 5px; min-width: 0; }
.ea-cwd { font-size: 11px; color: var(--dsw-alias-label-tertiary, #6b7280); font-family: ui-monospace, SFMono-Regular, Menlo, monospace; max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ea-meter-wrap { display: flex; align-items: center; gap: 8px; font-size: 10.5px; color: var(--dsw-alias-label-tertiary, #6b7280); font-variant-numeric: tabular-nums; }
.ea-meter { flex: 1; height: 3px; min-width: 40px; border-radius: 2px; background: var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.25)); overflow: hidden; }
.ea-meter-fill { height: 100%; border-radius: 2px; background: var(--dsw-alias-state-business-primary, #3b6ef6); transition: width 250ms ease; }
.ea-meter-fill[data-hot="true"] { background: var(--dsw-alias-state-warn-primary, #d97706); }
.ea-task-body { display: flex; flex-direction: column; gap: 7px; padding-top: 6px; border-top: 0.5px solid var(--dsw-alias-border-l1, rgba(0,0,0,0.06)); }
.ea-verify { font-size: 11.5px; color: var(--dsw-alias-state-success-primary, #16a34a); }
.ea-stderr { margin: 0; padding: 7px 9px; border-radius: var(--dsw-radius-sm, 6px); background: color-mix(in srgb, var(--dsw-alias-state-error-primary, #dc2626) 9%, transparent); color: var(--dsw-alias-state-error-primary, #dc2626); font: 11px/1.45 ui-monospace, SFMono-Regular, Menlo, monospace; white-space: pre-wrap; overflow-wrap: anywhere; max-height: 140px; overflow-y: auto; }
.ea-pager { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; }
.ea-composer { display: flex; flex-direction: column; gap: 6px; padding: 8px; border-radius: var(--dsw-radius-md, 8px); background: var(--dsw-alias-bg-layer-2, #f7f8fa); border: 0.5px solid var(--dsw-alias-border-l1, rgba(0,0,0,0.07)); }
.ea-composer-tabs { display: flex; align-items: center; gap: 4px; }
.ea-textarea { width: 100%; min-height: 54px; max-height: 180px; resize: vertical; box-sizing: border-box; padding: 6px 8px; border-radius: var(--dsw-radius-sm, 6px); border: 0.5px solid var(--dsw-alias-border-l2, rgba(0,0,0,0.14)); background: var(--dsw-alias-bg-layer-1, #ffffff); color: var(--dsw-alias-label-primary, #1f2328); font: inherit; font-size: 12px; line-height: 1.45; }
.ea-textarea:focus { outline: 1.5px solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary, #3b6ef6)); outline-offset: 0; }
.ea-error-inline { font-size: 11.5px; color: var(--dsw-alias-state-error-primary, #dc2626); overflow-wrap: anywhere; }
.ea-empty { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 8px; text-align: center; padding: 28px 14px; color: var(--dsw-alias-label-tertiary, #6b7280); }
.ea-empty-title { font-size: 13px; font-weight: 600; color: var(--dsw-alias-label-secondary, #4b5563); }
.ea-empty-hint { font-size: 12px; line-height: 1.5; max-width: 260px; }
.ea-compare-bar { display: flex; flex-direction: column; gap: 6px; flex: none; padding: 8px 10px; border-radius: var(--dsw-radius-md, 8px); border: 0.5px solid var(--dsw-alias-border-l1, rgba(0,0,0,0.1)); background: var(--dsw-alias-bg-layer-2, #f7f8fa); }
.ea-compare-strip { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 8px; max-height: 300px; overflow: auto; }
.ea-card-error-text { color: var(--dsw-alias-state-error-primary, #dc2626); }
`;

export function injectStyles(doc?: Document): () => void {
	const target = doc ?? (typeof document !== 'undefined' ? document : undefined);
	if (!target || !target.head || typeof target.createElement !== 'function') return () => {};
	const node = target.createElement('style');
	node.setAttribute('data-dsh-external-agent', '1');
	node.textContent = cssText;
	target.head.appendChild(node);
	let removed = false;
	return () => {
		if (removed) return;
		removed = true;
		if (node.parentNode) node.parentNode.removeChild(node);
		else if (typeof node.remove === 'function') node.remove();
	};
}
