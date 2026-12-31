/**
 * Grouped two-column Settings workspace (INV-2776): organises settings into four intuitive groups
 * (General, Connectors & Capabilities, Security & Controls, Organisation Governance), unlocks
 * connector/skill/security/topology entries for regular organisation members (driver), and adds
 * Cmd/Ctrl+, to open and Esc to return to the previous conversation.
 */
// Shared with the standalone admin console, which has no chat workspace.
const COMPACT_SETTINGS = `
  .settings-shell { grid-template-columns: minmax(0, 1fr); gap: var(--set-stage-gap); }
  .settings-nav { position: static; padding: 0 0 8px; max-height: none; overflow: visible; border: 0; border-bottom: var(--set-border-card); gap: 4px; }
  .settings-nav { flex-flow: row wrap; align-items: center; gap: 6px; }
  .settings-nav > :not(.settings-compact, .settings-help) { display: none; }
  .settings-compact { display: block; flex: 1 1 160px; min-width: 0; padding: 8px; border-radius: 8px; border: var(--set-border-card); background: var(--surface); color: var(--text); font: inherit; }
  .settings-nav .settings-help { flex-direction: row; align-items: center; margin: 0; }
  .settings-help .settings-group-title { padding: 0 4px; }
  .settings-item { width: auto; padding: 6px 10px; }
  .settings-stage-head { flex-wrap: wrap; }
  .settings-stage > .setting > .list > button.row { flex-wrap: nowrap; }
`;

export const NEXT_SETTINGS_WORKSPACE_CSS = `
:root {
  --set-shell-max: 1120px;
  --set-nav-w: 212px;
  --set-shell-gap: 20px;
  --set-stage-gap: 12px;
  --set-card-gap: 10px;
  --set-card-pad: 12px 14px;
  --set-card-pad-lg: 14px 16px;
  --set-inset-pad: 10px 12px;
  --set-radius-card: 12px;
  --set-radius-inset: 10px;
  --set-radius-control: 9px;
  --set-radius-pill: 999px;
  --set-surface-card: var(--surface);
  --set-surface-inset: var(--bg);
  --set-surface-track: var(--rail);
  --set-border-card: 1px solid var(--border);
  --set-border-strong: 1px solid var(--border-strong);
  --set-shadow-card: none;
  --set-fs-stage: 18px;
  --set-fs-group: 15px;
  --set-fs-card: 14px;
  --set-fs-nav: 13.5px;
  --set-fs-body: 13px;
  --set-fs-meta: 12.5px;
  --set-fs-label: 11.5px;
  --set-fs-kpi: 22px;
}
body[data-view="settings"] #view { container: settings-view / inline-size; }
.settings-shell { display: grid; grid-template-columns: var(--set-nav-w) minmax(0, 1fr); gap: var(--set-shell-gap); max-width: var(--set-shell-max); align-items: start; }
.settings-nav { position: sticky; top: 0; max-height: calc(100dvh - 128px); overflow: auto; padding-right: 10px; border-right: var(--set-border-card); display: flex; flex-direction: column; gap: var(--set-card-gap); }
.settings-compact { display: none; }
.settings-nav-search { width: 100%; padding: 6px 10px; border-radius: var(--set-radius-control); border: var(--set-border-card); background: var(--set-surface-inset); color: var(--text); font: inherit; font-size: var(--set-fs-meta); }
.settings-nav-search:focus { outline: none; border-color: var(--accent); }
.settings-nav-empty { display: flex; flex-direction: column; align-items: flex-start; gap: 8px; padding: 10px;
  border-radius: var(--set-radius-control); border: var(--set-border-card); background: var(--set-surface-card); color: var(--muted); font-size: var(--set-fs-meta); }
.settings-nav .settings-group + .settings-group { margin-top: 6px; }
.settings-group { display: flex; flex-direction: column; gap: 2px; }
.settings-group-title { font-size: var(--set-fs-label); font-weight: 600; color: var(--muted); letter-spacing: .04em; padding: 4px 10px 2px; }
.settings-item { display: flex; align-items: center; justify-content: space-between; gap: 8px; width: 100%; text-align: left; padding: 8px 10px; border-radius: var(--set-radius-control); font-size: var(--set-fs-nav); color: var(--soft); }
a.settings-item { text-decoration: none; }
a.settings-item::after { content: "↗"; }
.settings-item:hover { background: var(--set-surface-track); color: var(--text); }
.settings-item[aria-current="page"] { background: var(--accent-soft); color: var(--accent); font-weight: 600; }
.settings-stage { min-width: 0; display: flex; flex-direction: column; gap: var(--set-stage-gap); }
.settings-stage-head { display: flex; align-items: flex-start; justify-content: space-between; gap: var(--set-stage-gap); padding-bottom: 10px; border-bottom: var(--set-border-card); }
.settings-stage-head h2 { line-height: 1.35; text-wrap: balance; margin: 0; font-size: var(--set-fs-stage); font-weight: 600; }
.settings-stage-head p {
  margin: 4px 0 0; color: var(--muted); font-size: var(--set-fs-body); max-inline-size: 52em;
  line-height: 1.6; text-wrap: balance; overflow-wrap: anywhere; text-autospace: normal;
}
.settings-stage .setting > :is(p.why, p.note, .guidance) {
  max-inline-size: var(--reading-measure); line-height: 1.65; text-wrap: pretty; overflow-wrap: anywhere;
  text-autospace: normal;
}
.settings-stage .setting > :is(.setting-head, .group) + p.why { margin-block: 4px 12px; }
.settings-stage .setting { max-width: none; }
.settings-stage > .setting { border: none; border-bottom: var(--set-border-card); border-radius: 0; background: none; padding: 8px 0 20px; margin: 0; }
.settings-stage .setting label.tool, .settings-stage .setting label:has(> input[type="checkbox"]) { flex-direction: row; align-items: center; justify-content: flex-start; gap: 8px; width: auto; cursor: pointer; }
.settings-stage .setting label.tool input[type="checkbox"], .settings-stage .setting label:has(> input[type="checkbox"]) > input[type="checkbox"] { width: auto; margin: 0; padding: 0; flex: none; }
.settings-stage .setting .fields { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 10px 14px; align-items: end; margin: 10px 0; }
.settings-stage .setting .settings-grid-2 { align-items: end; margin: 10px 0; }
.settings-stage .setting .settings-grid-2 input:not([type="checkbox"]), .settings-stage .setting .settings-grid-2 select { width: 100%; min-width: 0; }
.settings-stage .setting .model-picker { align-items: flex-end; gap: 8px; }
.settings-stage .setting .model-picker > label { flex: 1 1 auto; min-width: 0; }
.settings-stage .setting .model-picker > select { width: auto; flex: none; max-width: min(42%, 150px); }
.settings-stage > .setting > .group { font-size: var(--set-fs-group); color: var(--text); letter-spacing: 0; }
.settings-stage > .setting > .list > button.row { margin: 0; padding: 11px 8px; border: 0; border-radius: var(--set-radius-control); background: transparent; }
.settings-stage > .setting > .list > button.row::after { content: "›"; color: var(--muted); font-size: 18px; }
.settings-stage > .setting > .list > button.row:hover { background: var(--set-surface-track); }
.settings-subtabs { display: inline-flex; gap: 2px; background: var(--set-surface-track); border-radius: var(--set-radius-control); padding: 3px; align-self: flex-start; flex-wrap: wrap; }
.setting-head { display: flex; align-items: center; justify-content: space-between; gap: var(--set-stage-gap); flex-wrap: wrap; margin-bottom: 6px; }
.setting-head > h2.group { margin: 0; font-size: var(--set-fs-group); color: var(--text); letter-spacing: 0; }
.setting-head-left { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; min-width: 0; }
.setting-head-left > h2.group { margin: 0; font-size: var(--set-fs-group); color: var(--text); letter-spacing: 0; }
.settings-grid-2 { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--set-stage-gap); margin-top: 8px; }
.gateway-card {
  display: flex; flex-direction: column; gap: 8px; padding: var(--set-card-pad-lg); border: var(--set-border-card);
  border-radius: var(--set-radius-card); background: var(--set-surface-card); box-shadow: var(--set-shadow-card); min-width: 0; font-variant-numeric: tabular-nums;
}
.gateway-head { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; }
.gateway-head h3 { margin: 0; font-size: var(--set-fs-card); font-weight: 600; color: var(--text); }
.gateway-kpi { font-size: var(--set-fs-kpi); font-weight: 600; letter-spacing: -.02em; color: var(--text); line-height: 1.25; }
.gateway-meta { font-size: var(--set-fs-meta); color: var(--soft); line-height: 1.45; }
.gateway-scope { font-size: 12px; color: var(--muted); line-height: 1.45; margin: 0; }
.gateway-foot { margin-top: auto; padding-top: 6px; display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.setting-list { display: flex; flex-direction: column; gap: 8px; margin-top: 10px; max-width: none; }
.settings-stage > .setting > .acts, .settings-stage > .setting > .fold { margin-top: 10px; }
.exception-row, .event-row { align-items: flex-start; flex-wrap: wrap; }
.exception-row .body .title, .exception-row .body .why, .event-row .body .title, .event-row .body .why { white-space: normal; overflow: visible; text-overflow: clip; overflow-wrap: anywhere; }
.exception-row details { margin-top: 6px; }
.exception-row pre.said {
  margin: 6px 0 0; padding: 8px 10px; border-radius: var(--set-radius-control); background: var(--set-surface-inset);
  font: 12px/1.5 "IBM Plex Mono", ui-monospace, monospace; white-space: pre-wrap; overflow-wrap: anywhere; max-height: 220px; overflow: auto;
}
.event-words {
  margin-top: 5px; padding: 6px 10px; border-radius: var(--set-radius-control); background: var(--set-surface-inset);
  color: var(--soft); font-size: var(--set-fs-meta); line-height: 1.45; white-space: pre-wrap; overflow-wrap: anywhere;
}
.event-steps { margin-top: 6px; padding-left: 10px; border-left: 2px solid var(--border); display: flex; flex-direction: column; gap: 2px; font-size: 12px; color: var(--muted); }
.gov-subcard {
  margin-top: 14px; padding: var(--set-card-pad-lg); border: var(--set-border-card); border-radius: var(--set-radius-card);
  background: var(--set-surface-card); box-shadow: var(--set-shadow-card); display: flex; flex-direction: column; gap: 8px;
}
.governance-row .body { min-width: 0; overflow-wrap: anywhere; }
.governance-row .why, .gov-subcard .why, .settings-stage > .setting > .why, .settings-stage .fold-body > .why { white-space: normal; overflow: visible; text-overflow: clip; overflow-wrap: anywhere; }
.search-shell { max-width: 860px; margin: 0 auto; display: flex; flex-direction: column; gap: 14px; }
.search-shell > .setting { max-width: none; }
.search-bar { display: flex; flex-wrap: wrap; gap: var(--set-card-gap); align-items: center; }
.search-bar input[type="search"] { flex: 1 1 260px; min-width: 200px; width: auto; padding: 8px 12px; border-radius: var(--set-radius-control); border: var(--set-border-strong); background: var(--set-surface-inset); font: inherit; }
.search-shell label.tool { flex-direction: row; align-items: center; gap: 8px; width: auto; margin: 10px 0 6px; cursor: pointer; }
.search-shell label.tool input[type="checkbox"] { width: auto; margin: 0; padding: 0; }
.search-hit { padding: var(--set-card-pad); border: var(--set-border-card); border-radius: var(--set-radius-card); background: var(--set-surface-card); box-shadow: var(--set-shadow-card); display: flex; flex-direction: column; gap: 6px; }
.search-hit-head { display: flex; align-items: center; justify-content: space-between; gap: var(--set-card-gap); flex-wrap: wrap; }
.search-hit-snippet { font-size: var(--set-fs-nav); line-height: 1.5; overflow-wrap: anywhere; color: var(--text); }
.setting-alert { border-left: 3px solid var(--warn); padding-left: 14px; }
.setting-alert[data-disk="critical"] { border-left-color: var(--bad); }
.setting-alert .alert-title { color: var(--warn); }
.setting-alert[data-disk="critical"] .alert-title { color: var(--bad); }
.setting-error { padding: var(--set-inset-pad); border: 1px solid var(--bad); border-radius: var(--set-radius-inset); background: var(--set-surface-inset); color: var(--bad); font-size: var(--set-fs-body); margin-top: 8px; }
.subtab-badge {
  display: inline-flex; align-items: center; justify-content: center; padding: 1px 6px; margin-left: 5px;
  border-radius: var(--set-radius-pill); font-size: 11px; font-weight: 600; background: var(--accent-soft); color: var(--accent); font-variant-numeric: tabular-nums;
}
.person-row { padding: var(--set-card-pad); border: var(--set-border-card); border-radius: var(--set-radius-card); background: var(--set-surface-card); box-shadow: var(--set-shadow-card); display: flex; flex-direction: column; gap: 6px; }
.person-row > .fact { border-top: 0; padding: 0; align-items: center; flex-wrap: wrap; gap: 8px; }
.person-row > .why { white-space: normal; overflow: visible; text-overflow: clip; overflow-wrap: anywhere; }
.person-row select { width: auto; min-width: 110px; }
.invite-panel {
  margin-top: 12px; padding: var(--set-card-pad); border: 1px dashed var(--border-strong); border-radius: var(--set-radius-card);
  background: var(--set-surface-inset); display: flex; flex-direction: column; gap: var(--set-card-gap);
}
.invite-panel > h3.group { margin: 0; font-size: var(--set-fs-body); color: var(--soft); }
.invite-panel > .acts { align-items: flex-end; flex-wrap: wrap; }
.invite-panel > .acts > label { flex: 1 1 160px; min-width: 140px; }
.gov-subcard .acts input { flex: 1 1 120px; width: auto; }
.audit-filters { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: var(--set-card-gap); align-items: end; margin: 10px 0; }
.audit-summary {
  display: flex; align-items: center; justify-content: space-between; gap: var(--set-card-gap); flex-wrap: wrap;
  padding: 8px 12px; border-radius: var(--set-radius-inset); background: var(--set-surface-inset); font-size: var(--set-fs-meta); color: var(--soft); margin-bottom: 8px; font-variant-numeric: tabular-nums;
}
.export-strip { display: flex; align-items: center; justify-content: space-between; gap: 14px; flex-wrap: wrap; }
.export-strip-copy { flex: 1 1 320px; min-width: 0; display: flex; flex-direction: column; gap: 4px; }
.export-strip-copy .guidance { margin: 0; }
.audit-cmd-row { display: flex; flex-direction: column; gap: 3px; padding: var(--set-inset-pad); border: var(--set-border-card); border-radius: var(--set-radius-inset); background: var(--set-surface-card); }
.audit-cmd-row code { font: 12px/1.45 "IBM Plex Mono", ui-monospace, monospace; white-space: pre-wrap; overflow-wrap: anywhere; }
.guest-agent-row { padding: var(--set-inset-pad); border: var(--set-border-card); border-radius: var(--set-radius-inset); background: var(--set-surface-card); display: flex; flex-direction: column; gap: 8px; }
.guest-agent-row .guest-warning { margin: 0; white-space: normal; overflow-wrap: anywhere; color: var(--warn-text, inherit); }
.guest-agent-head { display: flex; align-items: center; justify-content: space-between; gap: var(--set-card-gap); flex-wrap: wrap; }
.guest-agent-head select { width: auto; min-width: 150px; }
.guest-hold-list { display: flex; flex-direction: column; gap: 6px; padding: var(--set-inset-pad); border-radius: var(--set-radius-inset); background: var(--set-surface-inset); border: var(--set-border-card); margin: 10px 0; }
.guest-hold-list label.tool, .setting-list label.tool { flex-direction: row; align-items: center; gap: 8px; width: auto; margin: 0; cursor: pointer; }
.guest-hold-list input[type="checkbox"] { width: auto; margin: 0; padding: 0; }
.sup-run-card { padding: var(--set-card-pad); border: var(--set-border-card); border-radius: var(--set-radius-card); background: var(--set-surface-card); box-shadow: var(--set-shadow-card); display: flex; flex-direction: column; gap: 8px; }
.sup-run-head { display: flex; align-items: center; justify-content: space-between; gap: var(--set-card-gap); width: 100%; text-align: left; padding: 0; background: none; border: 0; color: inherit; cursor: pointer; }
.sup-run-head > span:first-child { min-width: 0; overflow-wrap: anywhere; font-weight: 500; }
.calib-row { padding: var(--set-inset-pad); border: var(--set-border-card); border-radius: var(--set-radius-inset); background: var(--set-surface-card); display: flex; flex-direction: column; gap: 4px; }
.calib-row-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
.calib-item { padding: var(--set-card-pad); border: var(--set-border-card); border-radius: var(--set-radius-card); background: var(--set-surface-card); box-shadow: var(--set-shadow-card); display: flex; flex-direction: column; gap: 8px; }
.memory-list { display: flex; flex-direction: column; gap: 8px; margin-top: 8px; }
.memory-list > .fact { flex-wrap: wrap; align-items: flex-start; gap: 8px; padding: var(--set-inset-pad); border: var(--set-border-card); border-radius: var(--set-radius-inset); background: var(--set-surface-card); }
.memory-list > .fact > span:first-child { flex: 1 1 260px; min-width: 0; }
.memory-list > .fact .why { white-space: normal; overflow: visible; text-overflow: clip; overflow-wrap: anywhere; }
.standing-grant { align-items: flex-start; overflow-wrap: anywhere; }
.standing-grant > button { flex: none; }
.memory-source-under { flex-basis: 100%; min-width: 0; }
.memory-source-under summary { cursor: pointer; color: var(--soft); }
.memory-source-under { overflow-wrap: anywhere; }
.memory-source-list { max-height: 12rem; overflow: auto; margin-block: 8px; }
.setting .memory-source-list label { flex-direction: row; align-items: baseline; gap: 8px; padding: 4px; }
.setting .memory-source-list label[hidden] { display: none; }
.setting .memory-source-list input[type="radio"] { width: auto; flex: none; }
.memory-source-list label:has(:checked) { background: var(--set-surface-inset); }
.memory-source-under .acts { flex-wrap: wrap; gap: 6px; }
.memory-list > .fact > .acts { flex-wrap: wrap; max-width: 100%; }
.memory-list > .fact > span:first-child { overflow-wrap: anywhere; }
.memory-item-card {
  padding: var(--set-card-pad); border: var(--set-border-card); border-radius: var(--set-radius-card);
  background: var(--set-surface-card); box-shadow: var(--set-shadow-card); display: flex; flex-direction: column; gap: 8px;
}
.model-action { display: flex; align-items: end; flex-wrap: wrap; gap: 8px; }
.model-action > .model-picker { flex: 1 1 320px; min-width: 0; }
.model-action > button { flex: none; }
.settings-stage .model-directory-note { margin: 6px 0 0; }
.settings-stage .model-options { margin-bottom: 12px; }
.settings-stage .model-options > label, .settings-stage .fold > .model-action { margin-top: 10px; }
.settings-stage .model-options input[type="number"], .settings-stage .fold:has(> .model-action) > label > select { width: 100%; max-width: 420px; }
.settings-stage .model-defaults > button { align-self: flex-start; }
.model-key-row { max-width: 420px; display: flex; gap: 8px; align-items: center; flex-wrap: wrap; margin-top: 8px; }
.model-key-row input { flex: 1 1 220px; width: auto; }
.settings-stage .tc-connect input { min-width: min(320px, 100%); }
body[data-view="boxes"] .row { align-items: flex-start; }
.setting > label.box-backup-check, .box-backup-check { display: flex; flex-direction: row; align-items: flex-start; gap: 8px; font-size: 13px; cursor: pointer; }
.setting > label.box-backup-check input[type="checkbox"], .box-backup-check input[type="checkbox"] { width: auto; flex: none; margin: 3px 0 0; }
.box-backup-copy { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
#work-system { border: 1px solid var(--border); background: var(--surface); border-radius: 8px; }
#work-system[aria-pressed="true"] { border-color: var(--accent); background: var(--accent-soft); color: var(--accent); }
body[data-view="auto"] #view > .empty { text-align: left; max-width: 560px; padding-left: 4px; }
@media (max-width: 860px) { ${COMPACT_SETTINGS} }
@container settings-view (max-width: 620px) { ${COMPACT_SETTINGS} }
@media (max-width: 680px) {
  .settings-grid-2 { grid-template-columns: minmax(0, 1fr); }
}
@container settings-view (max-width: 520px) {
  .settings-grid-2 { grid-template-columns: minmax(0, 1fr); }
}
`;

export const NEXT_SETTINGS_WORKSPACE_JS = `
var SETTINGS_GROUPS = [
  { key: "general", panes: ["mine", "appearance", "model", "memory", "organisations"] },
  { key: "connectors", panes: ["doors", "boxes", "skills", "machine"] },
  { key: "security", panes: ["vault", "supervision"] },
  { key: "org", panes: ["organisation", "topology", "team", "audit", "guests"] },
];

var DRIVER_SETTINGS_PANES = ["mine", "memory", "doors", "boxes", "skills", "vault", "supervision"];

function settingsGroupsFor(panes) {
  var available = new Set(panes || []), placed = new Set(), groups = [];
  SETTINGS_GROUPS.forEach(function (group) {
    var items = group.panes.filter(function (pane) {
      if (!available.has(pane) || placed.has(pane)) return false;
      placed.add(pane);
      return true;
    });
    if (group.key === "org" && typeof isOrganisation === "function" && !isOrganisation()) {
      var security = groups.find(function (row) { return row.key === "security"; });
      if (security) security.panes.push.apply(security.panes, items);
      else if (items.length) groups.push({ key: "security", panes: items });
    } else if (items.length) groups.push({ key: group.key, panes: items });
  });
  var rest = (panes || []).filter(function (pane) { return !placed.has(pane); });
  if (rest.length) groups.push({ key: "general", panes: rest });
  return groups;
}

function memberCapabilityCard(view, title, about, rows, action) {
  var box = el("section", "setting");
  box.appendChild(el("h2", "group", title));
  box.appendChild(el("p", "why", about));
  (rows || []).forEach(function (item) {
    var line = el("div", "fact");
    line.appendChild(el("span", "", item.label));
    line.appendChild(el("span", "why", item.value));
    box.appendChild(line);
  });
  if (action) {
    var acts = el("div", "acts"), btn = el("button", "act", action.label);
    btn.addEventListener("click", action.run);
    acts.appendChild(btn);
    box.appendChild(acts);
  }
  view.appendChild(box);
}

function renderMemberDoorsSummary(view) {
  if (typeof renderAppsConnectorsBlock === "function") {
    renderAppsConnectorsBlock(view);
  }
  memberCapabilityCard(
    view,
    t("ui.pane.doors"),
    t("ui.next.settings.memberDoorsHint"),
    [
      { label: t("ui.next.settings.homeAgent"), value: (settings.me && settings.me.homeAgentId && typeof agentName === "function") ? agentName(settings.me.homeAgentId) : t("ui.next.config.default") },
    ],
    { label: t("ui.pane.mine"), run: function () { openSettingsPane("mine"); } }
  );
}

function renderMemberBoxesSummary(view) {
  memberCapabilityCard(
    view,
    t("ui.pane.boxes"),
    t("ui.next.settings.memberBoxesHint"),
    [],
    { label: t("ui.next.side.boxes2"), run: function () { navigateView("boxes"); } }
  );
}

function returnFromSettings() {
  var target = settings.returnView && settings.returnView !== "settings" && settings.returnView !== "system" ? settings.returnView : "chat";
  if (target === "chat" && chat && chat.agentId && typeof openChat === "function") {
    openChat(chat.agentId);
    return;
  }
  navigateView(target);
}

function settingsShortcutStart() {
  document.addEventListener("keydown", function (event) {
    if ((event.metaKey || event.ctrlKey) && (event.key === "k" || event.key === "K")) {
      event.preventDefault();
      navigateView("search");
      setTimeout(function () { var input = document.querySelector('[data-global-search="1"]'); if (input) input.focus(); }, 20);
      return;
    }
    if ((event.metaKey || event.ctrlKey) && event.key === ",") {
      event.preventDefault();
      if (next.view === "settings" || next.view === "system") { returnFromSettings(); return; }
      settings.returnView = next.view || "chat";
      openSettingsPane(settings.pane || "");
      return;
    }
    if ((event.metaKey || event.ctrlKey) && (event.key === "f" || event.key === "F") && (next.view === "settings" || next.view === "system")) {
      var filter = document.querySelector('[data-settings-filter="1"]');
      if (filter && filter.offsetWidth) { event.preventDefault(); filter.focus(); filter.select(); }
      return;
    }
    if (event.key === "Escape" && (next.view === "settings" || next.view === "system")) {
      if ($("panel") && !$("panel").hidden) return;
      if ($("member") && !$("member").hidden) return;
      if ($("need-focus") && !$("need-focus").hidden) return;
      if (settings.filter) {
        event.preventDefault();
        settings.filter = "";
        var curFilter = document.querySelector('[data-settings-filter="1"]');
        if (curFilter) curFilter.value = "";
        render();
        return;
      }
      var active = document.activeElement;
      if (active && (active.tagName === "INPUT" || active.tagName === "TEXTAREA" || active.tagName === "SELECT")) return;
      returnFromSettings();
    }
  });
}
`;
