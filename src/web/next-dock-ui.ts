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
 *
 * Short by default (INV-2422): what the agent needs from you is its last message in the thread, so the entry is a slim bar
 * above the box, as in mainstream chat products: the title (two lines at most), what each kind must always show (a
 * command, an action, a field being typed in) and one row of buttons. Everything else a card holds is in its "more"
 * part, one "Show more" away; opened, the card scrolls inside the entry with its buttons kept at its foot, and the same
 * control or Esc folds it again. Folded, the entry is about a quarter of the window: never over 200px, and not under 160px,
 * which a command's two lines and its buttons need at 800×600. The conversation keeps at least half the window whatever
 * the entry holds.
 */
export const NEXT_DOCK_CSS = `
.dockbar { flex: 0 1 auto; min-height: 0; display: flex; flex-direction: column; }
main:has(> .dockbar:not([hidden])) > .view { min-height: 50vh; }
.needdock { position: relative; width: 100%; min-height: 0; max-height: min(200px, max(25vh, 160px)); gap: 4px; }
.needdock[data-open] { max-height: 50vh; overflow: hidden; }
.needdock > .card-need, .needdock > .card-plain, .needdock > .card-stuck { padding: 8px 12px; gap: 5px; min-height: 0; flex: 0 1 auto; }
.needdock[data-open] > .card-need, .needdock[data-open] > .card-plain, .needdock[data-open] > .card-stuck { overflow: auto; }
.needdock .card-head, .needdock [data-keep] { flex: none; overflow-wrap: anywhere; }
.needdock:not([data-open]) .card-head, .needdock:not([data-open]) [data-keep] { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; }
.needdock:not([data-open]) .card-code[data-keep] { padding: 5px 10px 0; border-bottom: 5px solid var(--surface); box-sizing: content-box; max-height: 3em; }
.needdock .card-head { padding-right: 84px; } .needdock .pager { flex: none; padding-right: 84px; } .needdock .pager .act { padding: 1px 9px; }
.needdock .more { display: flex; flex-direction: column; gap: 8px; flex: none; }
.needdock:not([data-open]) .more { display: none; }
.needdock .more > .said p { margin: 0 0 6px; } .needdock .more > .said p:last-child { margin: 0; } .needdock .more > .said { overflow-wrap: anywhere; font-size: 13.5px; }
.needdock .acts { flex-wrap: wrap; } .needdock .acts .act, .needdock .acts .act-primary, .needdock .acts .act-danger { padding: 4px 12px; }
.needdock[data-open] .acts { position: sticky; bottom: -8px; margin-bottom: -8px; padding: 6px 0 8px; background: inherit; }
.more-toggle { position: absolute; top: 0; right: 8px; padding: 2px 6px; border: 0; border-radius: 6px; background: none; }
.more-toggle { color: var(--accent); font: inherit; font-size: 12.5px; font-weight: 600; cursor: pointer; }
.more-toggle:hover { background: var(--rail); }
`;

export const NEXT_DOCK_JS = `
/** How long a settled card's line stays in the conversation: after a day it is history, and the work view has it. */
var RECEIPT_KEEP = 86400000;

/** Whether a row still asks something of the person here: a result to look at, or a request nobody has answered. */
function waitsHere(row) {
  if (row.assigneeId !== chat.agentId || !sessionShows(row.conversation)) return false;
  return waitsOnPerson(row); // next-line-ui.ts: answered is the agent's move now
}

/**
 * What this agent waits on the person for in this conversation, longest-waiting first: its work, what it holds for a secret, then
 * what "Needs you" lists for it that is neither (INV-2871).
 */
function dockEntries(agent) {
  var rows = taskRows().filter(waitsHere).sort(function (a, b) { return String(a.updatedAt).localeCompare(String(b.updatedAt)); });
  // A held card names what it holds (data-held), so its place and its open state survive the others coming and going.
  var held = pendingCards(agent).map(function (node, index) { return { id: (node.dataset && node.dataset.held) || "held-" + index, node: node }; });
  var standing = rows.map(function (row) { return { id: row.id, row: row }; }).concat(held);
  return standing.concat(listedEntries(agent, standing));
}

/**
 * What the list "Needs you" holds for this agent here that no entry above stands for: a consent, a question, a draft, a routine that is
 * not running (INV-2871), a desktop handed over, credentials the work lacks (INV-2880). The pill counted the work that waits here and
 * the cards held for a secret, so it said 1 under a sidebar that said 2 (the same list, INV-1627), and said nothing when all that
 * waited was a consent. A consent, a handed-over desktop and credentials are answered on their own cards, the rest on the row the
 * inbox draws for them.
 */
function listedEntries(agent, standing) {
  var out = [];
  next.mine.forEach(function (item) {
    if (itemAgent(item) !== agent.id || !sessionShows(itemConversation(item)) || entryFor(standing.concat(out), item)) return;
    out.push(itemCard(item, agent) || { id: itemEntryId(item), item: item });
  });
  return out;
}

/**
 * The card the page holds for an item the list names, as the entry that stands for it; null where it holds none. The list says that
 * something waits and the page has what it needs to answer it: the gate's request for a consent, the desk's for a handed-over
 * desktop, and for credentials the coverage the host sent (INV-2880). That one is an event and is gone after a reload; the item is
 * still there, and is answered on the row the inbox draws for it.
 */
function itemCard(item, agent) {
  if (item.kind === "approval") {
    var consent = cards.approvals.filter(function (row) { return row.id === item.ref; })[0];
    return consent ? { id: consent.id, node: approvalCard(consent, agent) } : null;
  }
  if (item.kind === "handover") {
    var handover = cards.handovers.filter(function (row) { return row.id === item.ref; })[0];
    return handover ? { id: handover.id, node: saying(handoverCard(handover, agent), item) } : null;
  }
  var lacking = item.kind === "credentials" ? cards.credentials["task:" + item.ref] : null;
  return lacking ? { id: itemEntryId(item), node: saying(credentialsCard(lacking, agent), item) } : null;
}

/** What silence does, on the card as on the inbox's row (docs/121 §4): the page's records of these two do not say it, the list does. Behind "Show more", with the rest the card holds beyond its buttons. */
function saying(card, item) {
  if (item.ignored) cardMore(card).appendChild(el("div", "why", ignoredLine(item.ignored)));
  return card;
}

/** The card an entry is answered on: the one it holds, else the row the inbox draws for its item, else its work's. */
function entryCard(entry) {
  if (entry.node) return entry.node;
  if (entry.item) return inboxRow(entry.item);
  return nextNeedOf(entry.row) === "delivery" ? resultCard(entry.row) : needCard(entry.row);
}

/** The part of a card that waits behind "Show more" in the entry (INV-2422): made on first use, before the buttons are added. */
function cardMore(box) {
  if (!box.more) { box.more = el("div", "more"); box.appendChild(box.more); }
  return box.more;
}

/** What a kind of card must always show, folded or not (INV-2422): a consent's action, a command, a target; cut to two lines. */
function kept(node) { node.dataset.keep = "1"; return node; }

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
  var entry = shown.entry, card = entryCard(entry);
  var folds = !!(card.more && card.more.childNodes.length), open = folds && need.open === entry.id, dock = el("div", "needdock");
  if (open) dock.dataset.open = "1";
  dock.dataset.dock = entry.id;
  if (total > 1) {
    // How many wait, and the way to the next said as a button: two small arrows were missed, and what they hid was too. The count is
    // said once, beside it (INV-2398): "Next (2/2)" next to "1 of 2" was two numbers to reconcile.
    var pager = el("div", "pager"), back = el("button", "act", "‹"), on = el("button", "act", t("ui.next.need.next") + " ›");
    var turn = function (by) { need.page[agent.id] = shown.entries[(shown.at + by + total) % total].id; need.replying = ""; need.open = ""; render(); };
    back.setAttribute("aria-label", t("ui.next.need.previous"));
    back.addEventListener("click", function () { turn(-1); }); on.addEventListener("click", function () { turn(1); });
    pager.appendChild(el("span", "", t("ui.next.need.page", { n: shown.at + 1, m: total })));
    pager.appendChild(back); pager.appendChild(on); dock.appendChild(pager);
  }
  if (folds) {
    // One control, at the entry's top right, opens what the card holds beyond its title and buttons, and folds it again.
    var toggle = el("button", "more-toggle", t(open ? "ui.next.need.less" : "ui.next.need.more"));
    toggle.setAttribute("aria-expanded", String(open));
    toggle.addEventListener("click", function () { need.open = open ? "" : entry.id; render(); var again = $("dock").querySelector(".more-toggle"); if (again) again.focus(); });
    dock.appendChild(toggle);
  }
  dock.appendChild(card);
  return dock;
}

/** Esc folds the open entry again, from inside it or from nowhere in particular; in the box you type in it leaves a reply (next-chat-ui.ts). */
function foldDock(event) {
  var inside = $("dock").contains(event.target) || event.target === document.body;
  if (event.key !== "Escape" || !need.open || !inside) return;
  need.open = ""; event.preventDefault(); render();
  var toggle = $("dock").querySelector(".more-toggle"); if (toggle) toggle.focus();
}

/**
 * Waiting items now surface through the top floating pill and centered focus popover (next-focus-ui.ts, INV-2546),
 * so the permanent bottom dock box stays hidden unless the focus layer is absent.
 */
function placeDock(dock, agent) {
  var bar = $("dock");
  if (typeof renderFocusNeed === "function" && renderFocusNeed(agent)) {
    bar.replaceChildren(); bar.hidden = true;
    return;
  }
  bar.replaceChildren(); bar.hidden = !dock; if (dock) bar.appendChild(dock);
}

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
/** Single source of truth for chat viewport scroll mode: "follow" (at bottom) vs "reading" (scrolled up). */
var chatScroll = { mode: "follow", anchor: null, hand: false, left: false, older: "" };

/**
 * A message sent takes the view to the end once the record holds it (\`chat.jump\`), unless the person scrolled up meanwhile:
 * then they are reading, and stay (INV-3544). A scroll alone does not say whose it is, as a redraw and a narrower window
 * scroll too: \`hand\` is whether the person's own hand was on it since Send. Where the view was then says nothing: a browser
 * scrolls first and tells the page of the wheel after.
 */
function chatSent() { chatScroll.hand = false; chatScroll.left = false; }
/** They are at something in the conversation, by their own scroll or a press that brought them to it: a jump owed is let go, and so is the one Send would still ask for when its answer comes late. */
function chatStay() { chatScroll.left = true; chat.jump = false; }
/**
 * Older messages were asked for by somebody reading the end: read in above, they move nothing on screen (INV-3896). The end is
 * drawn with what its top edge would cut scrolled out (scrollToEnd), and that is another message once there are more above.
 * It holds in this conversation until they scroll up, or something new stands at the end, which is followed as ever.
 */
function chatOlder() { chatStay(); chatScroll.older = chatTarget(); }
function chatHoldsEnd() { return chatScroll.mode === "follow" && !!chatScroll.older && chatScroll.older === chatTarget(); }
/** Draws the end where it was: by the foot of the last thing on screen, as what is above it may be new, and so may the line over its words that says whose they are. False when the end itself is new, and is to be followed. */
function keepChatEnd(view) {
  var was = chatScroll.anchor, thread = view.querySelector(".thread");
  if (!chatHoldsEnd() || !was || !was.anchors.length || !thread || chat.live) return false;
  var last = was.anchors[was.anchors.length - 1], at = jumpAnchors(thread).filter(function (one) { return one.key === last.key; })[0];
  if (!at) return false;
  var to = Math.max(0, view.scrollTop + at.node.getBoundingClientRect().bottom - view.getBoundingClientRect().top - last.foot);
  var under = view.scrollHeight - view.clientHeight - to;
  if (under > was.under + 4) return false; // more under it than there was
  if (under < 0) thread.style.paddingBottom = Math.ceil(-under) + "px"; // the room scrollToEnd had made there
  view.scrollTop = to;
  return true;
}
function chatHand(event) {
  var view = $("view"), at = event.target, kind = event.type;
  if (next.view !== "chat") return; // the same view holds the other pages: a scroll there is not one of the conversation
  if (kind === "keydown" ? (["ArrowUp", "PageUp", "Home"].indexOf(event.key) >= 0 || (event.key === " " && event.shiftKey)) &&
      (at === document.body || view.contains(at)) && !/^(INPUT|TEXTAREA|SELECT)$/.test(at.tagName)
    : kind === "pointerdown" ? at === view // on the view itself: its scroll bar
    : view.contains(at) && !(kind === "wheel" && event.deltaY >= 0)) chatScroll.hand = true;
}
function chatScrolled() {
  if (next.view === "chat" && chatScroll.mode === "reading" && chatScroll.hand) chatStay();
}

function chatIsAtEnd(view) {
  return !view || view.scrollHeight - view.scrollTop - view.clientHeight < 80;
}

function syncChatScrollMode(view, forceMode) {
  if (forceMode === "follow" || forceMode === "reading") chatScroll.mode = forceMode;
  else chatScroll.mode = chatIsAtEnd(view) ? "follow" : "reading";
  next.atEnd = chatScroll.mode === "follow";
  if (view && view.style) view.style.overflowAnchor = chatScroll.mode === "follow" ? "none" : "";
}

function clearChatJump() { chatJump.saved = null; chatJump.landed = false; chatJump.count = -1; chatJump.unseen = 0; }

function jumpAnchorKey(node) {
  var data = node && node.dataset;
  if (!data) return "";
  if ((data.liveBubble || data.finishing) && data.turn) return "live:" + data.turn;
  if (data.entryKey !== undefined) return "entry:" + data.entryKey; // a message by what it is, not its place (04-F7)
  if (data.foldKey) return "fold:" + data.foldKey;
  if (data.topic) return "topic:" + data.topic;
  if (data.consent) return "consent:" + data.consent;
  if (data.receipt) return "receipt:" + data.receipt;
  return "";
}

/** What a place is known by, in the order drawn. A topic is one piece of the thread: what it holds comes before it, so that older messages read into it move nothing. */
function jumpAnchors(thread) {
  var found = [];
  Array.prototype.forEach.call(thread.children || [], function (child) {
    var inside = child.dataset && child.dataset.topic && child.querySelectorAll ? Array.prototype.slice.call(child.querySelectorAll("[data-entry-key]")) : [];
    inside.concat(child).forEach(function (node) { var key = jumpAnchorKey(node); if (key && node.getBoundingClientRect) found.push({ key: key, node: node }); });
  });
  return found;
}

/** Where the person reads: everything on screen that has a name, first to last. The first may be gone in the next draw, as steps cut by the length of the read are other steps in a longer one. */
function captureJumpPlace(view) {
  var saved = { key: chatTarget(), scrollTop: view.scrollTop, under: view.scrollHeight - view.scrollTop - view.clientHeight, anchors: [] };
  var thread = view.querySelector && view.querySelector(".thread");
  if (!thread || !view.getBoundingClientRect) return saved;
  saved.room = thread.style && thread.style.paddingBottom || "";
  var edge = view.getBoundingClientRect();
  jumpAnchors(thread).forEach(function (one) {
    var box = one.node.getBoundingClientRect();
    if (box.bottom > edge.top + 4 && (!saved.anchors.length || box.top < edge.bottom)) saved.anchors.push({ key: one.key, offset: box.top - edge.top, foot: box.bottom - edge.top });
  });
  return saved;
}

function restoreJumpPlace(view, saved) {
  var thread = view.querySelector && view.querySelector(".thread");
  // The room scrollToEnd had made under the end went with the old drawing: somebody a little way up from it is held by that room,
  // and without it would be near enough to the end to be taken there by the next drawing (INV-3946).
  var go = function (to) {
    if (saved.room && thread && view.scrollHeight - view.clientHeight - to < saved.under - 1) thread.style.paddingBottom = saved.room;
    view.scrollTop = to;
  };
  if (saved.anchors.length && thread && view.getBoundingClientRect) {
    var drawn = jumpAnchors(thread);
    for (var i = 0; i < saved.anchors.length; i++) {
      var at = drawn.filter(function (one) { return one.key === saved.anchors[i].key; })[0];
      // The live bubble became the last assistant message of this turn. Match only
      // that turn, even when its earlier tool steps also have messages.
      if (!at && saved.anchors[i].key.startsWith("live:")) {
        var turn = saved.anchors[i].key.slice(5);
        at = drawn.filter(function (one) { return one.node.dataset.turn === turn && one.node.classList.contains("msg"); }).pop();
      }
      if (!at) continue;
      go(Math.max(0, view.scrollTop + (at.node.getBoundingClientRect().top - view.getBoundingClientRect().top - saved.anchors[i].offset)));
      return;
    }
  }
  go(saved.scrollTop);
}

/**
 * How long the conversation is, whatever part of it was read: older messages read in are not new ones (INV-3544). -1 when it
 * is not known: a read around an older message (next-land-ui.ts) that filled its length does not say what it left out.
 */
function chatEntryTotal() {
  var entries = chat.entries || [], skipped = entries.length && entries[0].skipped ? entries[0].skipped : 0;
  if (skipped) return skipped + entries.length - 1; // the line that says how many is not one of them
  return chat.anchorRead && entries.length >= (chat.tail || 400) ? -1 : entries.length;
}

function noteChatJumpEntries(view) {
  var total = chatEntryTotal();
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
  if (typeof syncChatScrollMode === "function") syncChatScrollMode(view);
  else next.atEnd = view.scrollHeight - view.scrollTop - view.clientHeight < 80;
  renderChatJump(view);
}

/**
 * When the entry appears or grows, the conversation above it gets shorter and its end would slip under the entry's edge: a person
 * who was reading the end is kept at the end. A redraw measures that itself (renderView); this is for what changes in between.
 */
function dockStart() {
  var view = $("view"), jump = $("chat-jump");
  // At the end the browser's scroll anchoring is off (INV-2398): a narrower window reflowed the thread, the browser held an
  // older message in place, its scroll said "not at the end", and the view stopped 100-270 px short. Further up it stays on,
  // so what a person is reading holds still while the window changes.
  var syncMode = function (force) {
    if (typeof syncChatScrollMode === "function") syncChatScrollMode(view, force);
    else {
      var isEnd = force === "follow" ? true : force === "reading" ? false : view.scrollHeight - view.scrollTop - view.clientHeight < 80;
      if (typeof next !== "undefined") next.atEnd = isEnd;
      if (view && view.style) view.style.overflowAnchor = isEnd ? "none" : "";
    }
  };
  var syncJump = function () { if (typeof renderChatJump === "function") renderChatJump(view); };
  view.addEventListener("scroll", function () { syncMode(); if (typeof chatScrolled === "function") chatScrolled(); syncJump(); });
  ["wheel", "touchmove", "pointerdown", "keydown"].forEach(function (kind) { if (typeof chatHand === "function") document.addEventListener(kind, chatHand, { capture: true, passive: true }); });
  syncMode("follow");
  if (jump && jump.addEventListener && typeof pressChatJump === "function") jump.addEventListener("click", pressChatJump);
  if (window.ResizeObserver) new ResizeObserver(function () {
    var following = typeof chatScroll !== "undefined" ? chatScroll.mode === "follow" : !!(typeof next !== "undefined" && next.atEnd);
    if (following && next.view === "chat") view.scrollTop = view.scrollHeight;
    syncJump();
  }).observe(view);
  document.addEventListener("keydown", foldDock);
  if (typeof focusStart === "function") focusStart();
}

/**
 * The end of the conversation, with no message cut in half at its top edge: what the edge would cut is scrolled out whole, and
 * the room is made under the newest message instead. A message taller than a third of the view is left as it falls.
 */
function scrollToEnd(view) {
  var thread = view.querySelector(".thread");
  if (thread && thread.style) thread.style.paddingBottom = "";
  if (typeof chatScroll !== "undefined") chatScroll.older = "";
  view.scrollTop = view.scrollHeight;
  // During a stream the top edge moves on every frame. Align only the bottom.
  if (thread && !(typeof chat !== "undefined" && chat.live)) {
    var edge = view.getBoundingClientRect().top, cut = Array.prototype.filter.call(thread.children, function (node) { var box = node.getBoundingClientRect(); return box.top < edge && box.bottom > edge; })[0];
    var over = cut ? cut.getBoundingClientRect().bottom - edge : 0;
    if (over > 0 && over < view.clientHeight / 3) { thread.style.paddingBottom = Math.ceil(over) + "px"; view.scrollTop = view.scrollHeight; }
  }
  if (typeof syncChatScrollMode === "function") syncChatScrollMode(view, "follow");
}

/** Who settled something, as a person reads it: the agent by name, the host as itself, a person by the door they spoke through. */
function receiptWho(receipt) {
  if (receipt.what === "closed" || receipt.what === "lapsed") return t("ui.next.receipt.host");
  if (next.agents[receipt.by]) return agentName(receipt.by);
  var door = String(receipt.by).split(":")[0].split("-")[0];
  return MSG["ui.next.receipt.door." + door] ? t("ui.next.receipt.door." + door) : t("ui.next.receipt.door.other");
}

/** Whether a settled card carries the person's own words: an answer or a reason for sending it back. */
function receiptSaid(receipt) { return !!(receipt.text || (receipt.handed && receipt.handed.length)) && (receipt.what === "answered" || receipt.what === "returned"); }

/**
 * A settled card: one line saying what was decided, by whom and when. Pressed, it opens the work with everything the card said.
 * Where the person wrote something, the line is their words (INV-2379): it used to lead with the question, on one line cut to
 * the width, so what was answered was all a person could read of the answer.
 */
function receiptLine(row) {
  var receipt = row.receipt, line = el("button", "receipt"), said = receiptSaid(receipt);
  // What it quotes: the words typed, or the names of the files handed with none (INV-2492).
  var words = receipt.text || (receipt.handed || []).map(function (file) { return file.name; }).join(", ");
  line.dataset.receipt = row.id;
  line.appendChild(el("span", "mark", receipt.what === "returned" || receipt.what === "dropped" ? "↩" : "✓"));
  line.appendChild(el("span", said ? "what-said" : "what", said ? t("ui.next.receipt." + receipt.what + "Said", { text: clip(words, 300) }) : t("ui.next.receipt." + receipt.what, { title: receipt.title })));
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

/** Put host-ended decisions back in the steps they came from. No new message
 * at expiry time. Keep unmatched records together for older pages without a step. */
function consentHistory(entries) {
  var ended = new Map(), recorded = new Set(), decisions = new Map(), turns = new Map();
  entries.forEach(function (entry) {
    if (entry.kind === "consent") decisions.set(entry.id, entry.decision);
    if (entry.kind === "tools") (entry.tools || []).forEach(function (tool) {
      if (!tool.turnId || !tool.gate || !tool.gate.approvalId) return;
      if (!turns.has(tool.turnId)) turns.set(tool.turnId, []);
      turns.get(tool.turnId).push(tool.gate.approvalId);
    });
    if (entry.kind === "consent" && (entry.decision === "expired" || entry.decision === "withdrawn")) ended.set(entry.id, entry);
  });
  return {
    holds: function (entry) { return entry.kind === "consent" && ended.has(entry.id); },
    reply: function (entry, node) {
      var ids = turns.get(entry.turnId);
      if (entry.role !== "assistant" || !ids || !ids.every(function (id) { return decisions.has(id); })) return node;
      // Only fold the original reply carrying the host's approval footer, never a later response.
      var footer = String(entry.text || "").split("LumenBox · ");
      if (footer.length < 2 || !/[(](待审批|awaiting approval)[)]/.test(footer.pop())) return node;
      var past = el("details", "fold consent-reply");
      past.dataset.foldKey = "consent-reply:" + entry.turnId;
      past.open = !!entry.anchored;
      past.appendChild(el("summary", "", t("ui.next.consent.pastReply")));
      past.appendChild(node);
      return past;
    },
    step: function (step) {
      var id = step.gate && step.gate.approvalId;
      if (!id) return null;
      var result = ended.get(id);
      if (!result) {
        var decision = decisions.get(id);
        var label = !decision ? t("ui.next.consent.requested") : decision === "refused" ? t("ui.next.consent.notGranted") : t("ui.next.consent.granted");
        return { approval: label };
      }
      recorded.add(result.id);
      return { head: step.name, text: t("ui.next.consent." + result.decision, { what: result.detail }) };
    },
    finish: function (target, convKey, beforeEntries) {
      var past = Array.from(ended.values()).filter(function (entry) { return !recorded.has(entry.id); });
      if (!past.length) return;
      var history = el("details", "fold");
      history.dataset.foldKey = "consent:" + convKey + ":" + past[0].id;
      history.appendChild(el("summary", "", t("ui.next.chat.pastConsents", { n: past.length })));
      // Keep distinct decisions inspectable, even when their shortened labels look identical.
      for (var i = 0, end; i < past.length; i = end) {
        var first = past[i], day = new Date(first.at).toDateString();
        end = i + 1;
        while (first.at && end < past.length && past[end].decision === first.decision && new Date(past[end].at).toDateString() === day) end++;
        var parent = history;
        if (end - i >= 3) {
          parent = el("details", "fold consent-group");
          parent.dataset.foldKey = history.dataset.foldKey + ":" + first.id;
          var label = t("ui.next.chat.closed." + first.decision, { n: end - i });
          parent.appendChild(el("summary", "", new Date(first.at).toLocaleDateString("{{@locale}}") + " · " + label));
          history.appendChild(parent);
        }
        for (var j = i; j < end; j++) parent.appendChild(consentLine(past[j]));
      }
      // Keep unlinked history after the pinned controls but before the loaded messages.
      target.insertBefore(history, beforeEntries ? beforeEntries.nextSibling : target.firstChild);
    }
  };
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
  var node = bubble({ kind: "text", role: "user", text: row.receipt.text || "", handed: row.receipt.handed, answers: { task: row.id, title: row.title, what: row.receipt.what } }, true);
  node.dataset.receipt = row.id;
  return node;
}

/** Whether the conversation's record already shows these words of the person's on that work. */
function receiptHeard(row) {
  // The same words and the same files (INV-2492): a reply of files alone is not "heard" because an earlier answer was.
  var said = String(row.receipt.text || "").replace(/…$/, ""), paths = function (list) { return (list || []).map(function (file) { return file.path; }).join("|"); };
  return chat.entries.some(function (entry) {
    return entry.answers && entry.answers.task === row.id && String(entry.text).indexOf(said) === 0 && paths(entry.handed) === paths(row.receipt.handed);
  });
}

/**
 * The lines of what was settled lately in this conversation, set among what was said by time: before(entry) gives the ones
 * older than an entry, rest() the ones newer than everything drawn.
 */
function receiptsAmong() {
  var left = taskRows().filter(function (row) {
    return row.receipt && row.assigneeId === chat.agentId && sessionShows(row.conversation) && Date.now() - Date.parse(row.receipt.at) < RECEIPT_KEEP;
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

/**
 * The request a message typed here answers (INV-2384, INV-2491): the newest the agent wrote that still waits, whatever it asks, as
 * the host picks it (person-word.ts). Never a result to accept, nor what is not a request on a task (a consent, a secret).
 */
function typedAnswers() {
  var asked = function (row) { return (row.wait && row.wait.at) || ""; };
  var rows = taskRows().filter(function (row) { return waitsHere(row) && row.ask && row.status === "blocked"; });
  return rows.sort(function (a, b) { return String(asked(b)).localeCompare(String(asked(a))); })[0] || null;
}

/** The work a typed reply is about: only the card the person pressed Reply on, while it still waits. Otherwise the box is the conversation. */
function replyTarget() {
  var agent = next.agents[chat.agentId];
  if (next.view !== "chat" || !agent || chat.find || !need.replying) return null;
  var shown = dockShown(agent), row = shown.entry && shown.entry.row;
  if (row && need.replying === row.id) return row;
  var found = (shown.entries || []).filter(function (entry) { return entry.row && entry.row.id === need.replying; })[0];
  return found ? found.row : null;
}

/** Reply, pressed on a card: closes any focus overlay so the composer is reachable and binds the box to that card until sent, × or Esc. */
function replyOn(row) {
  if (typeof besideReply === "function" && besideReply(row)) return;
  need.replying = row.id; if (row.assigneeId) need.page[row.assigneeId] = row.id;
  if (need.focusOpen) need.focusOpen = false;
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
function sendReply(text, attachments) {
  var row = replyTarget();
  return row && sayNeed(row, text, attachments);
}
`;
