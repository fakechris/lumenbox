/**
 * What the agents remember, on the rebuilt page (INV-1825): each agent's own memory and what it
 * shares with its team, line by line, with a way to correct or withdraw a line; what waits to become
 * the organisation's knowledge; and what the organisation already holds, which can be marked
 * unverified, withdrawn or replaced. Nothing here is deleted without a second press. Where a line was learned, and
 * withdrawing that place with everything learned from it, is next-set-memory-source-ui.ts's (INV-2352).
 */
import { NEXT_SET_MEMORY_SOURCE_JS } from "./next-set-memory-source-ui.ts";

export const NEXT_SET_MEMORY_JS = `
function freshMemory() { return { agents: null, boxes: {}, error: "", open: "", lines: null, review: null, reviewError: "", items: null, itemsError: "", editing: "", tab: "agents" }; }
var memory = freshMemory();
function resetMemory() {
  memory = freshMemory();
  memorySource.asking = null;
}

function loadMemory() {
  var request = memory.request = {};
  memory.loading = true;
  getJson("/api/memory").then(function (got) {
    if (memory.request !== request) return;
    memory.agents = got.agents || []; memory.error = ""; memory.boxes = {};
    (got.boxes || []).forEach(function (box) { memory.boxes[box.id] = box; });
  }, function (error) { if (memory.request !== request) return; memory.agents = []; memory.error = (error && error.message) || String(error); })
    .then(function () { if (memory.request !== request) return; memory.loading = false; if (next.view === "settings") render(); });
  if (canOperateInstallation() && !(typeof orgEditor !== "undefined" && (orgEditor || inOrganisationApp()))) getJson("/api/org-knowledge/review").then(function (got) {
    if (memory.request !== request) return;
    memory.review = got.pending || []; memory.reviewError = ""; if (next.view === "settings") render();
  }, function (error) { if (memory.request !== request) return; memory.review = null; memory.reviewError = (error && error.message) || String(error); if (next.view === "settings") render(); });
  getJson("/api/memory/org/items").then(function (got) {
    if (memory.request !== request) return;
    memory.items = got.items || []; memory.itemsError = ""; if (next.view === "settings") render();
  }, function (error) { if (memory.request !== request) return; memory.items = null; memory.itemsError = (error && error.message) || String(error); if (next.view === "settings") render(); });
}
// Writes may settle after a switch, a new edit, or another write. Their payload belongs
// to the original request. Only current reads may publish lines, counts and shared items.
function refreshMemoryAfterWrite() {
  if (memory.agents === null && !memory.loading) return;
  loadMemory();
  if (memory.open) loadMemoryOf(memory.open);
}
function loadMemoryOf(agentId) {
  var asked = memory.detail = {};
  getJson("/api/memory/agent?agent=" + encodeURIComponent(agentId)).then(function (got) { if (memory.detail === asked && memory.open === agentId) { memory.lines = got; render(); } }, function (error) {
    if (memory.detail === asked && memory.open === agentId) { memory.lines = { error: error.message }; render(); }
  });
}

/** One remembered line with what can be done to it. A line that was withdrawn or is held is shown as that, and left alone. */
function memoryLine(agentId, scope, line) {
  var item = el("div", "fact"), text = el("span", ""), acts = el("span", "acts"), id = scope + ":" + line.key + ":" + line.version;
  var state = line.status !== "live" ? t("ui.next.memory.status." + line.status) + (line.retractedBy ? " (" + line.retractedBy + ")" : "") : "";
  var note = [line.kind, new Date(line.at).toLocaleDateString(), line.source === line.kind ? "" : line.source, state].filter(Boolean).join(" · ");
  var change = function (body, done) {
    var edit = memory.editing;
    postJson("/api/memory/change", Object.assign({ agent: agentId, scope: scope, key: line.key, version: line.version }, body)).then(function () {
      if (edit && edit.id === id && memory.editing === edit) memory.editing = "";
      toast(done); refreshMemoryAfterWrite();
    }, function (error) { failed(error); refreshMemoryAfterWrite(); });
  };
  if (memory.editing && memory.editing.id === id) {
    var area = el("textarea"), save = el("button", "act-primary", t("ui.next.settings.save")), no = el("button", "act", t("ui.next.auto.cancel"));
    area.dataset.editKey = JSON.stringify([agentId, scope, line.key, line.version]);
    area.value = line.text; area.rows = 3;
    save.addEventListener("click", function () { if (area.value.trim()) change({ text: area.value.trim() }, t("ui.next.settings.saved2")); });
    no.addEventListener("click", function () { memory.editing = ""; render(); });
    text.appendChild(area); acts.appendChild(save); acts.appendChild(no);
  } else {
    text.appendChild(el("div", "", line.text)); text.appendChild(el("div", "why", note));
    if (line.status === "live") {
      var edit = el("button", "act", t("ui.next.memory.correct")), gone = el("button", "act", t("ui.next.mine.retract")), up = el("button", "act", t("ui.next.memory.promote"));
      edit.addEventListener("click", function () { memory.editing = { id: id }; render(); });
      gone.addEventListener("click", function () {
        var sure = el("button", "act-danger", t("ui.next.memory.withdrawSure"));
        sure.addEventListener("click", function () { change({}, t("ui.next.memory.withdrawn")); });
        gone.replaceWith(sure);
      });
      up.addEventListener("click", function () {
        up.disabled = true;
        postJson("/api/org-knowledge/promote", { agent: agentId, tier: scope, version: line.version, scope: "org" }).then(function () { toast(t("ui.next.manage.promoted")); loadMemory(); }, function (error) {
          up.disabled = false; failed(error);
        });
      });
      acts.appendChild(edit); acts.appendChild(gone); acts.appendChild(up);
    }
  }
  item.appendChild(text); item.appendChild(acts);
  if (!memory.editing || memory.editing.id !== id) memorySourceInto(agentId, scope, line, text, item);
  return item;
}

function agentMemoryBlock() {
  var box = el("section", "setting"), head = el("div", "setting-head"), left = el("div", "setting-head-left"), list = el("div", "setting-list");
  left.appendChild(el("h2", "group", t("ui.next.memory.agents")));
  if (!memory.error) left.appendChild(el("span", "chip", t("ui.next.memory.agentCount", { n: memory.agents.length })));
  head.appendChild(left); box.appendChild(head);
  if (memory.error) { box.appendChild(el("p", "setting-error", memory.error)); return box; }
  if (!memory.agents.length) { box.appendChild(el("p", "empty", t("ui.next.memory.none"))); return box; }
  memory.agents.forEach(function (row) {
    var card = el("div", "sup-run-card"), trigger = el("button", "sup-run-head");
    var label = el("span", "", row.agentName), home = memory.boxes[row.boxId];
    if (home) label.appendChild(el("span", "why", " · " + [home.name, home.owner].filter(Boolean).join(" · ")));
    trigger.appendChild(label);
    trigger.appendChild(el("span", "chip", t("ui.next.memory.counts", { live: row.live || 0, withdrawn: row.retracted || 0, held: row.held || 0 })));
    trigger.addEventListener("click", function () {
      memory.preview = null; memorySource.asking = null;
      memory.open = memory.open === row.agentId ? "" : row.agentId; memory.lines = null; memory.editing = "";
      if (memory.open) loadMemoryOf(row.agentId);
      render();
    });
    card.appendChild(trigger);
    if (memory.open === row.agentId) {
      var body = el("div", "fold-body");
      if (!memory.lines) body.appendChild(el("p", "empty", t("ui.next.auto.reading")));
      else if (memory.lines.error) body.appendChild(el("p", "setting-error", memory.lines.error));
      else if (!(memory.lines.own || []).length && !(memory.lines.shared || []).length) body.appendChild(el("p", "empty", t("ui.next.memory.emptyAgent")));
      else [["own", t("ui.next.memory.own")], ["shared", t("ui.next.memory.shared")]].forEach(function (pair) {
        var lines = memory.lines[pair[0]] || [];
        if (!lines.length) return;
        body.appendChild(el("h3", "group", pair[1] + " · " + lines.length));
        var groupList = el("div", "memory-list");
        lines.forEach(function (line) { groupList.appendChild(memoryLine(row.agentId, pair[0], line)); });
        body.appendChild(groupList);
      });
      card.appendChild(body);
    }
    list.appendChild(card);
  });
  box.appendChild(list);
  return box;
}

/** What somebody proposed the whole organisation should know: read, then let in or refused. */
function orgReviewBlock() {
  var box = el("section", "setting"), head = el("div", "setting-head"), left = el("div", "setting-head-left");
  var items = memory.review || [];
  left.appendChild(el("h2", "group", t("ui.next.memory.review", { n: items.length })));
  head.appendChild(left); box.appendChild(head);
  if (memory.reviewError) { box.appendChild(el("p", "setting-error", t("ui.next.memory.reviewFailed", { error: memory.reviewError }))); return box; }
  if (!items.length) { box.appendChild(el("p", "empty", t("ui.next.memory.noReview"))); return box; }
  var list = el("div", "setting-list");
  items.forEach(function (item) {
    var line = el("div", "memory-item-card"), text = el("div", ""), acts = el("div", "acts");
    text.appendChild(el("div", "", item.text));
    text.appendChild(el("div", "why", [item.ownerName, item.source, (item.evidence || []).join("; "), item.replaces ? t("ui.next.memory.replaces", { text: clip(item.replaces.text, 60) }) : ""].filter(Boolean).join(" · ")));
    [["approved", t("ui.next.act.approve")], ["rejected", t("ui.next.act.deny")]].forEach(function (pair) {
      var go = el("button", pair[0] === "approved" ? "act-primary" : "act", pair[1]);
      go.addEventListener("click", function () {
        postJson("/api/org-knowledge/review/decide", { version: item.version, decision: pair[0], pinned: false }).then(loadMemory, function (error) { failed(error); loadMemory(); });
      });
      acts.appendChild(go);
    });
    line.appendChild(text); line.appendChild(acts); list.appendChild(line);
  });
  box.appendChild(list);
  return box;
}

/** What the organisation holds. A correction needs its reason; replacing a line needs the new words. */
function orgItemsBlock() {
  var box = el("section", "setting"), head = el("div", "setting-head"), left = el("div", "setting-head-left");
  var items = memory.items || [];
  left.appendChild(el("h2", "group", t("ui.next.memory.org", { n: items.length })));
  head.appendChild(left); box.appendChild(head);
  if (memory.itemsError) { box.appendChild(el("p", "setting-error", t("ui.next.memory.orgFailed", { error: memory.itemsError }))); return box; }
  if (!items.length) {
    box.appendChild(el("p", "empty", t("ui.next.memory.noOrgItems")));
    if (isOrganisation() && canOperateInstallation()) box.appendChild(el("p", "why", t("ui.next.memory.startOrg")));
    return box;
  }
  var list = el("div", "setting-list");
  items.forEach(function (item) {
    var line = el("div", "memory-item-card"), text = el("div", ""), acts = el("div", "acts"), under = el("div", "under"), may = item.may || {};
    var state = MSG["ui.next.memory.state." + item.state] ? t("ui.next.memory.state." + item.state) : item.state;
    text.appendChild(el("div", "", item.text));
    text.appendChild(el("div", "why", [state, item.ownerName, item.scopeName, item.correction ? item.correction.byName + ": " + item.correction.reason : ""].filter(Boolean).join(" · ")));
    var correct = function (verb, label, withText) {
      var open = el("button", "act", label);
      open.addEventListener("click", function () {
        var reason = el("input"), words = el("textarea"), go = el("button", "act-danger", label);
        reason.placeholder = t("ui.next.memory.reason"); words.value = item.text;
        go.addEventListener("click", function () {
          var body = withText ? { verb: verb, id: item.id, reason: "", text: words.value.trim(), evidence: [] } : { verb: verb, id: item.id, reason: reason.value.trim() };
          if (withText ? !body.text : !body.reason) { (withText ? words : reason).focus(); return; }
          postJson("/api/memory/org/correct", body).then(function () { toast(t("ui.next.settings.saved2")); refreshMemoryAfterWrite(); }, function (error) { failed(error); refreshMemoryAfterWrite(); });
        });
        under.replaceChildren(withText ? words : reason, go);
      });
      acts.appendChild(open);
    };
    if (typeof inOrganisationApp === "function" && inOrganisationApp()) may = {};
    if (may.unverify) correct("unverify", t("ui.next.memory.unverify"), false);
    if (may.supersede) correct("supersede", t("ui.next.memory.supersede"), true);
    if (may.retract) correct("retract", t("ui.next.mine.retract"), false);
    line.appendChild(text); if (acts.childNodes.length) line.appendChild(acts); line.appendChild(under); list.appendChild(line);
  });
  box.appendChild(list);
  return box;
}

function renderMemoryPane(view) {
  if (memory.agents === null) { view.appendChild(el("p", "empty", t("ui.next.auto.reading"))); if (!memory.loading) loadMemory(); return; }
  var admin = canOperateInstallation() && !(typeof orgEditor !== "undefined" && (orgEditor || inOrganisationApp())), active = memory.tab || "agents";
  if (!admin && active === "review") active = "agents";
  var pending = Array.isArray(memory.review) ? memory.review.length : 0;
  var choices = [["agents", t("ui.next.memory.tab.agents"), 0]];
  if (admin) choices.push(["review", t("ui.next.memory.tab.review"), pending]);
  choices.push(["org", t("ui.next.memory.tab.org"), 0]);
  var tabs = el("div", "settings-subtabs");
  choices.forEach(function (entry) {
    var btn = el("button", "seg", entry[1]);
    if (btn.dataset) btn.dataset.memoryTab = entry[0];
    btn.setAttribute("aria-pressed", String(active === entry[0]));
    if (entry[2] > 0) btn.appendChild(el("span", "subtab-badge", String(entry[2])));
    btn.addEventListener("click", function () { memory.tab = entry[0]; render(); });
    tabs.appendChild(btn);
  });
  if (typeof inOrganisationApp === "function" && inOrganisationApp()) adminShortcut(tabs,"knowledge");
  view.appendChild(tabs);
  if (active === "agents") view.appendChild(agentMemoryBlock());
  else if (active === "review") view.appendChild(orgReviewBlock());
  else view.appendChild(orgItemsBlock());
}
${NEXT_SET_MEMORY_SOURCE_JS}`;
