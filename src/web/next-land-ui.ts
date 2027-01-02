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
/** Whether pressing an item lands on a message (a question, a turn, a message of the person's), not only on its conversation. */
function landsOnMessage(item) { return !!(item.at && (item.at.question || item.at.turn || item.at.message)); }

/** The item under "Needs you" that lands on a message for this work, if any: what the pill and its card are about. */
function landingFor(ref) {
  return next.mine.filter(function (item) { return item.ref === ref && landsOnMessage(item); })[0] || null;
}

/**
 * Whose conversation an item under "Needs you" is in (INV-2871): the agent its work is with, else the one that asked or holds
 * it, and the topic it was put in. The pill's count and what the sidebar opens read it, so an item is on both or on neither.
 */
function itemRow(item) { return isTask(item.ref) ? taskRows().filter(function (row) { return row.id === item.ref; })[0] || null : null; }
function itemAgent(item) {
  var row = itemRow(item);
  return (row && row.assigneeId) || item.agentId || (item.at && item.at.agentId) || (item.answer && item.answer.agentId) || "";
}
function itemConversation(item) {
  var row = itemRow(item);
  return (row && row.conversation) || (item.at || item.answer || item.holds || {}).conversation || "main";
}

/** What an item is called as an entry of the pill when nothing else stands for it. */
function itemEntryId(item) { return "need:" + item.kind + ":" + item.ref + (item.at && item.at.question ? ":" + item.at.question : ""); }

/**
 * The entry among a pill's that stands for an item: the work it is about, or waits on through a question asked in its
 * conversation (INV-2750); the card that holds it, a secret's by the requests it asks for; or its own. An item is one entry.
 */
function entryFor(entries, item) {
  return entries.filter(function (entry) {
    var ids = (entry.node && entry.node.dataset && entry.node.dataset.ids) || "";
    return entry.id === item.ref || entry.id === itemEntryId(item) || (item.tasks || []).indexOf(entry.id) >= 0 || (ids !== "" && ids.split(",").indexOf(item.ref) >= 0);
  })[0] || null;
}

/** Opens an item's conversation on its message; a question no longer waiting still opens its conversation, and says so. */
function landOn(item) {
  var at = item.at || {}, conversation = at.conversation || "main";
  // A routine's own conversation is no topic of the main one: it is read on the right, and what waits there is answered there (INV-3382).
  if (besideOwn(conversation)) {
    if (at.question && !questionWaits(at.question, at.agentId, conversation, true)) { failed(new Error(t("ui.next.done.gone"))); readAgain(["attention", "state"]); }
    openSession(at.agentId, conversation, at.question ? { question: at.question } : {}); return;
  }
  var gone = !!at.question && !questionWaits(at.question, at.agentId, conversation, true), mark = !gone && !!(at.question || at.turn || at.message);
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
  if (gone) { failed(new Error(t("ui.next.done.gone"))); readAgain(["attention", "state"]); }
}

/** What the transcript read is centred on, as its query. */
function anchorQuery() {
  var anchor = chat.anchor;
  if (!anchor) return "";
  if (anchor.originalIndex !== undefined) return "&originalIndex=" + encodeURIComponent(anchor.originalIndex);
  return anchor.question ? "&questionId=" + encodeURIComponent(anchor.question) : anchor.turn ? "&turn=" + encodeURIComponent(anchor.turn) : "&message=" + encodeURIComponent(anchor.message);
}

/**
 * What the bottom of the view keeps clear for the button that floats over it, "latest messages" (next-page-ui.ts \`.jump-btn\`: 8px
 * up, about 31px tall), at the left of the thread, where the button under a message is. A button under it, not clear of it, is one
 * a press lands on the wrong button of (INV-2871).
 */
var LAND_CLEAR = 56;

/**
 * A landed message taller than the view cannot be centred and keep the way to its card in sight (INV-2871): its middle was all a
 * person saw, and the button under it was a screen away. Where the end of it, with the row of buttons after it, fell out of the
 * view or under the button that floats over it, that end is shown, clear of it: it is where the agent asks, and the rest is a
 * scroll up.
 */
function showEnd(view, target) {
  var after = target.nextElementSibling, tail = after && after.classList && after.classList.contains("land-acts") ? after : target;
  if (typeof tail.getBoundingClientRect !== "function" || typeof view.getBoundingClientRect !== "function") return;
  if (tail.getBoundingClientRect().bottom <= view.getBoundingClientRect().bottom - LAND_CLEAR) return;
  var kept = tail.style ? tail.style.scrollMarginBottom : "";
  if (tail.style) tail.style.scrollMarginBottom = LAND_CLEAR + "px";
  tail.scrollIntoView({ block: "end" });
  if (tail.style) tail.style.scrollMarginBottom = kept;
}

/**
 * Brings the landed message into the middle of the view, once. A question that stopped waiting is let go; one not
 * drawn yet (a topic still opening) is tried again on the next draw. A message the read did not hold is let go, and
 * its card opens by itself, so the press is never for nothing.
 */
function focusAnchor(view) {
  var anchor = chat.anchor;
  if (!anchor) return false;
  if (anchor.question && !questionWaits(anchor.question, chat.agentId, chat.focus || chat.conversation, true)) { chat.anchor = null; readAgain(["attention"]); return false; }
  var target = Array.prototype.filter.call(view.querySelectorAll(anchor.question ? "[data-question-id]" : "[data-anchored]"), function (node) {
    return !anchor.question || node.dataset.questionId === anchor.question;
  })[0];
  if (!target) {
    if (anchor.originalIndex !== undefined && (chat.focus ? chat.topics[chat.focus] && chat.topics[chat.focus].entries : chat.anchorRead === anchor)) {
      chat.anchor = null; toast(t("ui.next.archive.missing")); return false;
    }
    if (anchor.question || chat.focus) return false;
    // The read drawn was asked before the press: the one asked with it has not landed, and only that one can say the message is not there (04-F13).
    if (chat.anchorRead !== anchor) return false;
    chat.anchor = null;
    var agent = next.agents[chat.agentId];
    var id = chat.landed; // opened after this draw: the card's own draw is another
    if (id && agent && dockEntries(agent).some(function (entry) { return entry.id === id; })) setTimeout(function () { openFocusNeed(id); }, 0);
    return false;
  }
  if (typeof target.scrollIntoView === "function") {
    target.scrollIntoView({ block: "center" });
    showEnd(view, target);
    next.scrollTop = view.scrollTop; if (typeof chatStay === "function") chatStay();
    if (typeof syncChatScrollMode === "function") syncChatScrollMode(view, "reading");
    else next.atEnd = false;
    if (typeof view.dispatchEvent === "function") view.dispatchEvent(new Event("scroll"));
  }
  if (anchor.question) { chat.markQuestion = anchor.question; if (target.classList) target.classList.add("landed"); }
  chat.anchor = null;
  return true;
}

/**
 * What a message of the thread is known by on the page (04-F7): the person's message by its id; the agent's by its turn,
 * the time it was written and its words. Never its place in the list read: a read that reaches further back puts every message at
 * another place, and the reading position, the jump back and "your requests" landed on another message.
 */
function entryKey(entry) {
  if (entry.messageId) return "m:" + entry.messageId;
  // The agent's words are final in the record: what they say tells two of one turn, or of one moment, apart.
  var text = String(entry.text || ""), sum = 0;
  for (var i = 0; i < text.length; i++) sum = (sum * 31 + text.charCodeAt(i)) % 2147483647;
  return (entry.turnId ? "t:" + entry.turnId : "r:" + (entry.role || "")) + ":" + (entry.at || "") + ":" + sum.toString(36);
}
/** A message as drawn in the thread: what it is known by, its turn, and — the one a press landed on — marked, with the way to its card. */
function drawnSaid(entry, previous) {
  var said = bubble(entry);
  if (previous && entry.role === "assistant") {
    var before = new Date(previous.messageAt ?? previous.at), now = new Date(entry.messageAt ?? entry.at);
    if (Math.abs(now - before) <= 30 * 60000 && now.toDateString() === before.toDateString()) said.dataset.grouped = "1";
  }
  said.dataset.entryKey = entryKey(entry);
  if (entry.turnId) said.dataset.turn = entry.turnId;
  if (entry.finishing) said.dataset.finishing = "1";
  if (!entry.anchored) return said;
  said.dataset.anchored = "1"; said.className += " landed";
  var act = landedAct();
  if (!act) return said;
  var both = document.createDocumentFragment();
  both.appendChild(said); both.appendChild(act);
  return both;
}

/**
 * One reply to the person is closed: what the agent said since they last spoke, however many turns wrote it (INV-4030).
 * Its last part keeps its actions in view and its Copy takes all of it, in the order said. A part before it still copies
 * itself on hover, and says so. Given the messages drawn, each with its entry: one drawn without actions is no part of it.
 */
function replyClose(parts) {
  var nl = String.fromCharCode(10);
  var said = parts.filter(function (part) { return part.node && typeof part.node.querySelector === "function" && part.node.querySelector(".msg-tools [data-copy]"); });
  if (!said.length) return;
  var last = said[said.length - 1].node;
  last.dataset.replyEnd = "1";
  last.replyText = said.map(function (part) { return String(part.entry.text || "").trim(); }).filter(Boolean).join(nl + nl);
  said.slice(0, -1).forEach(function (part) { part.node.querySelector(".msg-tools [data-copy]").textContent = t("ui.next.msg.copyPart"); });
}

/** Beside the landed message: its card, while it still waits here; else the work it is about. */
function landedAct() {
  var id = chat.landed, agent = next.agents[chat.agentId];
  if (!id || !agent) return null;
  var waits = dockEntries(agent).some(function (entry) { return entry.id === id; });
  if (!waits && !taskRows().some(function (row) { return row.id === id; })) return null;
  var row = el("div", "land-acts"), go = el("button", "act", t(waits ? "ui.next.land.answer" : "ui.next.land.open"));
  go.type = "button"; go.classList.add("land-open");
  go.addEventListener("click", function () { if (waits) openFocusNeed(id); else openPanel(id); });
  row.appendChild(go);
  // Work the list still reminds of can be ended here too, not only opened (INV-3415). What waits as a card is answered on the card.
  var reminds = next.mine.concat(next.unread).some(function (item) { return item.ref === id && !item.requesterSignInRequired && (item.kind === "reauthorize" || item.kind === "waiting" || item.kind === "nudged"); });
  if (reminds) row.appendChild(markDoneButton(id, function () { row.remove(); }));
  return row;
}

/** The pill: lands on the message of the item it shows; one about no message (a secret, a consent, a routine not running) opens its card. */
function pressNeedPill(shown) {
  var entry = shown.entry, row = entry && entry.row, listed = entry && entry.item;
  var item = row ? landingFor(row.id) : listed && landsOnMessage(listed) ? listed : null;
  if (item) landOn(item); else openFocusNeed();
}

/** Where an item that is not about a message is resolved, with the words for its button (INV-2739); null where there is no such place. */
function placeOf(item) {
  var place = item.place;
  if (!place) return null;
  // A sandbox to update is the installation's: in an organisation the console has it, not the Admin's own Settings.
  var tab = place.pane === "boxes" && typeof inOrganisationApp === "function" && inOrganisationApp() ? "environment" : undefined;
  if (place.view === "settings") return { go: function () { openSettingsPane(place.pane, tab); }, label: t("ui.next.inbox.go", { place: t("ui.pane." + place.pane) }) };
  if (place.view === "auto") return { go: function () { auto.open = place.routine; auto.targetBox = place.boxId; auto.kind = ""; auto.runs = null; navigateView("auto"); }, label: t("ui.next.inbox.go", { place: t("ui.next.nav.auto") }) };
  if (place.view === "system") return canOperateInstallation() ? { go: function () { navigateView("system"); }, label: t("ui.next.inbox.go", { place: t("ui.next.side.system") }) } : null;
  if (place.view === "chat") return next.agents[place.agentId] ? { go: function () { openChat(place.agentId); }, label: t("ui.next.inbox.go", { place: agentName(place.agentId) }) } : null;
  if (place.view === "report") return { go: function () { window.open("/verification/" + encodeURIComponent(place.id), "_blank", "noopener"); }, label: t("ui.next.inbox.go", { place: t("ui.next.land.report") }) };
  return null;
}

/** One press for an item, wherever it is listed: its message, else its place. False where it has neither. */
function goToItem(item) {
  if (item.at) { landOn(item); return true; }
  // An item settled on its own row (a routine's notice, a duty) has one place: that row of the inbox, whoever presses it and
  // however far the page has loaded (INV-3239). Its place opened the system page for an admin and a bare chat for anyone else.
  if (item.resolution || item.duty) { showInboxRow(item); return true; }
  var place = inboxPlace(item);
  if (place) { place.go(); return true; }
  return false;
}

/** What names an item's row in the inbox: its kind and what it is about. */
function inboxRowKey(item) { return (item.kind || "") + ":" + (item.ref || ""); }

/** Opens the inbox on an item's own row and marks it, so the press shows the thing pressed. */
function showInboxRow(item) {
  next.inboxFocus = inboxRowKey(item);
  next.inboxFocusFresh = true;
  navigateView("inbox");
}

function sendQuestionAnswer(item, text, controls, onSent) {
  var answer = String(text || "").trim();
  if (!answer || !item.answer || !item.answer.questionId) return;
  var key = "sending:" + item.answer.questionId;
  if (store.ui.forms[key]) return;
  store.ui.forms[key] = true;
  controls.forEach(function (control) { control.disabled = true; });
  postJson("/api/prompt", { agent: item.answer.agentId, conversation: item.answer.conversation, questionId: item.answer.questionId, text: answer }).then(function () {
    delete store.ui.forms[key];
    onSent();
    readAgain(["attention", "state"]);
    var conversation = item.answer.conversation || "main";
    if (chat.agentId === item.answer.agentId) {
      if (chat.anchor && chat.anchor.question === item.answer.questionId) chat.anchor = null;
      if (chat.topics && chat.topics[conversation]) openTopic(conversation, true);
      if ((chat.focus || chat.conversation || "main") === conversation) {
        chat.tail = 0; chat.loading = ""; chat.loadedFor = ""; chat.entries = [];
        if (next.view === "chat") loadThread();
      }
    }
  }, function (error) {
    delete store.ui.forms[key];
    controls.forEach(function (control) { control.disabled = false; });
    render();
    failed(error);
    if (error && (error.status === 403 || error.status === 409)) readAgain(["attention", "state"]);
  });
}

function editName(node) {
  var label = node.closest("label");
  return node.tagName + ":" + (node.type || "") + ":" + (label ? label.textContent.slice(0, 60) : node.placeholder || node.getAttribute("aria-label") || "");
}
/**
 * Each field of a view with the name its edit is kept under. A field built for one thing carries that thing's id
 * (\`data-edit-key\`: a question's, a draft's, a piece of work's) and is known by it alone, so what was typed for one
 * question is never put in another's box when the list above it changes, and an edit whose thing is gone is dropped
 * (04-F4). Any other field is known by its label and its place among fields with the same label.
 * Part of a page that keeps its own words (\`data-own-state\`: a draft) is told so: only who is in the field, and where, is carried over (INV-3920).
 */
function eachField(view, visit) {
  var seen = {};
  view.querySelectorAll("input, textarea, select").forEach(function (node) {
    var own = false;
    for (var at = node; at; at = at.parentNode) if (at.dataset && at.dataset.ownState) own = true;
    if (node.dataset && node.dataset.editKey) { visit(node, "key:" + node.dataset.editKey, own); return; }
    var name = (own ? "own:" : "") + (own && node.id ? "#" + node.id : editName(node)); seen[name] = (seen[name] || 0) + 1;
    visit(node, name + "#" + seen[name], own);
  });
}
/** A field the person touched is theirs until it is sent or the view changes: in every part of the page that is drawn again under them (keepEdits). */
function editsStart() {
  ["view", "dock", "need-focus", "panel-inner", "screen-body"].map($).forEach(function (root) {
    if (root) ["input", "change"].forEach(function (kind) { root.addEventListener(kind, function (event) { if (event.target && event.target.dataset) event.target.dataset.edited = "1"; }, true); });
  });
}

/** Whether a request that went through sent this field: one named for a thing (data-edit-key) by a request that names the same thing, any other by every request of the page. */
function editSentBy(editKey, body) {
  if (!editKey) return true;
  if (editKey.startsWith("limit:")) return false; // saveLimit matches the field and value.
  if (editKey.startsWith("scope:")) return !!body && Array.isArray(body.scopes) && body.scopes.some(function (scope) { return editKey.startsWith("scope:" + scope.id + ":"); });
  return [body && body.questionId, body && body.id, body && body.digest].some(function (id) { return !!id && (":" + editKey + ":").indexOf(":" + id + ":") >= 0; });
}

/**
 * A control held down stays in the page until it is let go. The browser makes a click only of a press and a release on the same
 * node, and a redraw puts another there: Allow once was pressed and nothing was sent, without a word (INV-3947). What would have
 * been drawn meanwhile is drawn after: let go, cancelled, out of the window, or a menu of the browser's own opened over it.
 */
function holdPress(event) {
  var at = event.target, held = store.ui.press;
  if (!event.isPrimary || event.button !== 0 || event.ctrlKey || !at || !at.closest) return;
  if (at.closest("select, textarea, input:not([type=checkbox]):not([type=radio])")) return; // a list the browser opens says nothing of the release
  var on = at.closest("button, a[href], summary, label, input, [role=button]");
  if (!on) return;
  var press = { drawing: next.drawn, on: on, again: held ? held.again : [] };
  store.ui.press = press;
  function clicked() { if (store.ui.press === press) store.ui.press = null; } // what the click itself draws is drawn at once
  function release(ended) {
    if (ended.type === "blur" ? ended.target !== window : ended.type !== "contextmenu" && ended.pointerId !== event.pointerId) return; // a field left for this button blurs too
    ["pointerup", "pointercancel", "contextmenu", "blur"].forEach(function (kind) { window.removeEventListener(kind, release, true); });
    // Let the browser dispatch its normal click, including cancellation when released off the button.
    setTimeout(function () {
      window.removeEventListener("click", clicked, true); clicked();
      press.again.splice(0).forEach(function (draw) { draw(); });
    }, 0);
  }
  ["pointerup", "pointercancel", "contextmenu", "blur"].forEach(function (kind) { window.addEventListener(kind, release, true); });
  window.addEventListener("click", clicked, true);
}
/** Whether a control is held down in the part of the page about to be drawn again (everywhere, when none is named): then it is drawn when the press is over. */
function pressHolds(draw, root) {
  var press = store.ui.press;
  if (!press || (root && !root.contains(press.on))) return false;
  if (press.again.indexOf(draw) < 0) press.again.push(draw);
  return true;
}

function questionAnswerForm(item, onSent) {
  var form = el("div", "question-answer"), input = el("textarea"), send = el("button", "act-primary", t("ui.next.act.send"));
  input.placeholder = t("ui.next.teach.answerPlaceholder"); input.setAttribute("aria-label", input.placeholder);
  if (item.answer && item.answer.questionId) {
    input.dataset.editKey = "question:" + item.answer.questionId;
    input.disabled = send.disabled = !!store.ui.forms["sending:" + item.answer.questionId];
  }
  send.type = "button";
  send.addEventListener("click", function () {
    if (!input.value.trim()) { toast(t("ui.next.teach.answerFirst")); input.focus(); return; }
    sendQuestionAnswer(item, input.value, [input, send], onSent);
  });
  form.appendChild(input); form.appendChild(send);
  return form;
}
`;
