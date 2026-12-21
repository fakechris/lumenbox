/**
 * How lumenbox's own card elements look (docs/79, INV-1286), for both pages that draw an agent's card: the classic page
 * scopes it to its `.surface` frame, the session page to the card body. `scope` holds the elements' rules, `body` the
 * A2UI theme variables (its basic elements render in shadow roots and are reached only through them).
 */
export function showUiCss(scope: string, body: string): string {
  return `
${scope} .lb-table { border-collapse: collapse; width: 100%; font-size: 0.9rem; }
${scope} .lb-table th, ${scope} .lb-table td { border-bottom: 1px solid var(--border); padding: 6px 8px; text-align: left; vertical-align: top; }
${scope} .lb-table th { font-weight: 600; color: var(--text-soft); user-select: none; }
${scope} .lb-table .lb-end { text-align: right; font-variant-numeric: tabular-nums; }
${scope} .lb-table .lb-sel { width: 24px; }
${scope} .lb-table tr.lb-picked td { background: color-mix(in srgb, var(--accent) 10%, transparent); }
${scope} .lb-table caption { caption-side: bottom; font-size: 12px; color: var(--text-soft); padding-top: 6px; text-align: left; }
${scope} .lb-progress-title { font-weight: 600; }
${scope} .lb-bar { height: 6px; background: var(--border); border-radius: 3px; overflow: hidden; margin: 6px 0; }
${scope} .lb-bar-fill { height: 100%; background: var(--accent); transition: width 300ms ease; }
${scope} .lb-steps { list-style: none; padding: 0; margin: 4px 0; }
${scope} .lb-step { padding: 2px 0; }
${scope} .lb-step-done { color: var(--text-soft); }
${scope} .lb-step-doing { color: var(--accent); font-weight: 600; }
${scope} .lb-step-failed { color: var(--danger, #b00020); }
${scope} .lb-mark { display: inline-block; width: 1.2em; }
${scope} .lb-code { border: 1px solid var(--border); border-radius: var(--radius-md); overflow: hidden; margin: 6px 0; }
${scope} .lb-code-head { display: flex; justify-content: space-between; align-items: center; padding: 4px 8px; background: var(--surface); font-size: 12px; color: var(--text-soft); }
${scope} .lb-code-body { margin: 0; padding: 8px 10px; overflow-x: auto; font-size: 12.5px; line-height: 1.45; }
${scope} .lb-add { color: var(--ok, #0a7a3a); } ${scope} .lb-del { color: var(--danger, #b00020); } ${scope} .lb-hunk { color: var(--text-soft); }
${scope} .lb-approve-title { font-weight: 600; }
${scope} .lb-approve-row { display: flex; gap: 8px; align-items: center; margin-top: 8px; }
${scope} .lb-markdown p:first-child { margin-top: 0; } ${scope} .lb-markdown p:last-child { margin-bottom: 0; }
${scope} .lb-chart-title { font-weight: 600; margin-bottom: 4px; }
${scope} .lb-chart svg { display: block; }
${scope} .lb-chart-label, ${scope} .lb-chart-axis, ${scope} .lb-chart-value { font-size: 11px; fill: var(--text-soft); }
${scope} .lb-file { border: 1px solid var(--border); border-radius: var(--radius-md); padding: 6px 8px; margin: 6px 0; }
${scope} .lb-file-head { display: flex; justify-content: space-between; align-items: center; gap: 8px; }
${scope} .lb-file-name { font-weight: 600; }
${scope} .lb-file-body { margin: 6px 0 0; font-size: 12.5px; max-height: 320px; overflow: auto; }
${scope} .lb-file-image { max-width: 100%; margin-top: 6px; border-radius: var(--radius-md); }
/* The card's design language (INV-1286): A2UI's basic elements render in shadow roots, so they are
   reached through their theme variables; lumenbox's own elements are light DOM and styled here. */
${body} {
  --a2ui-font-size: 0.92rem; --a2ui-font-scale: 1.18; --a2ui-grid-base: 0.4rem;
  --a2ui-color-background: var(--surface-2, var(--surface)); --a2ui-color-on-background: var(--text);
  --a2ui-color-surface: var(--surface); --a2ui-color-on-surface: var(--text);
  --a2ui-color-primary: var(--accent); --a2ui-color-primary-hover: var(--accent-strong, var(--accent)); --a2ui-color-on-primary: #fff;
  --a2ui-color-secondary: var(--surface); --a2ui-color-secondary-hover: var(--surface-2, var(--surface)); --a2ui-color-on-secondary: var(--text);
  --a2ui-color-border: var(--border); --a2ui-border-radius: var(--radius-md); --a2ui-color-input: var(--surface); --a2ui-color-on-input: var(--text);
  --a2ui-column-gap: 10px; --a2ui-row-gap: 10px; --a2ui-line-height-body: 1.5;
  --a2ui-button-padding: 7px 14px; --a2ui-button-margin: 2px 0; --a2ui-button-font-weight: 600; --a2ui-button-border-radius: var(--radius-md);
  --a2ui-label-font-weight: 600; --a2ui-label-font-size: 12px;
  color: var(--text); line-height: 1.5;
}
${scope} .lb-badge { display: inline-block; padding: 1px 8px; border-radius: 999px; font-size: 11.5px; font-weight: 600; line-height: 1.6; letter-spacing: 0.01em; white-space: nowrap; border: 1px solid transparent; }
${scope} .lb-tone-ok { background: var(--ok-soft, #e3f3e8); color: var(--ok, #1f7a3f); border-color: color-mix(in srgb, var(--ok, #1f7a3f) 25%, transparent); }
${scope} .lb-tone-warn { background: var(--warn-soft, #fdf1dc); color: var(--warn, #9a6200); border-color: color-mix(in srgb, var(--warn, #9a6200) 25%, transparent); }
${scope} .lb-tone-danger { background: var(--danger-soft, #fbe9e7); color: var(--danger, #b04545); border-color: color-mix(in srgb, var(--danger, #b04545) 25%, transparent); }
${scope} .lb-tone-info { background: var(--accent-soft, #f4dfd2); color: var(--accent, #9f4f24); border-color: color-mix(in srgb, var(--accent) 25%, transparent); }
${scope} .lb-tone-neutral { background: var(--surface); color: var(--text-soft); border-color: var(--border); }
${scope} .lb-kv { display: grid; grid-template-columns: max-content 1fr; gap: 4px 14px; margin: 2px 0; }
${scope} .lb-kv dt { color: var(--text-soft); font-size: 12.5px; padding-top: 1px; }
${scope} .lb-kv dd { margin: 0; }
${scope} .lb-stat { padding: 8px 12px; border: 1px solid var(--border); border-radius: var(--radius-md); background: var(--surface); min-width: 88px; }
${scope} .lb-stat-value { font-size: 1.35rem; font-weight: 650; line-height: 1.15; font-variant-numeric: tabular-nums; letter-spacing: -0.01em; }
${scope} .lb-stat-unit { font-size: 0.8rem; font-weight: 500; color: var(--text-soft); margin-left: 2px; }
${scope} .lb-stat-delta { font-size: 12px; font-weight: 600; padding: 0 6px; border-radius: 999px; vertical-align: middle; }
${scope} .lb-stat-label { font-size: 12px; color: var(--text-soft); margin-top: 2px; }
${scope} .lb-stat.lb-tone-ok .lb-stat-value { color: var(--ok, #1f7a3f); } ${scope} .lb-stat.lb-tone-danger .lb-stat-value { color: var(--danger, #b04545); } ${scope} .lb-stat.lb-tone-warn .lb-stat-value { color: var(--warn, #9a6200); }
${scope} .lb-stat.lb-tone-ok, ${scope} .lb-stat.lb-tone-warn, ${scope} .lb-stat.lb-tone-danger, ${scope} .lb-stat.lb-tone-info { background: var(--surface); color: var(--text); }
${scope} .lb-callout { border-left: 3px solid var(--accent); background: var(--accent-soft, #f4dfd2); border-radius: 0 var(--radius-md) var(--radius-md) 0; padding: 8px 12px; color: var(--text); }
${scope} .lb-callout.lb-tone-ok { border-left-color: var(--ok, #1f7a3f); background: var(--ok-soft, #e3f3e8); }
${scope} .lb-callout.lb-tone-warn { border-left-color: var(--warn, #9a6200); background: var(--warn-soft, #fdf1dc); }
${scope} .lb-callout.lb-tone-danger { border-left-color: var(--danger, #b04545); background: var(--danger-soft, #fbe9e7); }
${scope} .lb-callout.lb-tone-neutral { border-left-color: var(--border-strong); background: var(--surface); }
${scope} .lb-callout-title { font-weight: 650; margin-bottom: 2px; }
${scope} .lb-callout-text p:first-child { margin-top: 0; } ${scope} .lb-callout-text p:last-child { margin-bottom: 0; }
${scope} .lb-link { color: var(--accent); text-decoration: none; border-bottom: 1px solid color-mix(in srgb, var(--accent) 35%, transparent); }
${scope} .lb-link:hover { border-bottom-color: var(--accent); }
${scope} .lb-link-host { font-size: 11px; color: var(--text-soft); margin-left: 4px; }
${scope} .lb-table th { font-size: 11.5px; letter-spacing: 0.03em; text-transform: uppercase; padding: 6px 8px 5px; border-bottom: 1px solid var(--border-strong); }
${scope} .lb-table td { padding: 7px 8px; line-height: 1.4; }
${scope} .lb-table tbody tr:nth-child(even) td { background: color-mix(in srgb, var(--surface-2, var(--surface)) 60%, transparent); }
${scope} .lb-table tbody tr:hover td { background: color-mix(in srgb, var(--accent) 6%, transparent); }
${scope} .lb-progress-title { font-size: 0.95rem; }
${scope} .lb-code-head { text-transform: none; }
`;
}
