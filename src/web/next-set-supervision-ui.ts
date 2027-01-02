/**
 * Supervision on the rebuilt page (INV-1825): the watchdog that notices an agent that has stalled,
 * the model that supervises a long objective, and its runs — started here, watched here, stopped
 * here. Reading is a driver's; changing the settings is an admin's. A key is saved and never shown.
 */
import { PANE_POLL_JS } from "./pane-poll-ui.ts";

export const NEXT_SET_SUPERVISION_JS = `
var supervision = { data: null, error: "", runs: null, runsError: "", runsLimit: 20, open: "", detail: null, test: "", poll: ${PANE_POLL_JS}, tab: "permissions" };

function loadSupervision() {
  var request = supervision.request = {};
  getJson("/api/supervision").then(function (got) {
    if (supervision.request !== request) return;
    supervision.data = got; supervision.error = "";
  }, function (error) {
    if (supervision.request !== request) return;
    supervision.data = {}; supervision.error = (error && error.message) || String(error);
  }).then(function () {
    if (supervision.request !== request) return;
    supervision.loading = false;
    if (next.view === "settings") render();
  });
  supervision.loading = true;
  loadSupervisionRuns();
}
function closeSupervisionRuns() {
  supervision.poll.close();
  supervision.request = null; supervision.loading = false;
  supervision.data = null; supervision.error = "";
  supervision.open = ""; supervision.detail = null; supervision.detailRead = null;
}
function readSupervisionDetail(id) {
  var request = supervision.detailRead = {};
  supervision.detail = null;
  if (!id) return;
  getJson("/api/supervision/runs/" + encodeURIComponent(id)).then(function (got) {
    if (request === supervision.detailRead) { supervision.detail = got; render(); }
  }, function (error) { if (request === supervision.detailRead) failed(error); });
}
function loadSupervisionRuns() {
  if (next.view !== "settings" || settings.pane !== "supervision" || supervision.tab !== "watchdog" || !canOperateInstallation()) return;
  supervision.poll.read("/api/supervision/runs", function (got) {
    var previous = (supervision.runs || []).find(function (run) { return run.id === supervision.open; });
    supervision.runs = got.runs || []; supervision.runsError = "";
    if (supervision.open) {
      var selected = supervision.runs.find(function (run) { return run.id === supervision.open; });
      if (!selected) supervision.open = "";
      if (!selected || !previous || previous.state !== selected.state) readSupervisionDetail(supervision.open);
    }
    if (next.view === "settings" && settings.pane === "supervision") {
      render();
      // A run in flight is watched; nothing is polled once they have all ended or the pane is left.
      return supervision.runs.some(function (run) { return run.state === "queued" || run.state === "running"; });
    }
  }, function (error) {
    supervision.runsError = (error && error.message) || String(error);
    if (next.view === "settings" && settings.pane === "supervision") render();
  }, loadSupervisionRuns, 5000);
}

/** The numbers a supervision form holds, read strictly: minutes 1–1440, calls a whole number 1–500, a budget above zero or nothing. */
function supervisionNumbers(form) {
  var minutes = Number(form.maxMinutes), calls = Number(form.maxModelCalls), budget = String(form.budget || "").trim();
  if (!(minutes >= 1 && minutes <= 1440)) return { bad: "maxMinutes" };
  if (!(Number.isInteger(calls) && calls >= 1 && calls <= 500)) return { bad: "maxModelCalls" };
  if (budget !== "" && !(Number(budget) > 0)) return { bad: "budget" };
  return { maxMinutes: minutes, maxModelCalls: calls, budget: budget };
}

function supervisionFormCards() {
  var data = supervision.data, saved = data.settings || {}, dog = saved.watchdog || {}, sup = saved.supervisor || {}, admin = settings.me && settings.me.role === "admin";
  var dogBox = el("section", "setting"), dogHead = el("div", "setting-head"), dogLeft = el("div", "setting-head-left");
  var on = el("input"), onLabel = el("label", "tool"), stall = el("input"), paused = el("input"), dogFields = el("div", "fields");
  dogLeft.appendChild(el("h2", "group", t("ui.next.sup.watchdog")));
  var dogChip = el("span", "chip", t(dog.enabled ? "ui.next.sup.watchdogOnChip" : "ui.next.sup.watchdogOffChip"));
  if (dog.enabled) dogChip.classList.add("done");
  dogLeft.appendChild(dogChip); dogHead.appendChild(dogLeft); dogBox.appendChild(dogHead);
  on.type = "checkbox"; on.checked = !!dog.enabled; onLabel.appendChild(on); onLabel.appendChild(document.createTextNode(" " + t("ui.next.sup.watchdogOn")));
  stall.value = String(dog.stallMinutes === undefined ? "" : dog.stallMinutes); paused.value = String(dog.pausedMinutes === undefined ? "" : dog.pausedMinutes);
  dogBox.appendChild(onLabel);
  dogFields.appendChild(labelled(t("ui.next.sup.stall"), stall)); dogFields.appendChild(labelled(t("ui.next.sup.paused"), paused));
  dogBox.appendChild(dogFields);
  if (data.lastFlag) dogBox.appendChild(el("p", "why", t("ui.next.sup.lastFlag", { what: data.lastFlag })));

  var supBox = el("section", "setting"), supHead = el("div", "setting-head");
  supHead.appendChild(el("h2", "group", t("ui.next.sup.model"))); supBox.appendChild(supHead);
  var providers = data.providers || [], provider = selectOf(providers.map(function (row) { return [row.name, row.label + (row.hasKey ? "" : " · " + t("ui.next.config.noKey"))]; }), sup.provider || "");
  var name = el("input"), who = selectOf([["", t("ui.next.sup.coordinator")]].concat((data.agents || []).map(function (agent) { return [agent, agent]; })), sup.agent || "");
  var minutes = el("input"), calls = el("input"), budget = el("input"), key = el("input"), note = el("p", "why", supervision.test);
  var supFields = el("div", "fields");
  name.value = sup.model || ""; minutes.value = String(sup.maxMinutes || ""); calls.value = String(sup.maxModelCalls || ""); budget.value = sup.budget === undefined || sup.budget === null ? "" : String(sup.budget);
  key.type = "password"; key.autocomplete = "off"; key.placeholder = t("ui.next.model.key");
  var follow = function () { var chosen = providers.filter(function (row) { return row.name === provider.value; })[0] || {}; name.placeholder = chosen.defaultModel || ""; };
  provider.addEventListener("change", follow); follow();
  [labelled(t("ui.next.config.provider"), provider), labelled(t("ui.next.model.name"), name), labelled(t("ui.next.sup.agent"), who), labelled(t("ui.next.sup.maxMinutes"), minutes),
    labelled(t("ui.next.sup.maxCalls"), calls), labelled(t("ui.next.sup.budget"), budget)].forEach(function (node) { supFields.appendChild(node); });
  supBox.appendChild(supFields);
  if (!admin) { supBox.appendChild(el("p", "why", t("ui.next.set.adminOnly"))); return [dogBox, supBox]; }
  var acts = el("div", "acts"), save = el("button", "act-primary", t("ui.next.settings.save")), test = el("button", "act", t("ui.next.model.test")), keep = el("button", "act", t("ui.next.sup.saveKey")), keyRow = el("div", "acts");
  save.addEventListener("click", function () {
    var numbers = supervisionNumbers({ maxMinutes: minutes.value, maxModelCalls: calls.value, budget: budget.value });
    if (numbers.bad) { ({ maxMinutes: minutes, maxModelCalls: calls, budget: budget })[numbers.bad].focus(); toast(t("ui.next.sup.range")); return; }
    var body = { watchdog: Object.assign({}, dog, { enabled: on.checked, stallMinutes: Number(stall.value) || dog.stallMinutes, pausedMinutes: Number(paused.value) || dog.pausedMinutes }) };
    body.supervisor = { provider: provider.value, model: name.value.trim(), agent: who.value, budget: numbers.budget, maxMinutes: numbers.maxMinutes, maxModelCalls: numbers.maxModelCalls };
    postJson("/api/supervision/settings", body).then(function (got) { toast(got.note || t("ui.next.settings.saved2")); loadSupervision(); }, failed);
  });
  test.addEventListener("click", function () {
    var asked = name.value.trim() || name.placeholder; // what is tested, not what is typed by the time it answers (INV-3895)
    test.disabled = true; note.textContent = t("ui.next.model.testing");
    postJson("/api/supervision/test", { provider: provider.value, model: asked }, undefined, { keepEdits: true }).then(function (got) {
      supervision.test = got.ok ? t("ui.next.model.testOk", { model: asked, ms: got.ms || 0 }) : t("ui.next.model.testBad", { error: got.error || "" });
    }, function (error) { supervision.test = t("ui.next.model.testBad", { error: error.message }); }).then(function () { test.disabled = false; note.textContent = supervision.test; });
  });
  keep.addEventListener("click", function () {
    if (!key.value.trim()) { key.focus(); return; }
    postJson("/api/supervision/key", { provider: provider.value, key: key.value.trim() }).then(function () { key.value = ""; toast(t("ui.next.settings.saved2")); loadSupervision(); }, failed);
  });
  acts.appendChild(save); acts.appendChild(test); supBox.appendChild(acts); supBox.appendChild(note);
  var keyPanel = el("div", "invite-panel");
  keyRow.appendChild(key); keyRow.appendChild(keep); keyPanel.appendChild(keyRow); supBox.appendChild(keyPanel);
  return [dogBox, supBox];
}

function supervisionRuns() {
  var box = el("section", "setting"), head = el("div", "setting-head"), left = el("div", "setting-head-left");
  var objective = el("textarea"), start = el("button", "act-primary", t("ui.next.sup.start")), startActs = el("div", "acts");
  var runs = supervision.runs || [], limit = supervision.runsLimit || 20;
  left.appendChild(el("h2", "group", t("ui.next.sup.runs")));
  if (supervision.runs !== null && !supervision.runsError) {
    left.appendChild(el("span", "chip", runs.length > limit ? t("ui.next.sup.runsShown", { shown: limit, total: runs.length }) : t("ui.next.sup.runsAll", { n: runs.length })));
  }
  head.appendChild(left); box.appendChild(head);
  objective.rows = 3; objective.placeholder = t("ui.next.sup.objective");
  start.addEventListener("click", function () {
    if (!objective.value.trim()) { objective.focus(); return; }
    // A run spends the supervisor's budget on its own: asked for twice.
    var sure = el("button", "act-danger", t("ui.next.sup.startSure"));
    sure.addEventListener("click", function () {
      var saved = ((supervision.data.settings || {}).supervisor) || {};
      postJson("/api/supervision/runs", { objective: objective.value.trim(), agent: saved.agent || "", budget: saved.budget === undefined || saved.budget === null ? "" : String(saved.budget) }).then(loadSupervisionRuns, failed);
    });
    start.replaceWith(sure);
  });
  box.appendChild(objective); startActs.appendChild(start); box.appendChild(startActs);
  if (supervision.runsError) { box.appendChild(el("p", "setting-error", t("ui.next.sup.runsFailed", { error: supervision.runsError }))); return box; }
  if (supervision.runs === null) { box.appendChild(el("p", "empty", t("ui.next.auto.reading"))); return box; }
  if (!runs.length) { box.appendChild(el("p", "empty", t("ui.next.sup.noRuns"))); return box; }
  var list = el("div", "setting-list");
  runs.slice(0, limit).forEach(function (run) {
    var card = el("div", "sup-run-card"), line = el("button", "sup-run-head"), state = MSG["ui.next.sup.state." + run.state] ? t("ui.next.sup.state." + run.state) : run.state;
    var badge = el("span", "chip", state + (run.modelCalls ? " · " + t("ui.next.sup.calls", { n: run.modelCalls }) : ""));
    if (run.state === "failed") badge.classList.add("stuck");
    else if (run.state === "running" || run.state === "queued") badge.classList.add("need");
    else badge.classList.add("done");
    line.appendChild(el("span", "", clip(run.objective, 100)));
    line.appendChild(badge);
    line.addEventListener("click", function () {
      supervision.open = supervision.open === run.id ? "" : run.id;
      readSupervisionDetail(supervision.open); render();
    });
    card.appendChild(line);
    if (supervision.open === run.id) {
      var body = el("div", "fold-body");
      if (run.error) body.appendChild(el("p", "why", run.error));
      if (run.outcome) body.appendChild(el("p", "", run.outcome));
      if (supervision.detail && supervision.detail.summary) { var text = el("pre", "raw"); text.textContent = supervision.detail.summary; body.appendChild(text); }
      if (run.state === "queued" || run.state === "running") {
        var stop = el("button", "act-danger", t("ui.next.manage.act.stop"));
        stop.addEventListener("click", function () { postJson("/api/supervision/runs/" + encodeURIComponent(run.id) + "/stop", {}).then(loadSupervisionRuns, failed); });
        body.appendChild(stop);
      }
      card.appendChild(body);
    }
    list.appendChild(card);
  });
  box.appendChild(list);
  if (runs.length > limit) {
    var moreActs = el("div", "acts"), moreBtn = el("button", "act", t("ui.next.sup.showMore", { n: Math.min(20, runs.length - limit) }));
    moreBtn.addEventListener("click", function () { supervision.runsLimit += 20; render(); });
    moreActs.appendChild(moreBtn); box.appendChild(moreActs);
  }
  return box;
}

function renderSupervisionPane(view) {
  if (typeof inOrganisationApp === "function" && inOrganisationApp()) {
    adminShortcut(view,"supervision"); renderPermissionsLedger(view); return;
  }
  if (!canOperateInstallation()) {
    closeSupervisionRuns();
    if (typeof renderPermissionsLedger === "function") renderPermissionsLedger(view);
    return;
  }
  // In the admin console the first tab is everybody's; one's own default and approvals are in Settings, in the app.
  var everybodys = typeof orgEditor !== "undefined" && !!orgEditor, active = supervision.tab || "permissions";
  var toLabel = typeof calib !== "undefined" && calib.data && calib.data.sheet && Array.isArray(calib.data.sheet.items) ? calib.data.sheet.items.length : 0;
  var tabs = el("div", "settings-subtabs");
  [
    ["permissions", t(everybodys ? "ui.next.sup.tab.everyone" : "ui.next.sup.tab.permissions"), 0],
    ["watchdog", t("ui.next.sup.tab.watchdog"), 0],
    ["calibration", t("ui.next.sup.tab.calibration"), toLabel],
  ].forEach(function (entry) {
    var btn = el("button", "seg", entry[1]);
    btn.dataset.supervisionTab = entry[0];
    btn.setAttribute("aria-pressed", String(active === entry[0]));
    if (entry[2] > 0) btn.appendChild(el("span", "subtab-badge", String(entry[2])));
    btn.addEventListener("click", function () {
      supervision.tab = entry[0];
      if (entry[0] === "permissions" && everybodys && !everyone.busy) { everyone.holders = null; everyone.confirming = ""; } // read as it is now, each time it is opened
      if (active === "watchdog" && supervision.tab !== "watchdog") closeSupervisionRuns();
      render();
    });
    tabs.appendChild(btn);
  });
  view.appendChild(tabs);
  if (active === "permissions") {
    if (everybodys) { renderEveryonesApprovals(view); return; }
    if (typeof renderPermissionsLedger === "function") renderPermissionsLedger(view);
    return;
  }
  if (active === "watchdog") {
    if (supervision.data === null) { view.appendChild(el("p", "empty", t("ui.next.auto.reading"))); if (!supervision.loading) loadSupervision(); return; }
    if (supervision.error) {
      view.appendChild(el("p", "setting-error", supervision.error));
      var retry = el("button", "act", t("ui.next.system.retry"));
      retry.disabled = !!supervision.loading;
      retry.addEventListener("click", function () { retry.disabled = true; loadSupervision(); });
      view.appendChild(retry); return;
    }
    if (!supervision.poll.started()) loadSupervisionRuns();
    supervisionFormCards().forEach(function (card) { view.appendChild(card); });
    view.appendChild(supervisionRuns());
  }
}
`;
