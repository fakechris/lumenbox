/**
 * Grouped two-column Settings workspace (INV-2776): organises settings into four intuitive groups
 * (General, Connectors & Capabilities, Security & Controls, Organisation Governance), unlocks
 * connector/skill/security/topology entries for regular organisation members (driver), and adds
 * Cmd/Ctrl+, to open and Esc to return to the previous conversation.
 */
export const NEXT_SETTINGS_WORKSPACE_CSS = `
.settings-shell { display: grid; grid-template-columns: 236px minmax(0, 1fr); gap: 20px; max-width: 1120px; align-items: start; }
.settings-nav { position: sticky; top: 0; background: var(--surface); border: 1px solid var(--border); border-radius: 14px; padding: 12px 10px; display: flex; flex-direction: column; gap: 10px; }
.settings-group { display: flex; flex-direction: column; gap: 2px; }
.settings-group-title { font-size: 11.5px; font-weight: 600; color: var(--muted); letter-spacing: .04em; padding: 4px 10px 2px; }
.settings-item { display: flex; align-items: center; justify-content: space-between; gap: 8px; width: 100%; text-align: left; padding: 8px 10px; border-radius: 9px; font-size: 13.5px; color: var(--soft); }
.settings-item:hover { background: var(--bg); color: var(--text); }
.settings-item[aria-current="page"] { background: var(--accent-soft); color: var(--accent); font-weight: 600; }
.settings-stage { min-width: 0; display: flex; flex-direction: column; gap: 12px; }
.settings-stage-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; padding-bottom: 10px; border-bottom: 1px solid var(--border); }
.settings-stage-head h2 { margin: 0; font-size: 18px; font-weight: 600; }
.settings-stage-head p { margin: 4px 0 0; color: var(--muted); font-size: 13px; }
.settings-stage .setting { max-width: none; }
@media (max-width: 860px) {
  .settings-shell { grid-template-columns: 1fr; gap: 12px; }
  .settings-nav { position: static; }
}
`;

export const NEXT_SETTINGS_WORKSPACE_JS = `
var SETTINGS_GROUPS = [
  { key: "general", panes: ["mine", "model", "memory", "organisations"] },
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
    if (items.length) groups.push({ key: group.key, panes: items });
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

function renderSkillsPane(view) {
  var admin = canOperateInstallation();
  var box = el("section", "setting");
  box.appendChild(el("h2", "group", t("ui.pane.skills")));
  box.appendChild(el("p", "why", t("ui.pane.skills.about")));
  var agents = typeof next !== "undefined" ? Object.keys(next.agents || {}).map(function (id) { return next.agents[id]; }) : [];
  var line = el("div", "fact");
  line.appendChild(el("span", "", t("ui.next.settings.skillsActiveAgents")));
  line.appendChild(el("span", "why", String(agents.length)));
  box.appendChild(line);
  if (admin && typeof renderOrgSkillsBlock === "function") {
    box.appendChild(el("p", "note", t("ui.next.settings.skillsAdminHint")));
  } else {
    box.appendChild(el("p", "note", t("ui.next.settings.skillsMemberHint")));
  }
  view.appendChild(box);
  if (admin && typeof orgSkillsBlock === "function") {
    var host = el("div");
    orgSkillsBlock(host);
    view.appendChild(host);
  }
}

function renderVaultPane(view) {
  var admin = canOperateInstallation();
  memberCapabilityCard(
    view,
    t("ui.pane.vault"),
    t("ui.pane.vault.about"),
    [
      { label: t("ui.next.settings.vaultScope"), value: t(admin ? "ui.next.settings.vaultScopeAdmin" : "ui.next.settings.vaultScopeMember") },
      { label: t("ui.next.settings.vaultPlaintext"), value: t("ui.next.settings.vaultProtected") },
    ],
    admin ? { label: t("ui.pane.team"), run: function () { openSettingsPane("team"); } } : null
  );
}

function renderTopologyPane(view) {
  var admin = canOperateInstallation();
  var known = typeof boxesKnown === "function" ? boxesKnown() : [];
  var sandboxes = typeof mySandboxes === "function" ? mySandboxes(known) : known;
  var box = el("section", "setting");
  box.appendChild(el("h2", "group", t("ui.pane.topology")));
  box.appendChild(el("p", "why", t(admin ? "ui.next.settings.topologyAdminHint" : "ui.next.settings.topologyMemberHint")));
  if (!sandboxes.length) {
    box.appendChild(el("p", "why", t("ui.next.files.noBoxes")));
  } else {
    sandboxes.forEach(function (item) {
      var line = el("div", "fact");
      var title = typeof sandboxTitle === "function" ? sandboxTitle(item) : (item.name || item.id);
      var count = Object.keys((typeof next !== "undefined" && next.agents) || {}).filter(function (id) { return next.agents[id].boxId === item.id; }).length;
      line.appendChild(el("span", "", title));
      line.appendChild(el("span", "why", t("ui.first.state." + (item.state || "ready")) + " · " + tCount("ui.next.settings.agentCount", count)));
      box.appendChild(line);
    });
  }
  if (admin) {
    var acts = el("div", "acts"), toBoxes = el("button", "act", t("ui.pane.boxes")), toTeam = el("button", "act", t("ui.pane.team"));
    toBoxes.addEventListener("click", function () { openSettingsPane("boxes"); });
    toTeam.addEventListener("click", function () { openSettingsPane("team"); });
    acts.appendChild(toBoxes); acts.appendChild(toTeam);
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
  var known = typeof boxesKnown === "function" ? boxesKnown() : [];
  var sandboxes = typeof mySandboxes === "function" ? mySandboxes(known) : known;
  var rows = sandboxes.map(function (item) {
    return {
      label: typeof sandboxTitle === "function" ? sandboxTitle(item) : (item.name || item.id),
      value: t("ui.first.state." + (item.state || "ready")),
    };
  });
  memberCapabilityCard(
    view,
    t("ui.pane.boxes"),
    t("ui.next.settings.memberBoxesHint"),
    rows.length ? rows : [{ label: t("ui.next.files.box"), value: t("ui.next.files.noBoxes") }],
    { label: t("ui.next.side.boxes2"), run: function () { navigateView("boxes"); } }
  );
}

function renderMemberPermissionsSummary(view) {
  memberCapabilityCard(
    view,
    t("ui.pane.supervision"),
    t("ui.next.settings.memberPermissionsHint"),
    [
      { label: t("ui.next.settings.standingApprovals"), value: t("ui.next.settings.manageInMine") },
    ],
    { label: t("ui.pane.mine"), run: function () { openSettingsPane("mine"); } }
  );
}

function returnFromSettings() {
  var target = settings.returnView && settings.returnView !== "settings" ? settings.returnView : "chat";
  if (target === "chat" && chat && chat.agentId && typeof openChat === "function") {
    openChat(chat.agentId);
    return;
  }
  navigateView(target);
}

function settingsShortcutStart() {
  document.addEventListener("keydown", function (event) {
    if ((event.metaKey || event.ctrlKey) && event.key === ",") {
      if (!canDriveAgents()) return;
      event.preventDefault();
      if (next.view === "settings") { returnFromSettings(); return; }
      settings.returnView = next.view || "chat";
      openSettingsPane(settings.pane || "");
      return;
    }
    if (event.key === "Escape" && next.view === "settings") {
      if ($("panel") && !$("panel").hidden) return;
      if ($("member") && !$("member").hidden) return;
      if ($("need-focus") && !$("need-focus").hidden) return;
      var active = document.activeElement;
      if (active && (active.tagName === "INPUT" || active.tagName === "TEXTAREA" || active.tagName === "SELECT")) return;
      returnFromSettings();
    }
  });
}
`;
