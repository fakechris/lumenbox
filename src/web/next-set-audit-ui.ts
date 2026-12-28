/**
 * Settings → Audit (INV-2314, INV-2315, docs/111 §5): an Admin's pane, inside Settings and never on the first screen.
 *
 * The timeline: one time-ordered list of the audit acts across the ledgers (`GET /api/audit`), newest first, a page at
 * a time, filtered by person (as the one who acted, the one it was done to, or whose sandbox it was), sandbox, kind
 * of act and the days of the window. Each line says who did what to whom, when and from where. It reads; there is
 * nothing on it that hides or edits a line.
 *
 * The export takes the same window: two steps the page takes in one press — ask for it (the server writes
 * `audit.export` first and answers a link that works once, for five minutes) and follow the link, which the browser
 * saves as it arrives. The package holds everything in the window, not only what the filters show.
 */
export const NEXT_SET_AUDIT_JS = `
var auditExport = { busy: false, error: "" };
var auditView = { tab: "admin", person: "", box: "", kind: "", from: null, to: null, rows: null, next: "", kinds: [], people: [], boxes: [], loading: false, error: "" };

function auditDay(offset) { var at = new Date(Date.now() + offset * 86400000); return at.getFullYear() + "-" + String(at.getMonth() + 1).padStart(2, "0") + "-" + String(at.getDate()).padStart(2, "0"); }

/** The window as instants: the two days, whole, in the person's own time zone. */
function auditWindow(fromDay, toDay) { return { from: new Date(fromDay + "T00:00:00"), to: new Date(toDay + "T23:59:59.999") }; }

function auditDateField(words, value, onChange) {
  var label = el("label", "", words), input = el("input");
  // Restore keyboard position on redraw. Values belong to the query, which Clear can reset.
  input.dataset.focusOnly = "1";
  input.type = "date"; input.value = value; input.max = auditDay(0);
  if (onChange) input.addEventListener("change", function () { onChange(input.value); });
  label.appendChild(input);
  return { label: label, input: input };
}

/**
 * A filter's choices. The one in force is always among them, selected: the choices come with each answer, and one
 * chosen before may not be in the next (no act of that kind by the person now chosen), while the read still asks
 * for it. Left out, the field would say "any" over rows read for something else (INV-3845).
 */
function auditSelect(words, value, choices, onChange, nameOf) {
  var label = el("label", "", words), select = el("select");
  select.dataset.focusOnly = "1";
  if (value && !choices.some(function (choice) { return choice.id === value; })) choices = choices.concat([{ id: value, name: nameOf ? nameOf(value) : value }]);
  [{ id: "", name: t("ui.next.audit.any") }].concat(choices).forEach(function (choice) {
    var option = el("option", "", choice.name); option.value = choice.id; option.selected = choice.id === value; select.appendChild(option);
  });
  select.addEventListener("change", function () { onChange(select.value); });
  label.appendChild(select);
  return label;
}

/** Reads a page of the timeline for the filters; \`more\` adds the next page under what is shown. */
function loadAudit(more) {
  var slot = slotIn(auditView, "slot");
  if (auditView.from === null) auditView.from = auditDay(-30);
  if (auditView.to === null) auditView.to = auditDay(0);
  var span = auditWindow(auditView.from, auditView.to);
  if (!more) { auditView.next = ""; auditView.rows = null; auditView.error = ""; }
  if (isNaN(span.from.getTime()) || isNaN(span.to.getTime()) || span.from > span.to) {
    readDrop(slot);
    auditView.error = t("ui.next.audit.export.badRange"); auditView.rows = []; auditView.loading = false;
    return;
  }
  var query = new URLSearchParams({ from: span.from.toISOString(), to: span.to.toISOString() });
  ["person", "box", "kind"].forEach(function (key) { if (auditView[key]) query.set(key, auditView[key]); });
  if (more && auditView.next) query.set("before", auditView.next);
  auditView.loading = true;
  readLatest(slot, "/api/audit?" + query.toString(), function (got) {
    auditView.rows = (more ? auditView.rows || [] : []).concat(got.rows || []); auditView.next = got.next || "";
    auditView.kinds = got.kinds || []; auditView.people = got.people || []; auditView.boxes = got.boxes || []; auditView.error = "";
  }, function (error) {
    auditView.rows = auditView.rows || []; auditView.error = error.message || String(error);
  }).then(function (outcome) {
    if (outcome === "old") return;
    auditView.loading = false; if (next.view === "settings") render();
  });
}

function invalidateAudit() {
  readDrop(slotIn(auditView, "slot")); auditView.loading = false; auditView.rows = null; auditView.next = ""; auditView.error = "";
}
function auditFilter(key, value) { auditView[key] = value; auditExport.error = ""; loadAudit(false); render(); }

/** Whether \`t\` found words: a key it does not know comes back as itself. */
function auditKnown(words) { return words.indexOf("ui.next.audit") !== 0; }
/** An area's name, or the area as written. */
function auditAreaWords(area) { var words = t("ui.next.audit.area." + area); return auditKnown(words) ? words : area; }
/** What an act is called: its own words, else its area's, else the act as written. */
function auditActWords(act, target) {
  if (act === "permissions.default" && (target === "important_only" || target === "always_ask")) {
    return t("ui.next.audit.requestedMode", { mode: t("ui.next.perm.mode." + target) });
  }
  var own = t("ui.next.audit.act." + act), area = t("ui.next.audit.area." + act.split(".")[0]);
  return auditKnown(own) ? own : auditKnown(area) ? area + " (" + act + ")" : act;
}

/** One of the things an act on many was done to: its title, what was to be done to it, and what came of it. */
function auditItemLine(thing) {
  var outcome = thing.outcome ? t("ui.next.manage.result." + thing.outcome) : "";
  return "· " + thing.title + (thing.action ? " — " + t("ui.next.manage.act." + thing.action) : "") + (outcome ? " (" + outcome + (thing.detail ? ": " + thing.detail : "") + ")" : "");
}

/** One line: who · did what · to whom (before → after), a word more; under it when, where and which ledger. */
function auditRowLine(row) {
  var item = el("div", "row"), body = el("span", "body"), who = row.byName || row.by || t("ui.next.audit.nobody");
  item.classList.add("event-row");
  // The person it was done to, unless that is who did it (a sign-in, a desktop one opened oneself).
  var whom = [row.person && row.person !== row.by ? row.personName || row.person : "", row.subject, row.boxName,
    row.items ? t("ui.next.audit.items", { n: row.items.length }) : ""].filter(Boolean).join(" · ");
  var more = [row.phase ? t("ui.next.audit.phase." + row.phase) : "", row.note,
    row.seconds !== undefined ? t("ui.next.audit.seconds", { n: row.seconds }) : "", row.input === true ? t("ui.next.audit.input") : row.input === false ? t("ui.next.audit.noInput") : "",
    row.recordedLate ? t("ui.next.audit.late", { at: new Date(row.recordedLate).toLocaleString() }) : ""].filter(Boolean).join(", ");
  var said = who + " · " + auditActWords(row.act, row.requestedMode) + (whom ? " · " + whom : "") + (row.before || row.after ? " (" + (row.before || "—") + " → " + (row.after || "—") + ")" : "") + (more ? " — " + more : "");
  body.appendChild(el("div", "title", said));
  if (row.act === "vault.read" || row.act === "vault.read-refused") {
    var use = row.secretUse === "sandbox" ? "useSandbox" : row.secretUse === "host" ? "useHost" : "useUnknown";
    body.appendChild(el("div", "why", [t("ui.next.audit." + use), row.viaScope ? t("ui.next.audit.useScope") : "",
      row.requestId ? "" : t("ui.next.audit.noRequest")].filter(Boolean).join(" · ")));
  }
  (row.items || []).forEach(function (thing) { body.appendChild(el("div", "why", auditItemLine(thing))); });
  body.appendChild(el("div", "why", [new Date(row.at).toLocaleString(), row.address,
    row.door === "local-owner" ? t("ui.next.audit.shared") : row.door, row.requestId ? t("ui.next.audit.request", { id: row.requestId.slice(0, 8) }) : "",
    row.ownerName ? t("ui.next.audit.sandboxOf", { name: row.ownerName }) : "", row.ledger].filter(Boolean).join(" · ")));
  item.appendChild(body);
  return item;
}

function auditTimelineBlock() {
  if (auditView.rows === null && !auditView.loading) loadAudit(false);
  var box = el("section", "setting"), head = el("div", "setting-head"), left = el("div", "setting-head-left");
  var fields = el("div", "audit-filters"), list = el("div", "setting-list");
  var from = auditView.from, to = auditView.to;
  left.appendChild(el("h2", "group", t("ui.next.audit.timeline.title")));
  if (auditView.rows !== null && !auditView.error) {
    left.appendChild(el("span", "chip", t(auditView.next ? "ui.next.audit.loadedMore" : "ui.next.audit.loadedCount", { n: auditView.rows.length })));
  }
  head.appendChild(left);
  var hasFilters = !!(auditView.person || auditView.box || auditView.kind || auditView.from !== auditDay(-30) || auditView.to !== auditDay(0));
  if (hasFilters) {
    var clear = el("button", "act", t("ui.next.audit.clearFilters"));
    clear.addEventListener("click", function () {
      auditView.person = ""; auditView.box = ""; auditView.kind = ""; auditView.from = auditDay(-30); auditView.to = auditDay(0); auditView.next = "";
      auditExport.error = ""; loadAudit(false); render();
    });
    head.appendChild(clear);
  }
  box.appendChild(head);
  box.appendChild(el("p", "guidance", t("ui.next.audit.timeline.why")));
  fields.appendChild(auditSelect(t("ui.next.audit.person"), auditView.person, auditView.people, function (value) { auditFilter("person", value); }));
  fields.appendChild(auditSelect(t("ui.next.audit.sandbox"), auditView.box, auditView.boxes, function (value) { auditFilter("box", value); }));
  fields.appendChild(auditSelect(t("ui.next.audit.kind"), auditView.kind, auditView.kinds.map(function (kind) {
    return { id: kind, name: auditAreaWords(kind) };
  }), function (value) { auditFilter("kind", value); }, auditAreaWords));
  fields.appendChild(auditDateField(t("ui.next.audit.export.from"), from, function (value) { auditFilter("from", value); }).label);
  fields.appendChild(auditDateField(t("ui.next.audit.export.to"), to, function (value) { auditFilter("to", value); }).label);
  box.appendChild(fields);
  var summary = el("div", "audit-summary");
  summary.appendChild(el("span", "", t("ui.next.audit.windowLabel", { from: from, to: to })));
  if (auditView.loading) summary.appendChild(el("span", "why", t("ui.next.auto.reading")));
  box.appendChild(summary);
  if (auditView.error) box.appendChild(el("p", "setting-error", auditView.error));
  if (auditView.rows === null) { box.appendChild(el("p", "empty", t("ui.next.auto.reading"))); return box; }
  if (!auditView.rows.length && !auditView.error) box.appendChild(el("p", "empty", t("ui.next.audit.none")));
  auditView.rows.forEach(function (row) { list.appendChild(auditRowLine(row)); });
  box.appendChild(list);
  if (auditView.next) {
    var acts = el("div", "acts"), more = el("button", "act", t("ui.next.audit.more"));
    more.disabled = auditView.loading;
    more.addEventListener("click", function () { loadAudit(true); render(); });
    acts.appendChild(more); box.appendChild(acts);
  }
  return box;
}

/** Asks for the package and saves it. */
function exportAudit(fromDay, toDay) {
  var span = auditWindow(fromDay, toDay);
  if (isNaN(span.from.getTime()) || isNaN(span.to.getTime()) || span.from > span.to) { auditExport.error = t("ui.next.audit.export.badRange"); render(); return; }
  auditExport.busy = true; auditExport.error = ""; render();
  postJson("/api/audit/export", { from: span.from.toISOString(), to: span.to.toISOString() }, undefined, { keepEdits: true }).then(function (got) {
    invalidateAudit(); // The server recorded the export before returning its one-use link.
    var link = el("a");
    link.href = got.url; link.download = ""; link.hidden = true;
    document.body.appendChild(link); link.click(); link.remove();
    toast(t("ui.next.audit.export.started"));
  }, function (error) { auditExport.error = error.message || String(error); }).then(function () { auditExport.busy = false; if (next.view === "settings") render(); });
}

/** The export of the window the timeline shows. */
function auditExportBlock() {
  var box = el("section", "setting"), head = el("div", "setting-head"), left = el("div", "setting-head-left");
  var strip = el("div", "export-strip"), copy = el("div", "export-strip-copy");
  var go = el("button", "act-primary", t(auditExport.busy ? "ui.next.audit.export.working" : "ui.next.audit.export.window"));
  var from = auditView.from, to = auditView.to;
  left.appendChild(el("h2", "group", t("ui.next.audit.export.title")));
  left.appendChild(el("span", "chip", t("ui.next.audit.windowLabel", { from: from, to: to })));
  head.appendChild(left); box.appendChild(head);
  copy.appendChild(el("p", "guidance", t("ui.next.audit.export.whole", { from: from, to: to })));
  copy.appendChild(el("p", "guidance", t("ui.next.audit.export.recorded") + " " + t("ui.next.audit.export.verify")));
  go.disabled = auditExport.busy;
  go.addEventListener("click", function () { exportAudit(from, to); });
  strip.appendChild(copy); strip.appendChild(go); box.appendChild(strip);
  if (auditExport.error) box.appendChild(el("p", "setting-error", auditExport.error));
  return box;
}

function renderAuditPane(view) {
  if (typeof renderSandboxAuditBlock === "function") {
    var tabs = el("div", "settings-subtabs");
    [["admin", t("ui.next.audit.tab.admin")], ["sandbox", t("ui.next.audit.tab.sandbox")]].forEach(function (pair) {
      var btn = el("button", "seg", pair[1]);
      btn.dataset.auditTab = pair[0];
      btn.setAttribute("aria-pressed", String(auditView.tab === pair[0]));
      btn.addEventListener("click", function () {
        if (pair[0] === "admin") invalidateAudit();
        auditView.tab = pair[0];
        if (auditView.tab !== "sandbox" && typeof activity !== "undefined") activity.poll.close();
        render();
      });
      tabs.appendChild(btn);
    });
    view.appendChild(tabs);
    if (auditView.tab === "sandbox") {
      view.appendChild(renderSandboxAuditBlock());
      return;
    }
  }
  var timeline = auditTimelineBlock();
  timeline.id = "org-admin-audit"; timeline.setAttribute("tabindex", "-1");
  view.appendChild(auditExportBlock()); view.appendChild(timeline);
}
`;
