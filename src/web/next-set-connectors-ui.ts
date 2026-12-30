/**
 * "Connect Apps (Apps & MCP)" directory cards + "+ Add custom MCP" dual-mode wizard (INV-2777).
 * Supports Connected / Available / Org tabs, URL & mcpServers JSON modes, pre-save handshake
 * preview with tool-budget pruning, conversational Custom connector cards, and org member policy.
 */
export const NEXT_SET_CONNECTORS_CSS = `
.apps-bar { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-bottom: 12px; }
.apps-bar .tabs { flex: none; }
.apps-search { flex: 1; min-width: 160px; padding: 6px 10px; border-radius: var(--set-radius-control); border: var(--set-border-strong); background: var(--set-surface-inset); font: inherit; font-size: var(--set-fs-body); }
.apps-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(260px, 1fr)); gap: var(--set-card-gap); }
.app-card {
  background: var(--set-surface-card); border: var(--set-border-card); border-radius: var(--set-radius-card);
  box-shadow: var(--set-shadow-card); padding: var(--set-card-pad); display: flex; flex-direction: column; gap: 8px; min-width: 0;
}
.app-card-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 8px; }
.app-card-name { font-weight: 600; font-size: var(--set-fs-card); overflow-wrap: anywhere; }
.app-card-meta { display: flex; flex-wrap: wrap; gap: 6px; font-size: var(--set-fs-label); color: var(--muted); }
.app-card-desc { font-size: var(--set-fs-meta); color: var(--soft); overflow-wrap: anywhere; }
.app-card-acts { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin-top: auto; padding-top: 4px; }
.mcp-wizard {
  border: var(--set-border-strong); border-radius: var(--set-radius-card); padding: var(--set-card-pad-lg);
  background: var(--set-surface-inset); margin-bottom: 14px; display: flex; flex-direction: column; gap: var(--set-card-gap);
}
.mcp-wizard-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.mcp-wizard textarea {
  width: 100%; min-height: 110px; padding: 8px 10px; border-radius: var(--set-radius-control);
  border: var(--set-border-strong); background: var(--set-surface-card); font: 12.5px/1.5 "IBM Plex Mono", ui-monospace, monospace;
}
.mcp-wizard input[type="text"], .mcp-wizard input[type="url"], .mcp-wizard input[type="password"] {
  width: 100%; padding: 7px 10px; border-radius: var(--set-radius-control);
  border: var(--set-border-strong); background: var(--set-surface-card); font: inherit;
}
.mcp-check { display: flex; flex-direction: row !important; align-items: center; gap: 8px; font-size: var(--set-fs-body); color: var(--soft); }
.mcp-check input { width: auto !important; }
.mcp-tools-list { display: grid; grid-template-columns: repeat(auto-fill, minmax(180px, 1fr)); gap: 4px 10px;
  padding: 8px; border-radius: var(--set-radius-control); background: var(--set-surface-card); border: var(--set-border-card); max-height: 180px; overflow: auto; }
`;

export const NEXT_SET_CONNECTORS_JS = `
var appsUi = {
  data: null,
  loading: false,
  error: "",
  tab: "connected",
  query: "",
  wizardOpen: false,
  mode: "url",
  name: "",
  url: "",
  authMode: "none",
  token: "",
  json: "",
  riskAck: false,
  hostStdioAck: false,
  testing: false,
  probe: null,
  selectedTools: null,
};

function loadAppsConnectors() {
  appsUi.error = "";
  readSettingsSnapshot(appsUi, "/api/apps", function (got) {
    appsUi.data = got;
  }, function (error) {
    appsUi.error = error.message;
  });
}

function appsFilterMatch(text) {
  var q = appsUi.query.trim().toLowerCase();
  return !q || String(text || "").toLowerCase().indexOf(q) >= 0;
}

function renderCustomMcpWizard(box, policy) {
  var wiz = el("div", "mcp-wizard"), head = el("div", "mcp-wizard-head");
  head.appendChild(el("b", "", t("ui.next.apps.addCustom")));
  var close = el("button", "act", t("ui.next.act.close"));
  close.addEventListener("click", function () { appsUi.wizardOpen = false; appsUi.installation = false; appsUi.targetBox = ""; invalidateProbe(); render(); });
  head.appendChild(close);
  wiz.appendChild(head);

  var modeTabs = el("div", "tabs");
  ["url", "json"].forEach(function (mode) {
    var btn = el("button", "seg", t("ui.next.apps.mode." + mode));
    btn.dataset.mcpMode = mode;
    btn.setAttribute("aria-pressed", String(appsUi.mode === mode));
    btn.addEventListener("click", function () { appsUi.mode = mode; invalidateProbe(); render(); });
    modeTabs.appendChild(btn);
  });
  wiz.appendChild(modeTabs);
  var boxId = appsUi.targetBox || policy.personalBoxId;
  if (canOperateInstallation() && !(typeof inOrganisationApp === "function" && inOrganisationApp())) {
    var scopeLabel = el("label", "mcp-check"), scope = el("input");
    scope.type = "checkbox"; scope.checked = !!appsUi.installation;
    scope.addEventListener("change", function () { invalidateProbe(); appsUi.installation = scope.checked; render(); });
    scopeLabel.appendChild(scope);
    scopeLabel.appendChild(el("span", "", t("ui.next.apps.installationAccess")));
    wiz.appendChild(scopeLabel);
  }
  function scopeOf(body) {
    if (canOperateInstallation() && !(typeof inOrganisationApp === "function" && inOrganisationApp()) && appsUi.installation) { body.scope = "installation"; return true; }
    if (!boxId) { toast(t("ui.next.apps.needBox")); return false; }
    body.scope = "sandbox"; body.boxId = boxId; return true;
  }

  function invalidateProbe() {
    appsUi.probeId = null; appsUi.probe = null; appsUi.selectedTools = null;
    appsUi.hostStdioAck = false; appsUi.riskAck = false;
    if (hostCb) hostCb.checked = false;
    if (riskCb) riskCb.checked = false;
    if (probeBox) probeBox.remove();
    if (list) list.remove();
  }
  if (appsUi.mode === "url") {
    var nameInput = el("input"); nameInput.type = "text"; nameInput.value = appsUi.name;
    nameInput.placeholder = t("ui.next.apps.namePlaceholder");
    nameInput.addEventListener("input", function () { invalidateProbe(); appsUi.name = nameInput.value; });
    var urlInput = el("input"); urlInput.type = "url"; urlInput.value = appsUi.url;
    urlInput.placeholder = t("ui.next.apps.urlPlaceholder");
    urlInput.addEventListener("input", function () { invalidateProbe(); appsUi.url = urlInput.value; });
    var authSel = el("select");
    ["none", "bearer", "oauth"].forEach(function (authKey) {
      var opt = el("option", "", t("ui.next.apps.auth." + authKey)); opt.value = authKey; opt.selected = appsUi.authMode === authKey; authSel.appendChild(opt);
    });
    authSel.addEventListener("change", function () { invalidateProbe(); appsUi.authMode = authSel.value; render(); });
    wiz.appendChild(labelled(t("ui.next.apps.name"), nameInput));
    wiz.appendChild(labelled(t("ui.next.apps.url"), urlInput));
    wiz.appendChild(labelled(t("ui.next.apps.auth"), authSel));
    if (appsUi.authMode === "bearer") {
      var tokInput = el("input"); tokInput.type = "password"; tokInput.autocomplete = "off"; tokInput.value = appsUi.token;
      tokInput.placeholder = t("ui.next.apps.tokenPlaceholder");
      tokInput.addEventListener("input", function () { invalidateProbe(); appsUi.token = tokInput.value; });
      wiz.appendChild(labelled(t("ui.next.apps.token"), tokInput));
      wiz.appendChild(el("p", "note", t("ui.next.apps.tokenVaultNote")));
    }
  } else {
    var jsonArea = el("textarea"); jsonArea.value = appsUi.json;
    jsonArea.placeholder = t("ui.next.apps.jsonPlaceholder");
    jsonArea.addEventListener("input", function () { invalidateProbe(); appsUi.json = jsonArea.value; });
    wiz.appendChild(labelled(t("ui.next.apps.jsonLabel"), jsonArea));
    wiz.appendChild(el("p", "note", t("ui.next.apps.jsonPersistNote")));
    if (canOperateInstallation()) {
      // A command starts on this computer; the Admin says so in as many words before it is saved (INV-2806).
      var hostLabel = el("label", "mcp-check"), hostCb = el("input");
      hostCb.type = "checkbox"; hostCb.checked = appsUi.hostStdioAck; hostCb.dataset.hostStdioAck = "1";
      hostCb.addEventListener("change", function () { appsUi.hostStdioAck = hostCb.checked; });
      hostLabel.appendChild(hostCb);
      hostLabel.appendChild(el("span", "", t("ui.next.apps.hostStdioConfirm")));
      wiz.appendChild(hostLabel);
    }
  }

  var testBtn = el("button", "act", appsUi.testing ? t("ui.next.apps.testing") : t("ui.next.apps.test"));
  testBtn.disabled = appsUi.testing;
  testBtn.addEventListener("click", function () {
    if (!canOperateInstallation() && !appsUi.riskAck) { toast(t("ui.next.apps.riskRequired")); return; }
    var probeId = {}; appsUi.probeId = probeId;
    appsUi.testing = true; appsUi.probe = null; appsUi.selectedTools = null; render();
    var payload = appsUi.mode === "url"
      ? { mode: "url", name: appsUi.name, url: appsUi.url, authMode: appsUi.authMode, token: appsUi.token }
      : { mode: "json", json: appsUi.json };
    payload.riskAcknowledged = appsUi.riskAck;
    if (!scopeOf(payload)) { appsUi.testing = false; render(); return; }
    postJson("/api/apps/mcp/test", payload, undefined, { keepEdits: true }).then(function (got) {
      appsUi.testing = false;
      if (appsUi.probeId !== probeId) { render(); return; }
      appsUi.probe = got;
      appsUi.selectedTools = [];
      render();
    }, function (error) {
      appsUi.testing = false;
      if (appsUi.probeId !== probeId) { render(); return; }
      appsUi.probe = { ok: false, error: error.message, tools: [] };
      render();
    });
  });

  if (appsUi.probe) {
    var probeBox = el("div", appsUi.probe.ok ? "note" : "note bad");
    if (!appsUi.probe.ok) {
      probeBox.textContent = t("ui.next.apps.testFailed", { error: appsUi.probe.error || "" });
    } else {
      var tools = appsUi.probe.tools || [];
      probeBox.textContent = tCount("ui.next.apps.toolsFound", tools.length)
        + (appsUi.probe.persistentPath ? " · " + appsUi.probe.persistentPath : "")
        + (appsUi.probe.overBudget ? " · " + t("ui.next.apps.overBudget", { n: appsUi.probe.budget || 30 }) : "");
    }
    wiz.appendChild(probeBox);
    if (appsUi.probe.ok && (appsUi.probe.tools || []).length > 0) {
      var list = el("div", "mcp-tools-list");
      appsUi.probe.tools.forEach(function (tool) {
        var row = el("label", "mcp-check"), cb = el("input");
        cb.type = "checkbox";
        cb.checked = (appsUi.selectedTools || []).indexOf(tool.name) >= 0;
        cb.addEventListener("change", function () {
          var current = (appsUi.selectedTools || []).slice();
          var idx = current.indexOf(tool.name);
          if (cb.checked && idx < 0) current.push(tool.name);
          if (!cb.checked && idx >= 0) current.splice(idx, 1);
          appsUi.selectedTools = current;
        });
        row.appendChild(cb);
        row.appendChild(el("span", "", tool.name));
        list.appendChild(row);
      });
      wiz.appendChild(list);
    }
  }

  var riskLabel = el("label", "mcp-check"), riskCb = el("input");
  riskCb.type = "checkbox"; riskCb.checked = appsUi.riskAck;
  riskCb.addEventListener("change", function () { appsUi.riskAck = riskCb.checked; });
  riskLabel.appendChild(riskCb);
  riskLabel.appendChild(el("span", "", t("ui.next.apps.riskConfirm")));
  wiz.appendChild(riskLabel);

  var acts = el("div", "acts");
  var saveBtn = el("button", "act-primary", t("ui.next.apps.save"));
  saveBtn.addEventListener("click", function () {
    if (!canOperateInstallation() && !appsUi.riskAck) { toast(t("ui.next.apps.riskRequired")); return; }
    var body = appsUi.mode === "url"
      ? { mode: "url", name: appsUi.name, url: appsUi.url, authMode: appsUi.authMode, token: appsUi.token }
      : { mode: "json", json: appsUi.json };
    body.riskAcknowledged = appsUi.riskAck;
    if (appsUi.mode === "json" && canOperateInstallation()) body.hostStdioConfirmed = appsUi.hostStdioAck;
    if (!scopeOf(body)) return;
    if (!appsUi.probe || !appsUi.probe.ok || appsUi.probe.entryCount > 1) { toast(t("ui.next.apps.reviewOne")); return; }
    if (appsUi.probe.transport !== "stdio" && !(appsUi.selectedTools || []).length) { toast(t("ui.next.apps.chooseTools")); return; }
    if (appsUi.probe && appsUi.probe.ok && appsUi.probe.tools) body.discoveredTools = appsUi.probe.tools;
    if (appsUi.probe && appsUi.probe.transport !== "stdio" && appsUi.selectedTools) body.allowedTools = appsUi.selectedTools;
    postJson("/api/apps/mcp/save", body).then(function (result) {
      appsUi.wizardOpen = false; appsUi.installation = false; appsUi.targetBox = "";
      appsUi.name = ""; appsUi.url = ""; appsUi.token = ""; appsUi.json = ""; appsUi.probe = null; appsUi.selectedTools = null; appsUi.riskAck = false; appsUi.hostStdioAck = false;
      var connected = (result.items || []).every(function (item) { return item.enabled; });
      toast(t(connected ? "ui.next.apps.saved" : "ui.next.apps.savedOff"));
      appsUi.data = null;
      loadAppsConnectors();
      render();
    }, failed);
  });
  acts.appendChild(testBtn);
  acts.appendChild(saveBtn);
  wiz.appendChild(acts);
  box.appendChild(wiz);
}

function renderConnectedCard(item) {
  var card = el("div", "app-card"), head = el("div", "app-card-head");
  card.dataset.connectorId = item.id;
  head.appendChild(el("div", "app-card-name", item.name));
  var statusTone = item.status === "error" ? "stuck" : item.enabled ? "done" : "idle";
  head.appendChild(el("span", "chip " + statusTone, t("ui.next.apps.status." + (item.status === "error" ? "error" : item.enabled ? "connected" : "paused"))));
  card.appendChild(head);

  var meta = el("div", "app-card-meta");
  meta.appendChild(el("span", "chip", t(item.kind === "custom" ? "ui.next.apps.kind.custom" : "ui.next.apps.kind.mcp")));
  meta.appendChild(el("span", "chip", t(item.scope === "sandbox" ? "ui.next.apps.scope.sandbox" : "ui.next.apps.scope.installation")));
  var toolTotal = item.allowedTools ? item.allowedTools.length : (item.discoveredTools || []).length;
  if (toolTotal > 0) meta.appendChild(el("span", "", tCount("ui.next.apps.toolsFound", toolTotal)));
  card.appendChild(meta);

  if (item.description || item.url || item.persistentPath) {
    var safeUrl = item.url || "";
    if (safeUrl) {
      try { var parsedU = new URL(safeUrl); safeUrl = parsedU.origin + parsedU.pathname; } catch (_) {}
    }
    card.appendChild(el("div", "app-card-desc", item.description || safeUrl || item.persistentPath));
  }

  var acts = el("div", "app-card-acts");
  if (item.kind === "mcp" && item.transport === "url" && (item.discoveredTools || []).length) {
    var tools = el("details", "fold"), picks = [];
    tools.appendChild(el("summary", "", t("ui.next.apps.manageTools")));
    tools.appendChild(el("p", "why", t("ui.next.apps.clearTools")));
    item.discoveredTools.forEach(function (tool) {
      var row = el("label", "mcp-check"), cb = el("input");
      cb.type = "checkbox"; cb.value = tool.name;
      cb.checked = item.allowedTools == null || item.allowedTools.indexOf(tool.name) >= 0;
      picks.push(cb); row.appendChild(cb); row.appendChild(el("span", "", tool.name)); tools.appendChild(row);
    });
    var apply = el("button", "act", t("ui.next.apps.applyTools"));
    apply.addEventListener("click", function () {
      var names = picks.filter(function (cb) { return cb.checked; }).map(function (cb) { return cb.value; });
      apply.disabled = true;
      postJson("/api/apps/toggle", { id: item.id, allowedTools: names }).then(function () {
        appsUi.data = null; loadAppsConnectors();
      }, function (error) { apply.disabled = false; failed(error); });
    });
    tools.appendChild(apply); card.appendChild(tools);
  }
  var bgBtn = el("button", "act", t(item.backgroundSync ? "ui.next.apps.bgOn" : "ui.next.apps.bgOff"));
  bgBtn.addEventListener("click", function () {
    postJson("/api/apps/toggle", { id: item.id, backgroundSync: !item.backgroundSync }).then(function () { appsUi.data = null; loadAppsConnectors(); }, failed);
  });
  var toggleBtn = el("button", "act", t(item.enabled ? "ui.next.apps.pause" : "ui.next.apps.enable"));
  toggleBtn.addEventListener("click", function () {
    if (!item.enabled && item.allowedTools && !item.allowedTools.length && (item.discoveredTools || []).length) {
      toast(t("ui.next.apps.chooseTools")); return;
    }
    postJson("/api/apps/toggle", { id: item.id, enabled: !item.enabled }).then(function () { appsUi.data = null; loadAppsConnectors(); }, failed);
  });
  var delBtn = el("button", "act-danger", t("ui.next.doors.disconnect"));
  delBtn.addEventListener("click", function () {
    postJson("/api/apps/remove", { id: item.id }).then(function () { toast(t("ui.next.apps.removed")); appsUi.data = null; loadAppsConnectors(); }, failed);
  });
  acts.appendChild(bgBtn); acts.appendChild(toggleBtn); acts.appendChild(delBtn);
  card.appendChild(acts);
  return card;
}

function renderAppsConnectorsBlock(view) {
  var box = el("section", "setting");
  box.dataset.appsWorkspace = "1";
  box.appendChild(el("h2", "group", t("ui.next.apps.title")));
  box.appendChild(el("p", "why", t("ui.next.apps.about")));
  if (appsUi.data === null && !appsUi.loading && !appsUi.error) { loadAppsConnectors(); }
  if (appsUi.loading && !appsUi.data) { box.appendChild(el("p", "why", t("ui.next.auto.reading"))); view.appendChild(box); return; }
  if (appsUi.error && !appsUi.data) { box.appendChild(el("p", "why", appsUi.error)); view.appendChild(box); return; }

  var data = appsUi.data || { connected: [], catalog: [], orgProvided: [], runtimeMcp: [], policy: {} };
  var policy = data.policy || {};

  var bar = el("div", "apps-bar"), tabs = el("div", "tabs");
  var tabKeys = ["connected", "available"].concat(policy.isOrganisation ? ["org"] : []);
  tabKeys.forEach(function (tabKey) {
    var btn = el("button", "seg", t("ui.next.apps.tab." + tabKey));
    btn.dataset.appsTab = tabKey;
    btn.setAttribute("aria-pressed", String(appsUi.tab === tabKey));
    btn.addEventListener("click", function () { appsUi.tab = tabKey; render(); });
    tabs.appendChild(btn);
  });
  bar.appendChild(tabs);

  var search = el("input", "apps-search");
  search.type = "search"; search.value = appsUi.query;
  search.placeholder = t("ui.next.apps.search");
  search.addEventListener("input", function () { appsUi.query = search.value; render(); });
  bar.appendChild(search);

  var addBtn = el("button", "act-primary", t("ui.next.apps.addCustom"));
  addBtn.dataset.addCustomMcp = "1";
  addBtn.disabled = policy.canAddCustomMcp === false;
  addBtn.addEventListener("click", function () {
    appsUi.wizardOpen = !appsUi.wizardOpen; appsUi.installation = false; appsUi.targetBox = "";
    appsUi.probeId = null; appsUi.probe = null; appsUi.selectedTools = null; appsUi.hostStdioAck = false; appsUi.riskAck = false; render();
  });
  bar.appendChild(addBtn);
  box.appendChild(bar);

  if (policy.canAddCustomMcp === false && !canOperateInstallation()) {
    box.appendChild(el("p", "note", t("ui.next.apps.policyDisabledNote")));
  }
  if (canOperateInstallation() && policy.isOrganisation && !(typeof inOrganisationApp === "function" && inOrganisationApp())) {
    var polLabel = el("label", "mcp-check"), polCb = el("input");
    polCb.type = "checkbox"; polCb.checked = policy.allowMemberCustomMcp !== false;
    polCb.addEventListener("change", function () {
      postJson("/api/apps/policy", { allowMemberCustomMcp: polCb.checked }).then(function () {
        toast(t("ui.next.settings.saved")); appsUi.data = null; loadAppsConnectors();
      }, failed);
    });
    polLabel.appendChild(polCb);
    polLabel.appendChild(el("span", "", t("ui.next.apps.policyAllowMembers")));
    box.appendChild(polLabel);
  }

  if (appsUi.wizardOpen && policy.canAddCustomMcp !== false) {
    renderCustomMcpWizard(box, policy);
  }

  var grid = el("div", "apps-grid");
  if (appsUi.tab === "connected") {
    var items = (data.connected || []).filter(function (item) {
      if (typeof inOrganisationApp === "function" && inOrganisationApp() && item.scope === "installation") return false;
      return appsFilterMatch(item.name + " " + (item.description || "")); });
    items.forEach(function (item) { grid.appendChild(renderConnectedCard(item)); });
    (data.runtimeMcp || []).filter(function (srv) { return appsFilterMatch(srv.name + " " + (srv.detail || "")); }).forEach(function (srv) {
      var card = el("div", "app-card"), head = el("div", "app-card-head");
      head.appendChild(el("div", "app-card-name", srv.name));
      head.appendChild(el("span", "chip " + (srv.running ? "done" : "stuck"), t(srv.running ? "ui.next.apps.status.connected" : "ui.next.apps.status.error")));
      card.appendChild(head);
      card.appendChild(el("div", "app-card-desc", tCount("ui.next.apps.toolsFound", srv.toolCount || 0) + (srv.detail ? " · " + srv.detail : "")));
      grid.appendChild(card);
    });
    if (!grid.childNodes.length) box.appendChild(el("p", "why", t("ui.next.apps.emptyConnected")));
    else box.appendChild(grid);
  } else if (appsUi.tab === "available") {
    var catalog = (data.catalog || []).filter(function (item) { return appsFilterMatch(item.title + " " + item.summary); });
    catalog.forEach(function (item) {
      var card = el("div", "app-card"), head = el("div", "app-card-head");
      head.appendChild(el("div", "app-card-name", item.title));
      head.appendChild(el("span", "chip", t("ui.next.apps.kind.official")));
      card.appendChild(head);
      card.appendChild(el("div", "app-card-desc", item.summary));
      if (item.setup) {
        var fold = el("details", "fold");
        fold.appendChild(el("summary", "", t("ui.next.apps.setupGuide")));
        fold.appendChild(el("p", "note", item.setup));
        card.appendChild(fold);
      }
      grid.appendChild(card);
    });
    if (!grid.childNodes.length) box.appendChild(el("p", "why", t("ui.next.apps.emptyCatalog")));
    else box.appendChild(grid);
  } else {
    var orgItems = (data.orgProvided || []).filter(function (item) { return appsFilterMatch(item.name + " " + (item.description || "")); });
    orgItems.forEach(function (item) { grid.appendChild(renderConnectedCard(item)); });
    if (!grid.childNodes.length) box.appendChild(el("p", "why", t("ui.next.apps.emptyOrg")));
    else box.appendChild(grid);
    if (typeof renderOrgConnectorsMemberBlock === "function") renderOrgConnectorsMemberBlock(box);
    if (typeof renderSharedCatalogBlock === "function") renderSharedCatalogBlock(box, "mcp");
  }
  view.appendChild(box);
}
`;
