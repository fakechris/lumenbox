/**
 * Pressing something under "Needs you" lands on the message it is about (INV-2739, docs/121 §4).
 *
 * An item carries where it is (host/attention.ts `ItemAnchor`): its conversation and, where the record has one, the
 * message — an AskUser question by its id, the turn that asked or delivered, the person's message that opened the work.
 * The pill in the conversation, the sidebar and the inbox all go through `landOn`: the conversation opens, the server
 * centres its read on the message even when it is older than what is loaded (request-thread.ts `anchorAt`), and the
 * page scrolls to it and marks it. The card that answers it opens from beside the message, or by itself where no
 * message is held. An item that is not about a message goes to the place that resolves it (`ItemPlace`).
 */
export const NEXT_LAND_CSS = `
.thread .landed { outline: 2px solid var(--warn); outline-offset: 3px; }
.thread .msg.landed, .thread .msg-me.landed { background: var(--warn-soft); }
.land-acts { display: flex; align-self: flex-start; margin: -2px 0 4px; }
`;

export const NEXT_LAND_JS = `
/** The item under "Needs you" that lands on a message for this work, if any: what the pill and its card are about. */
function landingFor(ref) {
  return next.mine.filter(function (item) { return item.ref === ref && item.at && (item.at.question || item.at.turn || item.at.message); })[0] || null;
}

/** Opens an item's conversation on its message; a question no longer waiting still opens its conversation, and says so. */
function landOn(item) {
  var at = item.at || {}, conversation = at.conversation || "main";
  var gone = !!at.question && !questionWaits(at.question, at.agentId, conversation), mark = !gone && !!(at.question || at.turn || at.message);
  chat.anchor = mark ? (at.question ? { question: at.question } : at.turn ? { turn: at.turn } : { message: at.message }) : null;
  chat.tail = 0; chat.loading = ""; chat.loadedFor = ""; chat.entries = [];
  if (conversation === "main") { chat.focus = ""; chat.focusAsked = ""; }
  else { chat.focus = conversation; chat.focusAsked = ""; }
  if (typeof need !== "undefined") need.focusOpen = false;
  openChat(at.agentId);
  // Set after openChat, which forgets another agent's: what the landed message is about, for the way to its card.
  chat.landed = mark && !at.question && isTask(item.ref) ? item.ref : ""; chat.markQuestion = "";
  if (conversation !== "main") showConversation(at.agentId, conversation);
  else render();
  if (gone) { failed(new Error(t("ui.next.done.gone"))); refreshSoon(); }
}

/** What the transcript read is centred on, as its query. */
function anchorQuery() {
  var anchor = chat.anchor;
  if (!anchor) return "";
  return anchor.question ? "&questionId=" + encodeURIComponent(anchor.question) : anchor.turn ? "&turn=" + encodeURIComponent(anchor.turn) : "&message=" + encodeURIComponent(anchor.message);
}

/**
 * Brings the landed message into the middle of the view, once. A question that stopped waiting is let go; one not
 * drawn yet (a topic still opening) is tried again on the next draw. A message the read did not hold is let go, and
 * its card opens by itself, so the press is never for nothing.
 */
function focusAnchor(view) {
  var anchor = chat.anchor;
  if (!anchor) return false;
  if (anchor.question && !questionWaits(anchor.question, chat.agentId, chat.focus || chat.conversation)) { chat.anchor = null; refreshSoon(); return false; }
  var target = Array.prototype.filter.call(view.querySelectorAll(anchor.question ? "[data-question-id]" : "[data-anchored]"), function (node) {
    return !anchor.question || node.dataset.questionId === anchor.question;
  })[0];
  if (!target) {
    if (anchor.question || chat.focus) return false;
    chat.anchor = null;
    var agent = next.agents[chat.agentId];
    var id = chat.landed; // opened after this draw: the card's own draw is another
    if (id && agent && dockEntries(agent).some(function (entry) { return entry.id === id; })) setTimeout(function () { openFocusNeed(id); }, 0);
    return false;
  }
  if (typeof target.scrollIntoView === "function") {
    target.scrollIntoView({ block: "center" });
    next.scrollTop = view.scrollTop; next.atEnd = false; chat.jump = false;
    // Said as a scroll even where none was needed (it already stood there): else what keeps the end in view (dockStart) still
    // thinks the end is being read, from before the thread was drawn again, and takes the view away on its next resize.
    if (typeof view.dispatchEvent === "function") view.dispatchEvent(new Event("scroll"));
  }
  if (anchor.question) { chat.markQuestion = anchor.question; if (target.classList) target.classList.add("landed"); }
  chat.anchor = null;
  return true;
}

/** A message as drawn in the thread: its place in the read, its turn, and — the one a press landed on — marked, with the way to its card. */
function drawnSaid(entry, index) {
  var said = bubble(entry);
  said.dataset.entry = index;
  if (entry.turnId) said.dataset.turn = entry.turnId;
  if (!entry.anchored) return said;
  said.dataset.anchored = "1"; said.className += " landed";
  var act = landedAct();
  if (!act) return said;
  var both = document.createDocumentFragment();
  both.appendChild(said); both.appendChild(act);
  return both;
}

/** Beside the landed message: its card, while it still waits here; else the work it is about. */
function landedAct() {
  var id = chat.landed, agent = next.agents[chat.agentId];
  if (!id || !agent) return null;
  var waits = dockEntries(agent).some(function (entry) { return entry.id === id; });
  if (!waits && !next.rows.some(function (row) { return row.id === id; })) return null;
  var row = el("div", "land-acts"), go = el("button", "act", t(waits ? "ui.next.land.answer" : "ui.next.land.open"));
  go.type = "button"; go.classList.add("land-open");
  go.addEventListener("click", function () { if (waits) openFocusNeed(id); else openPanel(id); });
  row.appendChild(go);
  return row;
}

/** The pill: lands on the message of the item it shows; one about no message (a secret, a consent held here) opens its card. */
function pressNeedPill(shown) {
  var row = shown.entry && shown.entry.row, item = row ? landingFor(row.id) : null;
  if (item) landOn(item); else openFocusNeed();
}

/** Where an item that is not about a message is resolved, with the words for its button (INV-2739); null where there is no such place. */
function placeOf(item) {
  var place = item.place;
  if (!place) return null;
  if (place.view === "settings") return { go: function () { openSettingsPane(place.pane); }, label: t("ui.next.inbox.go", { place: t("ui.pane." + place.pane) }) };
  if (place.view === "auto") return { go: function () { auto.open = place.routine; auto.runs = null; navigateView("auto"); }, label: t("ui.next.inbox.go", { place: t("ui.next.nav.auto") }) };
  if (place.view === "system") return canOperateInstallation() ? { go: function () { navigateView("system"); }, label: t("ui.next.inbox.go", { place: t("ui.next.side.system") }) } : null;
  if (place.view === "chat") return next.agents[place.agentId] ? { go: function () { openChat(place.agentId); }, label: t("ui.next.inbox.go", { place: agentName(place.agentId) }) } : null;
  if (place.view === "report") return { go: function () { window.open("/verification/" + encodeURIComponent(place.id), "_blank", "noopener"); }, label: t("ui.next.inbox.go", { place: t("ui.next.land.report") }) };
  return null;
}

/** One press for an item, wherever it is listed: its message, else its place. False where it has neither. */
function goToItem(item) {
  if (item.at) { landOn(item); return true; }
  var place = inboxPlace(item);
  if (place) { place.go(); return true; }
  return false;
}
`;
