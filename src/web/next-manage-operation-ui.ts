/**
 * One past work-management operation on the rebuilt page (INV-2352): what a bulk tidy-up changed, findable afterwards.
 *
 * An operation is one press of Confirm in Settings → System → Manage everything: the items chosen, the action on each,
 * and what came of it. The ledger (`work-governance.jsonl`, src/host/work-governance.ts) keeps every one. Past
 * operations (`GET /api/work-management/operations`) lists the caller's, confirmed ones included, newest first, 50 at a
 * time; Ended (`GET /api/work-management`) also names those with an item not confirmed, and the page offers the one just
 * applied. Both operation routes answer an Admin, for an operation that Admin made, and only when every item in it is
 * one they may still see (WorkGovernance's one rule); anyone else gets a refusal, shown as is.
 *
 * Read-only: who, when, each item with its action and what came of it, and what the server says it cannot know.
 */
export const NEXT_MANAGE_OPERATION_JS = `
// Past operations: folded until opened; { open, offset, data, error, read }. data null until read.
var managePast = { open: false, offset: 0, data: null, error: "", read: 0 };

/** After an apply, or a page turn: the next draw reads the list afresh. */
function managePastForget() { managePast.data = null; managePast.error = ""; }

function loadManagePast() {
  var read = ++managePast.read;
  managePast.data = { operations: [], total: 0, offset: 0, limit: 50, reading: true };
  getJson("/api/work-management/operations?offset=" + managePast.offset).then(function (got) {
    if (read === managePast.read) managePast.data = got;
  }, function (error) {
    if (read === managePast.read) managePast.error = error.message || String(error);
  }).then(function () { if (next.view === "system") render(); });
}

/** One past operation in the list: what it was about, who and when, how it ended, and the way into its detail. */
function managePastRow(row) {
  var line = el("div", "fact"), text = el("span", "");
  text.appendChild(el("b", "", (row.titles || []).join(" · ") + (row.items > 2 ? " …" : "")));
  var when = manageOperationBy(row.by) + " · " + new Date(row.at).toLocaleString();
  text.appendChild(el("div", "why", when));
  var state = row.unconfirmed ? t("ui.next.manage.op.unfinished", { n: row.unconfirmed, total: row.items }) : t("ui.next.manage.op.done", { total: row.items });
  text.appendChild(el("div", "why", state));
  line.appendChild(text);
  line.appendChild(manageOperationLink(row.id, t("ui.next.manage.op.open")));
  return line;
}

function managePastBody() {
  var box = el("div", ""), toggle = el("button", "act", t(managePast.open ? "ui.next.manage.op.pastHide" : "ui.next.manage.op.past"));
  toggle.setAttribute("aria-expanded", String(managePast.open));
  toggle.addEventListener("click", function () { managePast.open = !managePast.open; render(); });
  box.appendChild(toggle);
  if (!managePast.open) return box;
  if (managePast.error) { box.appendChild(el("p", "why", managePast.error)); return box; }
  if (managePast.data === null) loadManagePast();
  var data = managePast.data, rows = data.operations || [];
  if (data.reading) { box.appendChild(el("p", "why", t("ui.next.auto.reading"))); return box; }
  if (!rows.length) box.appendChild(el("p", "why", t("ui.next.manage.op.pastNone")));
  rows.forEach(function (row) { box.appendChild(managePastRow(row)); });
  var more = el("div", "acts"), shown = (data.offset || 0) + rows.length;
  var page = function (words, offset) {
    var go = el("button", "act", words);
    go.addEventListener("click", function () { managePast.offset = offset; managePastForget(); render(); });
    more.appendChild(go);
  };
  if ((data.offset || 0) > 0) page(t("ui.next.manage.newer"), Math.max(0, data.offset - (data.limit || 50)));
  if (shown < (data.total || 0)) page(t("ui.next.manage.older", { n: data.total - shown }), shown);
  if (more.childNodes.length) box.appendChild(more);
  return box;
}

// manage.operation: { id, data, error } while one operation's detail is open; null otherwise.
function manageOpenOperation(id) {
  var open = { id: id, data: null, error: "" };
  manage.operation = open; render();
  // Only the detail this read was for takes its answer: opening it again starts a new one.
  getJson("/api/work-management/operation?id=" + encodeURIComponent(id)).then(function (got) {
    if (manage.operation === open) open.data = got;
  }, function (error) {
    if (manage.operation === open) open.error = error.message || String(error);
  }).then(function () { if (next.view === "system") render(); });
}

/** Who made it, by name: the route answers only the person who did, so that is the one signed in now. */
function manageOperationBy(by) {
  var me = settings.me || {};
  return me.name && (me.identity === by || (me.identity === null && by === "web")) ? me.name : String(by || "");
}

/** A button that opens one operation's detail, in a row of its own. */
function manageOperationLink(id, words) {
  var acts = el("div", "acts"), go = el("button", "act", words);
  go.addEventListener("click", function () { manageOpenOperation(id); });
  acts.appendChild(go);
  return acts;
}

/** One item of the operation: what it was, what was asked of it, and what came of it. */
function manageOperationItem(selection, result) {
  var row = selection.row || {}, item = el("div", ""), text = el("div", "");
  var title = row.taskId ? el("button", "link", row.title || row.key) : el("b", "", row.title || row.key);
  if (row.taskId) title.addEventListener("click", function () { openPanel(row.taskId); });
  text.appendChild(title);
  var what = [t("ui.next.manage.act." + selection.action), manageWord(row.kind), row.agentId ? agentName(row.agentId) : ""];
  text.appendChild(el("div", "why", what.filter(Boolean).join(" · ")));
  if (row.scope) text.appendChild(el("div", "why", manageWord(row.scope)));
  var state = result ? t("ui.next.manage.result." + result.state) : t("ui.next.manage.op.noResult");
  text.appendChild(el("div", "", state));
  if (result && result.detail) text.appendChild(el("div", "why", manageWord(result.detail)));
  (row.unknown || []).forEach(function (line) { text.appendChild(el("div", "why", manageWord(line))); });
  item.appendChild(text);
  return item;
}

function manageOperation() {
  var open = manage.operation, box = el("div", "needbox"), acts = el("div", "acts"), close = el("button", "act", t("ui.next.manage.op.close"));
  box.setAttribute("role", "region");
  box.appendChild(el("b", "", t("ui.next.manage.op.title")));
  close.addEventListener("click", function () { manage.operation = null; render(); });
  if (open.error) box.appendChild(el("div", "why", open.error));
  else if (!open.data) box.appendChild(el("div", "why", t("ui.next.auto.reading")));
  else {
    var data = open.data, results = data.results || [], selections = data.selections || [];
    box.appendChild(el("div", "why", t("ui.next.manage.op.when", { by: manageOperationBy(data.by), when: new Date(data.at).toLocaleString() })));
    var unfinished = results.filter(function (result) { return result.state !== "confirmed"; }).length;
    box.appendChild(el("div", "", unfinished ? t("ui.next.manage.op.unfinished", { n: unfinished, total: selections.length })
      : t("ui.next.manage.op.done", { total: selections.length })));
    selections.forEach(function (selection) {
      var key = selection.row && selection.row.key;
      box.appendChild(manageOperationItem(selection, results.filter(function (result) { return result.key === key; })[0]));
    });
  }
  acts.appendChild(close); box.appendChild(acts);
  return box;
}
`;
