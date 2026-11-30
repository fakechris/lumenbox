/**
 * Everything one agent waits on the person for, as one entry at the end of its conversation (INV-1923, INV-2383).
 *
 * Each thing that waited was its own card in the conversation: three requests and a result were four
 * cards, a screen and a half of them. A person answers one thing at a time. So what waits is one entry:
 * one card, "2 of 4" and the way to the next, redrawn in place as the work moves. It stands where what
 * an agent asks you stands in any chat: the newest thing, directly above the box you type in. It is
 * outside what scrolls, so it is always on screen and covers no message; it was once docked at the
 * top, the question there and the agent's last words at the foot, the whole history between them.
 * The inbox across agents is still there, and is still the second way in.
 *
 * The box below is the conversation, always: what is typed there is the person's message, a bubble in the
 * thread (INV-2379). A card is answered on the card — its buttons, or Reply, which marks the box "replying
 * to: …" until it is sent, × or Esc — as a quoted reply is in any chat product. What is sent that way is
 * written on that work (person-word.ts), and shown in the thread as the person's words quoting the work.
 *
 * Once answered, a card is one line where it was answered — what was decided, by whom, when — and the
 * work's panel behind it holds everything the card said. Work the host ended with nobody's word has
 * its line too.
 */
export const NEXT_DOCK_JS = `
/** How long a settled card's line stays in the conversation: after a day it is history, and the work view has it. */
var RECEIPT_KEEP = 86400000;

/** Whether a row still asks something of the person here: a result to look at, or a request nobody has answered. */
function waitsHere(row) {
  if (row.assigneeId !== chat.agentId || (row.conversation || "main") !== chat.conversation) return false;
  return waitsOnPerson(row); // next-line-ui.ts: answered is the agent's move now
}

/** What this agent waits on the person for in this conversation, longest-waiting first: its work, then what it holds for a consent or a secret. */
function dockEntries(agent) {
  var rows = next.rows.filter(waitsHere).sort(function (a, b) { return String(a.updatedAt).localeCompare(String(b.updatedAt)); });
  return rows.map(function (row) { return { id: row.id, row: row }; }).concat(pendingCards(agent).map(function (node, index) { return { id: "held-" + index, node: node }; }));
}

/** The entry being shown: the one the person paged to while it still waits, else the first. */
function dockShown(agent) {
  var entries = dockEntries(agent), at = 0;
  entries.forEach(function (entry, index) { if (entry.id === need.page[agent.id]) at = index; });
  return { entries: entries, at: at, entry: entries[at] };
}

/** The one entry at the end of the conversation, or null when nothing waits. */
function needDock(agent) {
  var shown = dockShown(agent), total = shown.entries.length;
  if (!shown.entry) return null;
  var dock = el("div", "needdock"), entry = shown.entry;
  dock.dataset.dock = entry.id;
  if (total > 1) {
    // How many wait, and the way to the next said as a button: two small arrows were missed, and what they hid was too. The count is
    // said once, beside it (INV-2398): "Next (2/2)" next to "1 of 2" was two numbers to reconcile.
    var pager = el("div", "pager"), back = el("button", "act", "‹"), on = el("button", "act", t("ui.next.need.next") + " ›");
    var turn = function (by) { need.page[agent.id] = shown.entries[(shown.at + by + total) % total].id; need.replying = ""; render(); };
    back.setAttribute("aria-label", t("ui.next.need.previous"));
    back.addEventListener("click", function () { turn(-1); }); on.addEventListener("click", function () { turn(1); });
    pager.appendChild(el("span", "", t("ui.next.need.page", { n: shown.at + 1, m: total })));
    pager.appendChild(back); pager.appendChild(on); dock.appendChild(pager);
  }
  dock.appendChild(entry.node || (nextNeedOf(entry.row) === "delivery" ? resultCard(entry.row) : needCard(entry.row)));
  return dock;
}

/**
 * The entry stands between the conversation and the box you type in, outside what scrolls: the conversation ends above it, so no
 * message is half under it, and the order a key reaches them is the order they are read in, thread → card → box.
 */
function placeDock(dock) { var bar = $("dock"); bar.replaceChildren(); bar.hidden = !dock; if (dock) bar.appendChild(dock); }

/**
 * Jumping to the newest message and back where the person was reading (INV-2411).
 *
 * Scrolled up into history, one pill sits above the left edge of the composer: "↓ Latest" (or "↓ N new" when
 * messages arrived meanwhile). Pressed, it remembers the message or topic at the top of the view and jumps to
 * the end; at the end, the same pill offers "↑ Back where you were" until the person sends a message, opens
 * another conversation, or scrolls away up the thread on their own.
 */
var chatJump = { saved: null, landed: false, count: -1, unseen: 0 };
var JUMP_SHOW_GAP = 200;

function clearChatJump() { chatJump.saved = null; chatJump.landed = false; chatJump.count = -1; chatJump.unseen = 0; }

function jumpAnchorKey(node) {
  var data = node && node.dataset;
  if (!data) return "";
  if (data.entry !== undefined) return "entry:" + data.entry;
  if (data.topic) return "topic:" + data.topic;
  if (data.consent) return "consent:" + data.consent;
  if (data.receipt) return "receipt:" + data.receipt;
  return "";
}

function captureJumpPlace(view) {
  var saved = { key: chatTarget(), scrollTop: view.scrollTop, anchor: "", offset: 0 };
  var thread = view.querySelector && view.querySelector(".thread");
  if (!thread || !view.getBoundingClientRect) return saved;
  var edge = view.getBoundingClientRect().top, children = thread.children || [];
  for (var i = 0; i < children.length; i++) {
    var child = children[i], key = jumpAnchorKey(child);
    if (!key || !child.getBoundingClientRect) continue;
    var box = child.getBoundingClientRect();
    if (box.bottom > edge + 4) { saved.anchor = key; saved.offset = box.top - edge; break; }
  }
  return saved;
}

function restoreJumpPlace(view, saved) {
  var thread = view.querySelector && view.querySelector(".thread");
  if (saved.anchor && thread && view.getBoundingClientRect) {
    var children = thread.children || [];
    for (var i = 0; i < children.length; i++) {
      var child = children[i];
      if (jumpAnchorKey(child) === saved.anchor && child.getBoundingClientRect) {
        view.scrollTop = Math.max(0, view.scrollTop + (child.getBoundingClientRect().top - view.getBoundingClientRect().top - saved.offset));
        return;
      }
    }
  }
  view.scrollTop = saved.scrollTop;
}

function noteChatJumpEntries(view) {
  var total = (chat.entries || []).length;
  var gap = view ? view.scrollHeight - view.scrollTop - view.clientHeight : 0;
  if (chatJump.count >= 0 && total > chatJump.count && gap >= 80) chatJump.unseen += total - chatJump.count;
  chatJump.count = total;
}

function renderChatJump(view) {
  var bar = $("jump-bar"), btn = $("chat-jump");
  if (!bar || !btn) return;
  view = view || $("view");
  if (next.view !== "chat" || !chat.agentId || chat.loadedFor !== chat.agentId || chat.find || !view) { bar.hidden = true; return; }
  var gap = view.scrollHeight - view.scrollTop - view.clientHeight, atEnd = gap < 80;
  if (atEnd) chatJump.unseen = 0;
  var savedHere = chatJump.saved && chatJump.saved.key === chatTarget();
  // Once the person was at the end with "Back where you were" and then scrolled up on their own, the old return spot is retired.
  if (savedHere && chatJump.landed && gap >= JUMP_SHOW_GAP) { chatJump.saved = null; chatJump.landed = false; savedHere = false; }
  if (atEnd) {
    if (!savedHere) { bar.hidden = true; return; }
    chatJump.landed = true;
    btn.textContent = t("ui.next.chat.jumpBack");
    delete btn.dataset.fresh;
    btn.dataset.mode = "back";
    bar.hidden = false;
    return;
  }
  if (gap < JUMP_SHOW_GAP && chatJump.unseen === 0) { bar.hidden = true; return; }
  btn.textContent = chatJump.unseen > 0 ? tCount("ui.next.chat.jumpNew", chatJump.unseen) : t("ui.next.chat.jumpLatest");
  if (chatJump.unseen > 0) btn.dataset.fresh = "1"; else delete btn.dataset.fresh;
  btn.dataset.mode = "latest";
  bar.hidden = false;
}

function pressChatJump() {
  var view = $("view");
  if (!view || next.view !== "chat" || !chat.agentId) return;
  var gap = view.scrollHeight - view.scrollTop - view.clientHeight;
  if (gap < 80 && chatJump.saved && chatJump.saved.key === chatTarget()) {
    var saved = chatJump.saved;
    chatJump.saved = null; chatJump.landed = false;
    restoreJumpPlace(view, saved);
  } else {
    chatJump.saved = captureJumpPlace(view);
    chatJump.landed = true;
    chatJump.unseen = 0;
    scrollToEnd(view);
  }
  next.scrollTop = view.scrollTop;
  next.atEnd = view.scrollHeight - view.scrollTop - view.clientHeight < 80;
  renderChatJump(view);
}

/**
 * When the entry appears or grows, the conversation above it gets shorter and its end would slip under the entry's edge: a person
 * who was reading the end is kept at the end. A redraw measures that itself (renderView); this is for what changes in between.
 */
function dockStart() {
  var view = $("view"), atEnd = true, jump = $("chat-jump");
  // At the end the browser's scroll anchoring is off (INV-2398): a narrower window reflowed the thread, the browser held an
  // older message in place, its scroll said "not at the end", and the view stopped 100-270 px short. Further up it stays on,
  // so what a person is reading holds still while the window changes.
  var anchor = function () { view.style.overflowAnchor = atEnd ? "none" : ""; };
  var syncJump = function () { if (typeof renderChatJump === "function") renderChatJump(view); };
  view.addEventListener("scroll", function () { atEnd = view.scrollHeight - view.scrollTop - view.clientHeight < 80; anchor(); syncJump(); });
  anchor();
  if (jump && jump.addEventListener && typeof pressChatJump === "function") jump.addEventListener("click", pressChatJump);
  if (window.ResizeObserver) new ResizeObserver(function () { if (atEnd && next.view === "chat") view.scrollTop = view.scrollHeight; syncJump(); }).observe(view);
}

/**
 * The end of the conversation, with no message cut in half at its top edge: what the edge would cut is scrolled out whole, and
 * the room is made under the newest message instead. A message taller than a third of the view is left as it falls.
 */
function scrollToEnd(view) {
  var thread = view.querySelector(".thread");
  view.scrollTop = view.scrollHeight;
  if (!thread) return;
  var edge = view.getBoundingClientRect().top, cut = Array.prototype.filter.call(thread.children, function (node) { var box = node.getBoundingClientRect(); return box.top < edge && box.bottom > edge; })[0];
  var over = cut ? cut.getBoundingClientRect().bottom - edge : 0;
  if (over > 0 && over < view.clientHeight / 3) { thread.style.paddingBottom = Math.ceil(over) + "px"; view.scrollTop = view.scrollHeight; }
}

/** Who settled something, as a person reads it: the agent by name, the host as itself, a person by the door they spoke through. */
function receiptWho(receipt) {
  if (receipt.what === "closed" || receipt.what === "lapsed") return t("ui.next.receipt.host");
  if (next.agents[receipt.by]) return agentName(receipt.by);
  var door = String(receipt.by).split(":")[0].split("-")[0];
  return MSG["ui.next.receipt.door." + door] ? t("ui.next.receipt.door." + door) : t("ui.next.receipt.door.other");
}

/** Whether a settled card carries the person's own words: an answer or a reason for sending it back. */
function receiptSaid(receipt) { return !!receipt.text && (receipt.what === "answered" || receipt.what === "returned"); }

/**
 * A settled card: one line saying what was decided, by whom and when. Pressed, it opens the work with everything the card said.
 * Where the person wrote something, the line is their words (INV-2379): it used to lead with the question, on one line cut to
 * the width, so what was answered was all a person could read of the answer.
 */
function receiptLine(row) {
  var receipt = row.receipt, line = el("button", "receipt"), said = receiptSaid(receipt);
  line.dataset.receipt = row.id;
  line.appendChild(el("span", "mark", receipt.what === "returned" || receipt.what === "dropped" ? "↩" : "✓"));
  line.appendChild(el("span", said ? "what-said" : "what", said ? t("ui.next.receipt." + receipt.what + "Said", { text: clip(receipt.text, 300) }) : t("ui.next.receipt." + receipt.what, { title: receipt.title })));
  line.appendChild(el("span", "why", receiptWho(receipt) + " · " + agoText(receipt.at)));
  line.addEventListener("click", function () { openPanel(row.id); });
  return line;
}

/**
 * A consent answered or ended (INV-2385): what was allowed or refused, for how long, who answered and when, at the time it was.
 * The line says the action as the card did, in one sentence; pressed, it opens to the exact text the consent covered.
 */
function consentLine(entry) {
  var box = el("div", "consent"), line = el("button", "receipt"), allowed = ["once", "session", "always"].indexOf(entry.decision) >= 0, exact = null;
  box.dataset.consent = entry.id; line.title = entry.detail;
  line.appendChild(el("span", allowed ? "mark" : "mark-off", allowed ? "✓" : "↩"));
  // A folder the agent asked for (INV-2394, B3/B4): what came of it, "Connected “Contracts” (read-only)" or "No folder connected".
  var folder = entry.local && entry.local.kind === "folder";
  var what = folder ? (allowed ? (entry.note ? t("ui.local.connectedLine", { name: entry.note }) : t("ui.local.connectedSome")) : t("ui.local.notNowLine"))
    : t("ui.next.consent." + (allowed ? "allowed" : entry.decision), { what: consentWords(entry) });
  line.appendChild(el("span", "what", what));
  line.appendChild(el("span", "why", consentMeta(entry, allowed && !folder)));
  line.addEventListener("click", function () {
    if (exact) { exact.remove(); exact = null; return; }
    exact = el("code", "card-code", entry.detail); box.appendChild(exact);
  });
  box.appendChild(line);
  if (entry.reason) box.appendChild(el("div", "why", t("ui.next.consent.reason", { reason: clip(entry.reason, 300) })));
  return box;
}

/** For how long, who answered and through which door, and when: "this once · you · 10:42". */
function consentMeta(entry, allowed) {
  var by = entry.by || { door: "host" }, parts = allowed ? [t("ui.next.consent.scope." + entry.decision)] : [];
  parts.push(by.you ? t("ui.next.consent.you") : by.name ? by.name : by.door === "host" ? t("ui.next.receipt.host") : t("ui.next.consent.someone"));
  if (by.door === "phone" || by.door === "app") parts.push(t("ui.next.consent.door." + by.door));
  else if (by.door !== "web" && by.door !== "host") parts.push(t(MSG["ui.next.receipt.door." + by.door] ? "ui.next.receipt.door." + by.door : "ui.next.receipt.door.other"));
  parts.push(agoText(entry.at));
  return parts.join(" · ");
}

/** The person's words on a card as the message they are, quoting the work they answer: until the record holds them (INV-2379). */
function receiptBubble(row) {
  var node = bubble({ kind: "text", role: "user", text: row.receipt.text, answers: { task: row.id, title: row.title, what: row.receipt.what } }, true);
  node.dataset.receipt = row.id;
  return node;
}

/** Whether the conversation's record already shows these words of the person's on that work. */
function receiptHeard(row) {
  var said = String(row.receipt.text || "").replace(/…$/, "");
  return chat.entries.some(function (entry) { return entry.answers && entry.answers.task === row.id && String(entry.text).indexOf(said) === 0; });
}

/**
 * The lines of what was settled lately in this conversation, set among what was said by time: before(entry) gives the ones
 * older than an entry, rest() the ones newer than everything drawn.
 */
function receiptsAmong() {
  var left = next.rows.filter(function (row) {
    return row.receipt && row.assigneeId === chat.agentId && (row.conversation || "main") === chat.conversation && Date.now() - Date.parse(row.receipt.at) < RECEIPT_KEEP;
  }).sort(function (a, b) { return String(a.receipt.at).localeCompare(String(b.receipt.at)); });
  // What the person wrote is shown as theirs: from the record once the agent has heard it, as a bubble until then.
  left = left.filter(function (row) { return !(receiptSaid(row.receipt) && !row.receipt.heard && receiptHeard(row)); });
  // Typed in the conversation (INV-2384): the message is already the person's bubble, so the request it settled is a line under it.
  var draw = function (row) { return receiptSaid(row.receipt) && !row.receipt.heard ? receiptBubble(row) : receiptLine(row); }, typed = [];
  var due = function (receipt) { return !receipt.heard || typed.some(function (text) { return text.indexOf(String(receipt.text).replace(/…$/, "")) === 0; }); };
  return {
    before: function (entry) {
      var out = [];
      while (left.length && entry.at && left[0].receipt.at <= entry.at && due(left[0].receipt)) out.push(draw(left.shift()));
      if (entry.role === "user") typed.push(String(entry.text));
      return out;
    },
    rest: function () { return left.splice(0).map(draw); },
  };
}

/** The request for words a message typed here answers (INV-2384): the newest still waiting, as the host picks it (person-word.ts). */
function typedAnswers() {
  var asked = function (row) { return ((row.history || []).filter(function (change) { return change.by === row.assigneeId && change.status === "blocked"; }).pop() || row).at || ""; };
  var rows = next.rows.filter(function (row) { return waitsHere(row) && nextNeedOf(row) === "tell"; });
  return rows.sort(function (a, b) { return String(asked(b)).localeCompare(String(asked(a))); })[0] || null;
}

/** The work a typed reply is about: only the card the person pressed Reply on, while it is on show. Otherwise the box is the conversation. */
function replyTarget() {
  var agent = next.agents[chat.agentId];
  if (next.view !== "chat" || !agent || chat.find || !need.replying) return null;
  var row = dockShown(agent).entry && dockShown(agent).entry.row;
  return row && need.replying === row.id ? row : null;
}

/** Reply, pressed on a card: the box below answers that card until it is sent, × or Esc. */
function replyOn(row) {
  need.replying = row.id; if (row.assigneeId) need.page[row.assigneeId] = row.id;
  render(); $("composer-text").focus();
}
function stopReplying() { if (!need.replying) return false; need.replying = ""; renderReplyTo(); return true; }

/** Above the box you type in: what the reply will be attached to, and the way to send an ordinary message instead. */
function renderReplyTo() {
  var line = $("reply-to"), row = replyTarget();
  line.replaceChildren();
  line.hidden = !row;
  if (!row) return;
  var off = el("button", "", "×");
  off.setAttribute("aria-label", t("ui.next.need.detach")); off.title = t("ui.next.need.detach");
  off.addEventListener("click", function () { stopReplying(); $("composer-text").focus(); });
  line.appendChild(el("span", "", t("ui.next.need.replyTo", { title: row.ask ? row.ask.title : row.title })));
  line.appendChild(off);
}

/** Sends what was typed as the reply to the card on show, if there is one. */
function sendReply(text) {
  var row = replyTarget();
  return row && sayNeed(row, text);
}
`;
