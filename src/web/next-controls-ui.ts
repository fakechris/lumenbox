/**
 * Shared control tokens and form-control primitives for the rebuilt UI.
 *
 * Keeps control heights, corner radii, select chevrons, focus rings, and inline
 * row alignment consistent across every view (sidebar, header bar, chat composer,
 * files, work, automations, boxes, and settings) in both light and dark themes.
 */

const chevronSvg = (stroke: string) =>
  `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='10' height='6'%3E%3Cpath d='M1 1l4 4 4-4' fill='none' stroke='${encodeURIComponent(stroke)}' stroke-width='1.4' stroke-linecap='round'/%3E%3C/svg%3E")`;

export const NEXT_CONTROLS_CSS = `
:root {
  --ctrl-sm: 30px;
  --ctrl-md: 34px;
  --ctrl-lg: 44px;
  --radius-sm: 6px;
  --radius-md: 8px;
  --radius-lg: 12px;
  --radius-input: var(--radius-md);
  --ctrl-px: 10px;
  --ctrl-select-pr: 28px;
  --ctrl-chevron: ${chevronSvg("#71675d")};
}
html[data-theme="dark"] {
  --ctrl-chevron: ${chevronSvg("#8492a6")};
}

/* Unified action button geometry: matches --ctrl-md inputs and selects in the same row. */
.act, .act-primary, .act-danger {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-height: var(--ctrl-md);
  padding: 0 14px;
  border-radius: var(--radius-md);
  line-height: 1.2;
}
.acts {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: none;
}
.setting > .acts:has(> label) {
  align-items: flex-end;
}

.model-directory-note { color: var(--muted); font-size: 13px; white-space: normal; overflow-wrap: anywhere; }
.model-picker { display: flex; gap: 6px; align-items: end; width: 100%; max-width: 420px; }
.model-picker > label { min-width: 0; flex: 1; }
.model-picker input[list] { width: 100%; min-width: 0; }
.model-picker input::-webkit-calendar-picker-indicator { display: none !important; }
.model-picker > select { width: 9em; max-width: 42%; min-width: 0; }

/* Unified select primitive: custom chevron with guaranteed right breathing room. */
select {
  appearance: none;
  -webkit-appearance: none;
  box-sizing: border-box;
  height: var(--ctrl-md);
  padding: 0 var(--ctrl-select-pr) 0 var(--ctrl-px);
  border-radius: var(--radius-md);
  border: 1px solid var(--border-strong);
  background: var(--surface) var(--ctrl-chevron) no-repeat right 9px center;
  color: var(--text);
  font: inherit;
  font-size: 13px;
  line-height: 1.2;
}
select:disabled {
  opacity: .55;
  cursor: not-allowed;
}

/* Unified single-line text inputs: exact height parity with select and .act buttons.
 * Wrapped in :where() so compact controls (.teams input, .desk input) and disabled state override cleanly. */
:where(input:not([type="checkbox"]):not([type="radio"]):not([type="file"]):not([type="hidden"])) {
  box-sizing: border-box;
  height: var(--ctrl-md);
  padding: 0 var(--ctrl-px);
  border-radius: var(--radius-md);
  border: 1px solid var(--border-strong);
  background: var(--bg);
  color: var(--text);
  font: inherit;
  font-size: 13.5px;
  line-height: 1.2;
}
input:not([type="checkbox"]):not([type="radio"]):not([type="file"]):not([type="hidden"]):disabled,
textarea:disabled {
  opacity: .55;
  color: var(--muted);
  background: var(--surface);
  border-color: var(--border);
  cursor: not-allowed;
}
.setting select,
#panel-inner .fold-body select {
  height: var(--ctrl-md);
  padding: 0 var(--ctrl-select-pr) 0 var(--ctrl-px);
  background: var(--bg) var(--ctrl-chevron) no-repeat right 9px center;
}
:where(.setting input:not([type="checkbox"]):not([type="radio"]):not([type="file"]):not([type="hidden"]),
.setting label input:not([type]),
.row .under input,
.find input,
.card-need input,
#panel-inner .fold-body input) {
  height: var(--ctrl-md);
  padding: 0 var(--ctrl-px);
  border-radius: var(--radius-md);
}

/* Compact tier (--ctrl-sm = 30px): header bar, sidebar team picker, inline table/fact pickers. */
header.bar .tools {
  align-items: center;
}
header.bar .act, header.bar .act-primary, header.bar .act-danger {
  min-height: var(--ctrl-sm);
  padding: 0 12px;
}
header.bar select,
#work-find,
.teams select,
.teams input,
.toolrows select,
.setting .fact select,
.member-target select,
.desk input {
  height: var(--ctrl-sm);
  font-size: 12.5px;
}
header.bar select,
.teams select,
.toolrows select,
.setting .fact select,
.member-target select {
  padding: 0 var(--ctrl-select-pr) 0 var(--ctrl-px);
  background: var(--surface) var(--ctrl-chevron) no-repeat right 9px center;
  border-color: var(--border);
}
.toolrows select,
.setting .fact select,
.member-target select {
  border-color: var(--border-strong);
}
.seg {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: var(--ctrl-sm);
  padding: 0 12px;
  border-radius: var(--radius-md);
}
.pager .act {
  min-height: 26px;
  padding: 0 10px;
  font-size: 12px;
}
.sandbox-head .act {
  min-height: 24px;
  padding: 0 8px;
  font-size: 11.5px;
  white-space: nowrap;
}

/* Sidebar team picker + add-agent "+" alignment. */
.teams:not([hidden]) {
  padding-right: 38px;
}
.side-add:has(+ .teams:not([hidden])) {
  top: 0;
  margin: 0 4px;
}
.side-add:has(+ .teams:not([hidden])) button {
  width: var(--ctrl-sm);
  height: var(--ctrl-sm);
  border-radius: var(--radius-md);
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

/* Large tier (--ctrl-lg = 44px): chat composer row parity. */
.composer textarea {
  min-height: var(--ctrl-lg);
  border-radius: var(--radius-lg);
  line-height: 1.45;
  field-sizing: content;
}
.composer .plus {
  width: var(--ctrl-lg);
  height: var(--ctrl-lg);
  border-radius: var(--radius-lg);
}
#composer-send {
  height: var(--ctrl-lg);
  min-height: var(--ctrl-lg);
  padding: 0 16px;
  border-radius: var(--radius-lg);
}

/* Shared keyboard focus ring for form controls and action buttons. */
select:focus-visible,
input:not([type="checkbox"]):not([type="radio"]):focus-visible,
textarea:focus-visible,
.act:focus-visible,
.act-primary:focus-visible,
.act-danger:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}
`;
