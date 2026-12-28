/**
 * The page's side of its store (INV-2853, page-store.ts): the one store, and the few functions through which the
 * conversation reads it and changes who is being talked to. Part of the conversation's script (next-chat-ui.ts), so
 * whatever runs the conversation has the store with it.
 */
import { NEXT_SESSION_JS } from "./next-session-ui.ts";
import { PAGE_STORE_JS } from "./page-store.ts";

export const NEXT_STORE_JS = `
${PAGE_STORE_JS}
/**
 * Who is here, what waits on the person and the cards are the store's (INV-2853): the page's old names for them read
 * the store and nothing can write them, so no script keeps a copy that the store's rules do not reach.
 */
function storeShowsLists(next) {
  Object.defineProperty(next, "agents", { get: function () { return store.agents; }, enumerable: true });
  Object.defineProperty(next, "mine", { get: function () { return store.attention.mine; }, enumerable: true });
  Object.defineProperty(next, "noticeHistory", { get: function () { return store.attention.history; }, enumerable: true });
  Object.defineProperty(next, "unread", { get: function () { return store.attention.unread; }, enumerable: true });
  Object.defineProperty(next, "readOnly", { get: function () { return store.attention.readOnly; }, enumerable: true });
  return next;
}
function storeShowsCards(cards) {
  ["approvals", "secrets", "handovers"].forEach(function (kind) { Object.defineProperty(cards, kind, { get: function () { return store.cards[kind]; }, enumerable: true }); });
  return cards;
}
/**
 * After the person did something (INV-2853): the lists that action changes are read again, and the work it changed by
 * its id; nothing else. Each list is read once however many presses ask, and never two reads of one at a time.
 */
function readAgain(lists, taskId) {
  if (taskId) taskRowsSoon(taskId);
  (lists || []).forEach(function (name) { if (name === "cards") loadCards(); else sliceSoon(name); });
}
/** Looking for a piece of work by its words: the server searches every record, ended and answered ones too. */
function findWork(text) {
  if (text !== next.search && panel.taskId) closePanel();
  if (text !== next.search) next.found = null;
  next.search = text;
  refreshWorkSearch(250);
}
function refreshWorkSearch(delay) {
  var text = next.search, request = next.searchRequest = (next.searchRequest || 0) + 1;
  next.searchFailed = false;
  clearTimeout(next.searchTimer);
  if (!text) { next.found = null; render(); return; }
  next.searchTimer = setTimeout(function () {
    function current() { return next.search === text && next.searchRequest === request; }
    getJson("/api/tasks/list?limit=50&search=" + encodeURIComponent(text)).then(function (got) {
      if (current()) { next.found = got.tasks || []; render(); }
    }, function (error) {
      if (current()) { next.found = null; next.searchFailed = true; render(); failed(error); }
    });
  }, delay);
}

/** The work, in the list's order: what the store holds (page-store.ts, INV-2853). Views read this and keep no list of their own. */
function taskRows() { return storeTaskRows(store); }

function taskListInstalled() {
  comeBackWhenDue(); taskRowsSoon();
  if (next.search) refreshWorkSearch(0);
  // A full list can settle dirty ids before their individual reads arrive.
  // Reconcile its open detail too, including after a gap in the stream.
  if (panel.taskId) panelChanged(panel.taskId);
}

// A write names the edited task only. Its status also appears on downstream rows,
// and adding/removing a dependency changes the upstream task's reverse links.
// Compare only accepted rows. Re-read the affected projections through the usual
// cursor checks, without copying fields across tasks or following links off page.
function reconcileTaskLinks(ids) {
  var tasks = store.tasks, changed = ids.map(function (id) { return tasks.rows[id]; }).filter(Boolean);
  function differs(row) {
    return changed.some(function (other) {
      if (other.id === row.id) return false;
      var waits = (row.blockers || []).find(function (link) { return link.id === other.id; });
      if (waits && waits.status !== other.status) return true;
      var held = (row.blocks || []).includes(other.id);
      var holds = other.status !== "done" && other.status !== "dropped" &&
        (other.blockers || []).some(function (link) { return link.id === row.id; });
      return held !== holds;
    });
  }
  taskRows().forEach(function (row) {
    if (!ids.includes(row.id) && differs(row)) storeTaskAsk(store, row.id);
  });
  if (panel.taskId && (!panel.task || differs(panel.task))) panelChanged(panel.taskId);
}
/**
 * The rows events named are read by id (INV-2853): once for a burst of events, one read at a time, and what is named
 * while a read is out is read when it lands. A row is drawn from the store, so a read answered late cannot put an older
 * row over a newer one, and nothing asks for the whole list because one piece of work moved.
 */
function taskRowsSoon(written) {
  var slice = storeRead(store, "taskRows");
  // A receipt needs a read started after this write, even if an older read
  // settles the same dirty id before its stream event arrives.
  if (written) (slice.writes ||= new Set()).add(written);
  if (slice.loading) { slice.again = true; return; }
  if (slice.writes?.size) { clearTimeout(slice.timer); read(); }
  else if (slice.timer === undefined && storeTasksDirty(store).length) slice.timer = setTimeout(read, 400);
  function read() {
    delete slice.timer;
    var pending = Array.from(slice.writes || []);
    var ids = Array.from(new Set(pending.concat(storeTasksDirty(store)))).slice(0, 100), more = false;
    ids.forEach(function (id) {
      if (slice.writes?.delete(id)) storeTaskAsk(store, id);
    });
    if (!ids.length) return;
    slice.loading = true;
    getJson("/api/tasks/list?records=user&limit=100&ids=" + encodeURIComponent(ids.join(","))).then(function (got) {
      if (storeInstallTaskRows(store, got, ids) !== "installed") return; // of another life of the host, or from before a gap: the read of everything that follows settles it
      reconcileTaskLinks(ids);
      more = true; comeBackWhenDue(); render();
      if (next.search) refreshWorkSearch(0);
      if (next.records === "system" && next.view === "work") loadSystemWork(); // what was stopped from its panel leaves this list too
    }, failed).finally(function () {
      slice.loading = false;
      if (slice.again || more || slice.writes?.size) { slice.again = false; taskRowsSoon(); }
    });
  }
}
/** Whether the agent has a turn in flight, in any of its conversations: the store's answer, which is the server's (page-store.ts, INV-2853). */
function agentRunning(agent) { return !!agent && storeAgentRunning(store, agent.id); }
/**
 * The one place what the middle of the page shows changes (INV-2853): the agent, and its main conversation or, where one is
 * opened by name, a topic of it (next-session-ui.ts). What was the last one's goes with it — its words under
 * way, its thread, plan and cards, what a press landed on, the read in flight for it — so nothing of one agent is
 * drawn, or acted on, as another's. True when it changed.
 */
function setChatTarget(agentId, conversation) {
  conversation = conversation || "main";
  if (agentId === chat.agentId && conversation === chat.conversation) return false;
  chat.live = null; chat.forks = []; chat.loadedFor = ""; chat.loading = ""; chat.readFailed = ""; chat.entries = []; chat.unread = []; chat.conversation = conversation; chat.plan = null; chat.liveSurfaces = {};
  chat.landed = ""; chat.markQuestion = ""; // what a press on "Needs you" landed on was that agent's (next-land-ui.ts)
  if (typeof need !== "undefined") { need.focusOpen = false; need.replying = ""; } // a card to reply on was the last page's: the box is this page's
  if (typeof clearChatJump === "function") clearChatJump();
  if (agentId) chat.missingAgent = false;
  if (typeof member !== "undefined" && member.id && member.id !== agentId && !$("member").hidden) closeMember();
  chat.agentId = agentId; chat.request++;
  return true;
}
/**
 * Whether drawing the conversation should start a read of it: it is not loaded, none is out, and the last one did not
 * fail. A read that failed is a state the page shows (readFailedBlock), not something every redraw tries again (04-F18).
 */
function chatNeedsRead() {
  return !!chat.agentId && chat.loading !== chat.agentId && chat.loadedFor !== chat.agentId && chat.readFailed !== chatTarget();
}
/** What stands where the conversation would be when it could not be read: that it could not, and the way to ask again. */
function readFailedBlock() {
  if (chat.readFailed !== chatTarget() || chat.loadedFor === chat.agentId) return null;
  var box = el("div", "empty"), again = el("button", "act", t("ui.next.act.retry"));
  again.type = "button";
  again.addEventListener("click", function () { loadThread(); });
  box.appendChild(el("span", "", t("ui.next.chat.readFailed"))); box.appendChild(again);
  return box;
}
/** Whether the person asked to stop the turn shown here: the store's, so no read of the thread can un-press it or leave it pressed (04-F9). */
function chatStopping() { return !!chat.live && storeStopping(store, chat.agentId, chat.conversation); }
/**
 * The mark on a message no turn could be started on (INV-2853): on the message itself, as a reply that did not reach its
 * chat is marked on its own bubble (undeliveredMark), with the reason, until a turn does start in its conversation.
 * Null for every other message, and for one that is not drawn there is nothing to mark.
 */
function notStartedMark(entry, conversation) {
  var agent = next.agents[chat.agentId], ids = (entry.causedBy || []).concat(entry.messageId ? [entry.messageId] : []);
  var stall = agent && entry.role === "user" && storeNotStarted(store, agent.id, conversation, ids);
  if (!stall) return null;
  var line = el("div", "msg-unsent", t("ui.next.chat.notStarted", { name: agent.name, error: stall.error }));
  if (line.dataset) line.dataset.state = "not-started";
  if (line.setAttribute) line.setAttribute("role", "status");
  return line;
}
${NEXT_SESSION_JS}`;
