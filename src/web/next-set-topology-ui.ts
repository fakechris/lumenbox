/**
 * Organisation 3-Pivot Topology Console UI (INV-2782):
 *   - Top summary bar (Members, Sandboxes, Team Sandboxes, Compute Machines)
 *   - Pivot 1: By Member (Member -> Personal & Team Sandboxes -> Hosting Machine + handover action)
 *   - Pivot 2: By Sandbox (Filter: All / Personal / Team Shared Sandbox)
 *   - Pivot 3: By Compute Machine (Machine health, hosted sandboxes, Admin blast-radius preview)
 * Regular members (`driver`) see a privacy-redacted Organisation Collaboration Map.
 */

export const NEXT_SET_TOPOLOGY_CSS = `
.topo-stats { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: var(--set-card-gap); margin-bottom: 12px; }
.topo-stat {
  padding: var(--set-card-pad); border-radius: var(--set-radius-card); border: var(--set-border-card);
  background: var(--set-surface-card); box-shadow: var(--set-shadow-card); display: flex; flex-direction: column; gap: 2px; font-variant-numeric: tabular-nums;
}
.topo-stat-val { font-size: var(--set-fs-kpi); font-weight: 700; }
.topo-stat-lbl { font-size: var(--set-fs-meta); color: var(--muted); }
.topo-tabs { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; margin-bottom: 10px; }
.topo-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 290px), 1fr)); gap: var(--set-card-gap); }
.topo-card, .topo-stat { min-width: 0; overflow-wrap: anywhere; }
.topo-card .why { white-space: normal; }
.topo-card .acts { flex-wrap: wrap; }
.topo-chips .chip { max-width: 100%; white-space: normal; border-radius: 12px; }
.topo-card { display: flex; flex-direction: column; gap: 8px; padding: var(--set-card-pad); border-radius: var(--set-radius-card); border: var(--set-border-card); background: var(--set-surface-card); box-shadow: var(--set-shadow-card); }
.topo-card-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.topo-card-title { font-weight: 600; font-size: var(--set-fs-card); display: flex; align-items: center; gap: 8px; }
.topo-chips { display: flex; flex-wrap: wrap; gap: 6px; }
.topo-impact { padding: var(--set-inset-pad); border-radius: var(--set-radius-inset); background: var(--warn-soft); font-size: var(--set-fs-meta); display: flex; flex-direction: column; gap: 4px; }
@media (max-width: 720px) { .topo-stats { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
`;

export const NEXT_SET_TOPOLOGY_JS = `
var topoUi = { data: null, loading: false, error: "", pivot: "members", sandboxFilter: "all", impactMachine: "" };

function loadTopoUi() {
  if (topoUi.loading) return;
  topoUi.loading = true;
  getJson("/api/org-topology").then(function (got) {
    topoUi.data = got;
    topoUi.error = "";
  }, function (error) {
    topoUi.error = error.message || "";
    topoUi.data = null;
  }).then(function () {
    topoUi.loading = false;
    if (next.view === "settings" && settings.pane === "topology") render();
  });
}

function topoStatCard(label, value) {
  var card = el("div", "topo-stat");
  card.appendChild(el("span", "topo-stat-val", String(value)));
  card.appendChild(el("span", "topo-stat-lbl", label));
  return card;
}

function renderTopoMembers(data, admin) {
  var grid = el("div", "topo-grid");
  (data.members || []).forEach(function (m) {
    var card = el("div", "topo-card");
    card.dataset.topoMember = m.id;
    var head = el("div", "topo-card-head");
    var title = el("div", "topo-card-title");
    title.appendChild(el("span", "who", String(m.name || m.id).slice(0, 1).toUpperCase()));
    title.appendChild(el("span", "", m.name || m.id));
    head.appendChild(title);
    head.appendChild(el("span", "chip", m.active ? t("ui.next.topo.active") : t("ui.next.topo.inactive")));
    card.appendChild(head);

    if (m.teams && m.teams.length) {
      var tChips = el("div", "topo-chips");
      m.teams.forEach(function (team) { tChips.appendChild(el("span", "chip", team)); });
      card.appendChild(tChips);
    }
    var pCount = (m.personalSandboxes || []).length, teamCount = (m.teamSandboxes || []).length;
    card.appendChild(el("p", "why", t("ui.next.topo.memberSummary", { personal: pCount, team: teamCount })));

    var list = (m.personalSandboxes || []).concat(m.teamSandboxes || []);
    if (list.length) {
      var sChips = el("div", "topo-chips");
      list.forEach(function (sb) {
        var name = sb.name || sb.id;
        sChips.appendChild(el("span", "chip", [name, topoMachineLabel(sb, name)].filter(Boolean).join(" · ")));
      });
      card.appendChild(sChips);
    }
    if (admin && !m.active && pCount > 0) {
      var acts = el("div", "acts");
      var ho = el("button", "act-primary", t("ui.next.topo.handoverBtn"));
      ho.addEventListener("click", function () { openSettingsPane("boxes"); });
      acts.appendChild(ho);
      card.appendChild(acts);
    }
    grid.appendChild(card);
  });
  return grid;
}

function topoMachineLabel(sb, name) {
  return sb.machineLabel && sb.machineLabel !== name ? sb.machineLabel : "";
}

function renderTopoSandboxes(data, admin) {
  var wrap = el("div");
  wrap.id = "org-access"; wrap.setAttribute("tabindex", "-1");
  var filters = el("div", "topo-tabs");
  ["all", "personal", "team"].forEach(function (f) {
    var btn = el("button", "seg", t("ui.next.topo.filter." + f));
    btn.setAttribute("aria-pressed", String(topoUi.sandboxFilter === f));
    btn.addEventListener("click", function () { topoUi.sandboxFilter = f; render(); });
    filters.appendChild(btn);
  });
  wrap.appendChild(filters);

  var grid = el("div", "topo-grid");
  var list = (data.sandboxes || []).filter(function (sb) {
    return topoUi.sandboxFilter === "all" || sb.kind === topoUi.sandboxFilter;
  });
  list.forEach(function (sb) {
    var card = el("div", "topo-card");
    card.dataset.topoSandbox = sb.id;
    var head = el("div", "topo-card-head");
    var name = sb.name || sb.id;
    head.appendChild(el("span", "topo-card-title", name));
    head.appendChild(el("span", "chip", t(sb.kind === "team" ? "ui.next.devices.sandboxTeam" : "ui.next.devices.sandboxPersonal")));
    card.appendChild(head);
    var state = sb.state === "starting" ? t("ui.next.box.starting")
      : sb.state === "handing_over" ? t("ui.next.topo.handingOver")
      : t("ui.first.state." + (sb.state || "ready"));
    card.appendChild(el("p", "why", [topoMachineLabel(sb, name), state].filter(Boolean).join(" · ")));
    if (admin) {
      var access = sb.everyone ? t("ui.access.sharedMembership") : (sb.memberNames || []).join(", ") || t("ui.access.noMembers");
      card.appendChild(el("p", "why", t("ui.next.topo.access", { names: access })));
    }
    if (sb.agentNames && sb.agentNames.length) {
      var chips = el("div", "topo-chips");
      sb.agentNames.forEach(function (a) { chips.appendChild(el("span", "chip", a)); });
      card.appendChild(chips);
    }
    var acts = el("div", "acts");
    if (sb.isMine) {
      var filesBtn = el("button", "act", t("ui.next.devices.browseFiles"));
      filesBtn.addEventListener("click", function () {
        if (typeof orgEditor !== "undefined" && orgEditor) {
          window.parent.location.assign("/?view=files&fileBox="+encodeURIComponent(sb.id));
          return;
        }
        if (typeof workFiles !== "undefined") { workFiles.box=sb.id; workFiles.dir=""; }
        navigateView("files");
      });
      acts.appendChild(filesBtn);
    }
    if (admin) {
      var manageBtn = el("button", "act", t("ui.next.topo.manageBoxes"));
      manageBtn.addEventListener("click", function () { openSettingsPane("boxes"); });
      acts.appendChild(manageBtn);
    }
    if (acts.childNodes.length) card.appendChild(acts);
    grid.appendChild(card);
  });
  wrap.appendChild(grid);
  return wrap;
}

function topoImpactList(names) {
  if (!Array.isArray(names)) return t("ui.next.topo.unknown");
  return names.length ? names.join(", ") : t("ui.next.topo.none");
}

function renderTopoMachines(data, admin) {
  var grid = el("div", "topo-grid");
  (data.machines || []).forEach(function (m) {
    var card = el("div", "topo-card");
    card.dataset.topoMachine = m.id;
    var head = el("div", "topo-card-head");
    head.appendChild(el("span", "topo-card-title", m.label || m.id));
    var st = el("span", "chip");
    if (m.status === "online") st.classList.add("done");
    else st.classList.add("need");
    st.textContent = t("ui.next.topo.machineStatus." + (m.status || "online"));
    head.appendChild(st);
    card.appendChild(head);
    var backend = m.backend === "attached" ? t("ui.next.topo.attached")
      : m.backend === "docker" ? "Docker" : m.backend === "kubernetes" ? "Kubernetes" : "";
    var count = tCount("ui.next.topo.hostedCount", m.sandboxCount || 0);
    card.appendChild(el("p", "why", backend && backend.toLowerCase() !== (m.label || m.id) ? backend + " · " + count : count));

    if (admin) {
      var acts = el("div", "acts");
      var preview = el("button", "act", t("ui.next.topo.previewImpact"));
      preview.addEventListener("click", function () {
        topoUi.impactMachine = topoUi.impactMachine === m.id ? "" : m.id;
        render();
      });
      acts.appendChild(preview);
      card.appendChild(acts);
      if (topoUi.impactMachine === m.id) {
        var box = el("div", "topo-impact");
        box.appendChild(el("b", "", t("ui.next.topo.impactTitle")));
        var sbNames = topoImpactList(m.affectedSandboxes?.map(function (s) { return s.name || s.id; }));
        var memNames = topoImpactList(m.affectedMembers);
        box.appendChild(el("span", "", t("ui.next.topo.impactSandboxes", { list: sbNames })));
        box.appendChild(el("span", "", t("ui.next.topo.impactMembers", { list: memNames })));
        card.appendChild(box);
      }
    }
    grid.appendChild(card);
  });
  return grid;
}

function renderTopologyPane(view) {
  if (!topoUi.error && topoUi.data === null && !topoUi.loading) {
    view.appendChild(el("p", "empty", t("ui.next.auto.reading")));
    loadTopoUi();
    return;
  }
  var admin = canOperateInstallation() && topoUi.data?.viewMode === "admin";
  if (topoUi.error) {
    view.appendChild(el("p", "setting-error", t("ui.next.topo.readFailed", { error: topoUi.error })));
    return;
  }
  var data = topoUi.data || { summary: {}, members: [], sandboxes: [], machines: [] };
  var sum = data.summary || {};

  var tabs = el("div", "settings-subtabs");
  ["members", "sandboxes", "machines"].forEach(function (pivot) {
    var btn = el("button", "seg", t("ui.next.topo.pivot." + pivot));
    btn.dataset.topoPivot = pivot;
    btn.setAttribute("aria-pressed", String(topoUi.pivot === pivot));
    btn.addEventListener("click", function () { topoUi.pivot = pivot; render(); });
    tabs.appendChild(btn);
  });
  view.appendChild(tabs);

  var sec = el("section", "setting");
  sec.dataset.topologyWorkspace = "1";
  if (!admin) {
    sec.appendChild(el("p", "why", t("ui.next.topo.privacyNote")));
  }

  var stats = el("div", "topo-stats");
  stats.appendChild(topoStatCard(t("ui.next.topo.statMembers"), sum.memberCount || 0));
  stats.appendChild(topoStatCard(t("ui.next.topo.statSandboxes"), sum.sandboxCount || 0));
  stats.appendChild(topoStatCard(t("ui.next.topo.statTeamSandboxes"), sum.teamSandboxes || 0));
  stats.appendChild(topoStatCard(t("ui.next.topo.statMachines"), sum.machineCount || 0));
  sec.appendChild(stats);

  if (topoUi.pivot === "members") sec.appendChild(renderTopoMembers(data, admin));
  else if (topoUi.pivot === "sandboxes") sec.appendChild(renderTopoSandboxes(data, admin));
  else sec.appendChild(renderTopoMachines(data, admin));

  view.appendChild(sec);
}
`;
