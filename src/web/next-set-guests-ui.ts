/**
 * Guests on the rebuilt page (INV-1825): people in a group chat who are not members of the
 * organisation. An organisation's admin decides which agents answer them, from which collections of
 * knowledge, how often, and whether an answer waits for a person before it is sent; and reads what
 * was asked and answered. A personal installation has no guests, and the pane says so.
 */
export const NEXT_SET_GUESTS_JS = `
/** What is held is read and written through its slot (page-read.ts): the settings whole, the audit list under its filters. */
var guests = { data: null, error: "", audit: null, auditError: "", days: "7", held: false, tab: "policy", auditLimit: 60, read: readSlot(), auditRead: readSlot() };

function loadGuests() {
  readLatest(guests.read, "/api/guests", function (got) { guests.data = got; guests.error = ""; if (got.available) loadGuestAudit(); }, function (error) { guests.data = {}; guests.error = error.message; })
    .then(function (outcome) { if (outcome !== "old" && next.view === "settings") render(); });
}
function loadGuestAudit() {
  readLatest(guests.auditRead, "/api/guests/audit?days=" + encodeURIComponent(guests.days) + (guests.held ? "&held=1" : ""), function (got) {
    guests.audit = got; guests.auditError = "";
    if (next.view === "settings") render();
  }, function (error) {
    guests.auditError = (error && error.message) || String(error);
    if (next.view === "settings") render();
  });
}
/** Every write answers with the whole state, which replaces what is shown unless another write was on its way with it. */
function guestTake(request) { return writeLatest(guests.read, request, { whole: function (got) { guests.data = got; render(); }, again: loadGuests, failed: function (error) { failed(error); loadGuests(); } }); }
function guestWrite(path, body) { return guestTake(postJson(path, body)); }
/** A write to what the audit lists: the list is read again under the filters now chosen, whatever the write answered. */
/** A limit saved from its own field (saveLimit): the settings are read again after it, and no earlier answer is taken for them. */
function guestLimitWrite(input, path, body) {
  var request = postJson(path, body, undefined, { keepEdits: true });
  saveLimit(input, request, function () {});
  writeLatest(guests.read, request, { again: loadGuests, failed: loadGuests });
}
function guestAuditWrite(path, body) { return writeLatest(guests.auditRead, postJson(path, body), { again: loadGuestAudit, failed: function (error) { failed(error); loadGuestAudit(); } }); }

function guestCollectionName(collection) {
  return collection.id === "general" && !collection.name ? t("ui.guests.general-collection") : collection.name;
}
function guestAnswersBlock() {
  var data = guests.data, box = el("section", "setting"), head = el("div", "setting-head"), left = el("div", "setting-head-left");
  var list = el("div", "setting-list"), cap = el("input"), exchanges = el("input"), minutes = el("input");
  var agentIds = Object.keys(next.agents);
  var activeCount = agentIds.filter(function (id) { return (data.agents || {})[id] === "guests"; }).length;
  left.appendChild(el("h2", "group", t("ui.next.guests.answers")));
  left.appendChild(el("span", "chip", t("ui.next.guests.activeCount", { n: activeCount })));
  head.appendChild(left); box.appendChild(head);
  box.appendChild(el("p", "why", t("ui.next.guests.answersNote")));
  agentIds.map(function (id) { return next.agents[id]; }).forEach(function (agent) {
    var row = el("div", "guest-agent-row"), top = el("div", "guest-agent-head");
    var mode = selectOf([["members", t("ui.next.guests.members")], ["guests", t("ui.next.guests.guests")]], (data.agents || {})[agent.id] || "members");
    mode.addEventListener("change", function () { guestWrite("/api/guests/answers", { id: agent.id, mode: mode.value }); });
    top.appendChild(el("strong", "", agent.name)); top.appendChild(mode); row.appendChild(top);
    if (mode.value === "guests" && (data.collections || []).length) {
      // Which collections this agent may answer guests from.
      var ticks = el("div", "toolgrid"), mine = (data.ticks || {})[agent.id] || [];
      (data.collections || []).forEach(function (collection) {
        var label = el("label", "tool"), tick = el("input");
        tick.type = "checkbox"; tick.checked = mine.indexOf(collection.id) >= 0;
        tick.addEventListener("change", function () {
          var chosen = (data.collections || []).filter(function (col) { return col.id === collection.id ? tick.checked : mine.indexOf(col.id) >= 0; }).map(function (col) { return col.id; });
          guestWrite("/api/guests/ticks", { id: agent.id, collections: chosen });
        });
        label.appendChild(tick); label.appendChild(document.createTextNode(" " + guestCollectionName(collection))); ticks.appendChild(label);
      });
      row.appendChild(ticks);
      if (!mine.length) row.appendChild(el("p", "guest-warning", t("ui.next.guests.noCollection")));
    }
    list.appendChild(row);
  });
  box.appendChild(list);
  var limitsCard = el("div", "gov-subcard");
  limitsCard.appendChild(el("h3", "group", t("ui.next.guests.limitsTitle")));
  cap.value = String(data.perGroupPerDay || ""); cap.inputMode = "numeric";
  limitField(cap, "guest:day", function () {
    var value = Number(cap.value);
    if (Number.isInteger(value) && value >= 1) guestLimitWrite(cap, "/api/guests/cap", { perGroupPerDay: value });
    else cap.focus();
  });
  limitsCard.appendChild(labelled(t("ui.next.guests.cap"), cap));
  var window2 = data.window || {}, limit = data.windowLimit || { exchanges: 20, minutes: 1440 }, keep = el("button", "act", t("ui.next.settings.save")), row = el("div", "acts");
  exchanges.value = String(window2.exchanges === undefined ? "" : window2.exchanges); minutes.value = String(window2.minutes === undefined ? "" : window2.minutes);
  limitField(exchanges, "guest:exchanges"); limitField(minutes, "guest:minutes");
  exchanges.placeholder = t("ui.next.guests.turnsUnit"); exchanges.setAttribute("aria-label", t("ui.next.guests.turnsUnit"));
  minutes.placeholder = t("ui.next.guests.minutesUnit"); minutes.setAttribute("aria-label", t("ui.next.guests.minutesUnit"));
  keep.addEventListener("click", function () {
    var said = Number(exchanges.value), within = Number(minutes.value);
    if (!(Number.isInteger(said) && said >= 0 && said <= limit.exchanges)) { exchanges.focus(); return; }
    if (!(Number.isInteger(within) && within >= 1 && within <= limit.minutes)) { minutes.focus(); return; }
    guestLimitWrite([exchanges, minutes], "/api/guests/window", { exchanges: said, minutes: within });
  });
  row.appendChild(exchanges); row.appendChild(el("span", "why", t("ui.next.guests.turnsUnit")));
  row.appendChild(minutes); row.appendChild(el("span", "why", t("ui.next.guests.minutesUnit")));
  row.appendChild(keep);
  limitsCard.appendChild(labelled(t("ui.next.guests.window", { exchanges: limit.exchanges, minutes: limit.minutes }), row));
  box.appendChild(limitsCard);
  return box;
}

function guestKnowledgeBlock() {
  var data = guests.data, box = el("section", "setting"), head = el("div", "setting-head"), left = el("div", "setting-head-left");
  var collections = data.collections || [], totalEntries = (data.knowledge || []).length;
  left.appendChild(el("h2", "group", t("ui.next.guests.knowledge")));
  left.appendChild(el("span", "chip", t("ui.next.guests.collectionCount", { n: collections.length })));
  left.appendChild(el("span", "chip", tCount("ui.next.guests.entryCount", totalEntries)));
  head.appendChild(left); box.appendChild(head);
  collections.forEach(function (collection) {
    var fold = el("details", "fold"), body = el("div", "fold-body"), entries = (data.knowledge || []).filter(function (entry) { return (entry.collection || "general") === collection.id; });
    fold.appendChild(el("summary", "", guestCollectionName(collection) + " · " + entries.length));
    entries.forEach(function (entry) {
      var line = el("div", "fact"), text = el("span", ""), gone = el("button", "act", t("ui.next.doors.remove"));
      text.appendChild(el("b", "", entry.title)); text.appendChild(el("div", "why", clip(entry.text, 160)));
      gone.addEventListener("click", function () {
        if (window.confirm(t("ui.next.guests.confirmRemove", { title: entry.title }))) guestWrite("/api/guests/knowledge/remove", { id: entry.id });
      });
      line.appendChild(text); line.appendChild(gone); body.appendChild(line);
    });
    var title = el("input"), words = el("textarea"), add = el("button", "act-primary", t("ui.next.mine.add")), acts = el("div", "acts");
    title.placeholder = t("ui.next.guests.entryTitle"); words.placeholder = t("ui.next.guests.entryText"); words.rows = 3;
    add.addEventListener("click", function () {
      if (!title.value.trim() || !words.value.trim()) { (title.value.trim() ? words : title).focus(); return; }
      guestWrite("/api/guests/knowledge", { title: title.value.trim(), text: words.value.trim(), collection: collection.id });
    });
    body.appendChild(labelled(t("ui.next.guests.entryTitle"), title));
    body.appendChild(labelled(t("ui.next.guests.entryText"), words));
    acts.appendChild(add);
    var edited = el("input"), rename = el("button", "act", t("ui.next.team.rename"));
    edited.value = guestCollectionName(collection);
    rename.addEventListener("click", function () {
      var value = edited.value.trim();
      if (value && value !== guestCollectionName(collection)) guestWrite("/api/guests/collections/rename", { id: collection.id, name: value });
    });
    body.appendChild(labelled(t("ui.next.team.rename"), edited)); acts.appendChild(rename);
    if (collection.id !== "general") {
      var away = el("button", "act", t("ui.next.guests.removeCollection"));
      away.addEventListener("click", function () {
        var sure = el("button", "act-danger", t("ui.next.doors.removeSure"));
        sure.addEventListener("click", function () { guestWrite("/api/guests/collections/remove", { id: collection.id }); });
        away.replaceWith(sure);
      });
      acts.appendChild(away);
    }
    body.appendChild(acts); fold.appendChild(body); box.appendChild(fold);
  });
  var addPanel = el("div", "invite-panel"), name = el("input"), make = el("button", "act", t("ui.next.guests.addCollection")), row = el("div", "acts");
  name.placeholder = t("ui.next.guests.collectionName");
  make.addEventListener("click", function () {
    if (!name.value.trim()) { name.focus(); return; }
    var request = sendOnce(guests, "making", function () { return postJson("/api/guests/collections", { name: name.value.trim() }); });
    if (request) guestTake(request);
  });
  row.appendChild(name); row.appendChild(make); addPanel.appendChild(row); box.appendChild(addPanel);
  return box;
}

/** What guests asked and were told. An answer that was held is sent or thrown away here; a group can be set to hold every answer. */
function guestAuditBlock() {
  var box = el("section", "setting"), head = el("div", "setting-head"), left = el("div", "setting-head-left");
  var audit = guests.audit, allRows = (audit && audit.rows) || [], limit = guests.auditLimit || 60;
  var heldCount = allRows.filter(function (row) { return (row.review || {}).status === "held"; }).length;
  left.appendChild(el("h2", "group", t("ui.next.guests.audit")));
  if (audit && !guests.auditError) {
    left.appendChild(el("span", "chip", allRows.length > limit ? t("ui.next.guests.auditShown", { shown: limit, total: allRows.length }) : t("ui.next.guests.auditAll", { n: allRows.length })));
    if (heldCount) {
      var hc = el("span", "chip", t("ui.next.team.pendingCount", { n: heldCount }));
      hc.classList.add("need"); left.appendChild(hc);
    }
  }
  head.appendChild(left); box.appendChild(head);
  if (guests.auditError) { box.appendChild(el("p", "setting-error", t("ui.next.guests.auditFailed", { error: guests.auditError }))); return box; }
  if (!audit) { box.appendChild(el("p", "empty", t("ui.next.auto.reading"))); return box; }
  var days = selectOf([["", t("ui.next.spend.all")], ["1", "1"], ["7", "7"], ["30", "30"]], guests.days), held = el("input"), heldLabel = el("label", "tool"), top = el("div", "audit-filters");
  days.setAttribute("aria-label", t("ui.next.guests.days"));
  days.addEventListener("change", function () { guests.days = days.value; guests.auditLimit = 60; loadGuestAudit(); });
  held.type = "checkbox"; held.checked = guests.held; held.addEventListener("change", function () { guests.held = held.checked; guests.auditLimit = 60; loadGuestAudit(); });
  heldLabel.appendChild(held); heldLabel.appendChild(document.createTextNode(" " + t("ui.next.guests.onlyHeld")));
  top.appendChild(labelled(t("ui.next.guests.days"), days)); top.appendChild(heldLabel); box.appendChild(top);
  if ((audit.groups || []).length) {
    var holdBox = el("div", "guest-hold-list");
    holdBox.appendChild(el("h3", "group", t("ui.next.guests.holdGroupTitle")));
    audit.groups.forEach(function (group) {
      var label = el("label", "tool"), hold = el("input");
      hold.type = "checkbox"; hold.checked = !!group.hold;
      hold.addEventListener("change", function () {
        guestAuditWrite("/api/guests/hold", { door: group.door, chatKey: group.chatKey, hold: hold.checked });
      });
      label.appendChild(hold); label.appendChild(document.createTextNode(" " + t("ui.next.guests.hold", { group: group.door + " · " + group.chatKey })));
      holdBox.appendChild(label);
    });
    box.appendChild(holdBox);
  }
  if (!allRows.length) { box.appendChild(el("p", "empty", t("ui.next.guests.noRows"))); return box; }
  var list = el("div", "setting-list");
  allRows.slice(0, limit).forEach(function (row) {
    var line = el("div", "row"), text = el("span", "body"), acts = el("span", "acts"), review = row.review || {};
    line.classList.add("exception-row");
    text.appendChild(el("div", "title", (row.senderLabel || row.identity || "") + " → " + (row.agentName || "") + " · " + new Date(row.at).toLocaleString()));
    text.appendChild(el("div", "why", clip(row.question, 200)));
    text.appendChild(el("div", review.flagged ? "bad" : "", clip(review.answer || row.answer, 300)));
    if (review.reason && review.flagged) text.appendChild(el("div", "why", review.category + " · " + review.reason));
    if (review.status === "held") {
      [["approve", t("ui.next.guests.send")], ["discard", t("ui.next.guests.discard")]].forEach(function (pair) {
        var go = el("button", pair[0] === "approve" ? "act-primary" : "act", pair[1]);
        go.addEventListener("click", function () {
          guestAuditWrite("/api/guests/audit/" + pair[0], { turnId: row.turnId });
        });
        acts.appendChild(go);
      });
    }
    line.appendChild(text); if (acts.childNodes.length) line.appendChild(acts); list.appendChild(line);
  });
  box.appendChild(list);
  if (allRows.length > limit) {
    var moreActs = el("div", "acts"), moreBtn = el("button", "act", t("ui.next.guests.showMore", { n: Math.min(60, allRows.length - limit) }));
    moreBtn.addEventListener("click", function () { guests.auditLimit += 60; render(); });
    moreActs.appendChild(moreBtn); box.appendChild(moreActs);
  }
  return box;
}

function renderGuestsPane(view) {
  if (guests.data === null) { view.appendChild(el("p", "empty", t("ui.next.auto.reading"))); if (!readAsking(guests.read, "/api/guests")) loadGuests(); return; }
  if (guests.error) { view.appendChild(el("p", "setting-error", guests.error)); return; }
  if (!guests.data.available) {
    var empty = el("section", "setting");
    empty.appendChild(el("h2", "group", t("ui.next.guests.personalTitle")));
    empty.appendChild(el("p", "why", t("ui.next.guests.personal")));
    view.appendChild(empty);
    return;
  }
  var active = guests.tab || "policy";
  var heldCount = guests.audit && Array.isArray(guests.audit.rows) ? guests.audit.rows.filter(function (row) { return (row.review || {}).status === "held"; }).length : 0;
  var tabs = el("div", "settings-subtabs");
  [
    ["policy", t("ui.next.guests.tab.policy"), 0],
    ["knowledge", t("ui.next.guests.tab.knowledge"), 0],
    ["review", t("ui.next.guests.tab.review"), heldCount],
  ].forEach(function (entry) {
    var btn = el("button", "seg", entry[1]);
    btn.dataset.guestsTab = entry[0];
    btn.setAttribute("aria-pressed", String(active === entry[0]));
    if (entry[2] > 0) btn.appendChild(el("span", "subtab-badge", String(entry[2])));
    btn.addEventListener("click", function () { guests.tab = entry[0]; render(); });
    tabs.appendChild(btn);
  });
  view.appendChild(tabs);
  if (active === "policy") view.appendChild(guestAnswersBlock());
  else if (active === "knowledge") view.appendChild(guestKnowledgeBlock());
  else view.appendChild(guestAuditBlock());
}
`;
