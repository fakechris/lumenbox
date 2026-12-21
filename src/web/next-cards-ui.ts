/**
 * What an agent puts in front of a person inside their conversation (INV-1825): a consent it needs,
 * the secrets and settings it asked for (next-ask-ui.ts), its desktop handed over, credentials a job is missing, and the cards it draws itself.
 *
 * Each is something only the person can settle, shown where they are already talking to the agent
 * that asked. The consents, secrets and handovers are a list of the page's store (page-store.ts, INV-2853): read in one
 * answer with the stream position it is true at (`GET /api/cards`), again when an event puts something new in front of
 * the person, and changed by id when an event says one ended — every ending sends one (approval-broadcast.ts,
 * wait-events.ts), so nothing polls for them.
 */
import { showUiCss } from "./show-ui-css.ts";

export const NEXT_CARDS_CSS = `
/* A card the agent drew (docs/79): the elements' own look, in this page's words for the colours they name. */
.card-ui { --text-soft: var(--muted); --surface-2: var(--bg); --radius-md: 8px; --danger: var(--bad); --danger-soft: var(--bad-soft); --accent-strong: var(--accent); }
${showUiCss(".card-ui", ".card-ui")}
.card-ui .btn { display: inline-flex; align-items: center; padding: 5px 14px; border-radius: 8px; border: 1px solid var(--border-strong); background: var(--surface); }
.card-ui .btn { color: var(--text); font-size: 13px; font-weight: 500; text-decoration: none; cursor: pointer; }
.card-ui .btn.sm { padding: 3px 10px; font-size: 12px; } .card-ui .lb-approve-row .btn.sm { padding: 5px 14px; font-size: 13px; }
.card-ui .btn:hover:not(:disabled) { background: var(--rail); } .card-ui .btn.ghost { color: var(--muted); }
.card-ui .btn.accent { background: var(--accent); border-color: var(--accent); color: #fff; } .card-ui .btn.accent:hover:not(:disabled) { filter: brightness(.92); }
.card-ui .btn:disabled { opacity: .45; cursor: default; } .card-ui .btn.chosen:disabled { opacity: 1; }
.card-ui .dim { color: var(--muted); font-size: 12px; }
.card-inline-approval { max-width: 82%; width: 100%; background: var(--surface); border: 1px solid var(--blue); border-left: 3px solid var(--blue); }
.card-inline-approval .more { display: flex; flex-direction: column; gap: 6px; }
.card-inline-approval .acts { align-items: center; }
.split-act { position: relative; display: inline-flex; align-items: stretch; }
.split-act .split-main { border-top-right-radius: 0; border-bottom-right-radius: 0; }
.split-act .split-caret { border-top-left-radius: 0; border-bottom-left-radius: 0; border-left: 1px solid rgba(255,255,255,.28); padding: 4px 8px; }
html[data-theme="dark"] .split-act .split-caret { border-left-color: rgba(15,18,24,.35); }
.split-menu { position: absolute; left: 0; top: calc(100% + 4px); z-index: 25; min-width: 210px; max-width: 320px; padding: 4px; display: flex; flex-direction: column; gap: 2px; }
.split-menu { background: var(--surface); border: 1px solid var(--border-strong); border-radius: 10px; box-shadow: 0 10px 28px rgba(0,0,0,.14); }
.split-menu[hidden] { display: none; }
.split-menu button { text-align: left; padding: 7px 10px; border-radius: 7px; font-size: 13px; color: var(--text); }
.split-menu button:hover { background: var(--rail); }
.split-menu .why { padding: 4px 10px 6px; font-size: 11.5px; white-space: normal; }
`;

export const NEXT_CARDS_JS = `
var cards = storeShowsCards({ credentials: {}, surfaces: {}, vendor: "idle", waiting: [], splitOpen: "" });
var secretListError = false;

/** The cards read again: once at a time, and once more for what was asked while a read was out. */
function loadCards() {
  var read = storeRead(store, "cards");
  if (read.loading) { read.again = true; return; }
  read.loading = true;
  var asked = storeAsk(store, "cards"), ok = false;
  getJson("/api/cards").then(function (got) { ok = true; if (storeTake(store, "cards", asked)) installCards(got); }, function () { secretListError = true; cardsChanged(); })
    .finally(function () { read.loading = false; if (read.again || (ok && storeListStale(store, "cards"))) { read.again = false; loadCards(); } });
  if (next.view === "chat" && localAvailable()) loadThisComputer(); // the chips: a folder connected, changed or offline since
}

/**
 * Installs a read of the cards. An approval of this conversation's agent that is no longer listed ended, here, in a chat
 * or by the host, and left a line in its conversation (INV-2385): the thread is read again.
 */
function installCards(got) {
  if (!got || !Array.isArray(got.approvals) || !Array.isArray(got.secrets) || !Array.isArray(got.handovers)) { secretListError = true; cardsChanged(); return; } // no answer
  var before = JSON.stringify([cards.approvals, cards.secrets, cards.handovers, store.attention.mine.length]), was = cards.approvals, previousSecrets = cards.secrets;
  var how = storeInstallCards(store, { position: got.position, approvals: got.approvals, handovers: got.handovers,
    secrets: got.secrets.filter(function (row) { return typeof secretAskWasCompleted !== "function" || !secretAskWasCompleted(row); }) });
  if (how === "again") { loadCards(); return; }
  if (how !== "installed") return;
  secretListError = false;
  var settled = was.some(function (row) { return row.agentId === chat.agentId && !cards.approvals.some(function (still) { return still.id === row.id; }); });
  cardsChanged(previousSecrets, before !== JSON.stringify([cards.approvals, cards.secrets, cards.handovers, store.attention.mine.length]));
  if (settled && next.view === "chat") loadThread();
}

/** What the cards changed is drawn: the secret cards' own state first, then the page when something it shows moved. */
function cardsChanged(previousSecrets, moved) {
  if (previousSecrets && typeof secretAskForgetGone === "function") secretAskForgetGone(previousSecrets, cards.secrets);
  if (!secretListError && typeof secretAskClearCompleted === "function") secretAskClearCompleted();
  if (secretListError && typeof secretAskDiscardPreserved === "function") secretAskDiscardPreserved();
  if (typeof secretAskRefreshStatus === "function") secretAskRefreshStatus();
  if (moved !== false) render();
}

/**
 * A consent in one sentence, in the reader's language (INV-2398): "Create the agent OpsOne", not the raw call. A request from
 * before the sentence existed says what the host wrote for it, else its exact text cut short.
 */
function consentWords(item) {
  return (item.phrase && (item.phrase["{{@locale}}"] || item.phrase.en)) || item.action || clip(item.description || item.detail || "", 120);
}

function cardBox(tone, heading) {
  var box = el("div", "card-" + tone);
  box.appendChild(el("div", "card-head", heading));
  return box;
}

function approvalCard(approval, agent) {
  if (approval.local) return localCard(approval, agent); // about this computer: where, what, which sites (INV-2394)
  var box = cardBox("need", t("ui.next.card.consent", { name: agent.name })), acts = el("div", "acts");
  box.dataset.held = approval.id;
  if (box.classList && box.classList.add) box.classList.add("card-inline-approval");
  // A file that is run later says so in the reader's language, and who runs it (INV-1861); any other action is the host's phrase.
  // The action in one sentence is what is decided, so it stays visible (INV-2422); the exact text sits behind details.
  if (approval.runLater) box.appendChild(kept(el("b", "", t("ui.consent.runLater", { path: approval.runLater.path, who: t("ui.consent.runLaterBy." + approval.runLater.by) }))));
  else box.appendChild(kept(el("b", "", consentWords(approval))));
  // Why it is asked at all, when it is the reader's own choice to be asked at every step (INV-2820): seen, not behind details.
  if (approval.everyStep) box.appendChild(kept(el("div", "why", t("ui.next.card.everyStep", { name: agent.name }))));
  var more = cardMore(box);
  if (approval.why) more.appendChild(el("div", "why", t("ui.next.card.says", { name: agent.name, why: approval.why })));
  // The exact text is what is consented to, and what "always" covers: there on demand, as a message's details are.
  var exact = el("details", "exact");
  exact.appendChild(el("summary", "", t("ui.next.consent.exact"))); exact.appendChild(el("code", "card-code", approval.description));
  more.appendChild(exact);
  var approveScope = function (scope) {
    if (typeof cards !== "undefined") cards.splitOpen = "";
    postJson("/api/approve", { id: approval.id, scope: scope }).then(function () { toast(t("ui.next.done.approved")); readAgain(["cards", "attention", "state"]); }, failed);
  };
  if (approval.onceOnly) {
    var once = el("button", "act-primary", t("ui.next.card.allow.once"));
    once.type = "button";
    once.addEventListener("click", function () { approveScope("once"); });
    acts.appendChild(once);
  } else {
    var split = el("span", "split-act"), main = el("button", "act-primary split-main", t("ui.next.card.allow.once"));
    var caret = el("button", "act-primary split-caret", "▾"), menu = el("div", "split-menu");
    var isOpen = typeof cards !== "undefined" && cards.splitOpen === approval.id;
    main.type = "button"; caret.type = "button";
    caret.setAttribute("aria-haspopup", "menu"); caret.setAttribute("aria-expanded", String(isOpen));
    caret.setAttribute("aria-label", t("ui.next.card.allowMore"));
    menu.setAttribute("role", "menu"); menu.hidden = !isOpen;
    main.addEventListener("click", function () { approveScope("once"); });
    caret.addEventListener("click", function (event) {
      if (event && event.stopPropagation) event.stopPropagation();
      var openNow = menu.hidden;
      menu.hidden = !openNow; caret.setAttribute("aria-expanded", String(openNow));
      if (typeof cards !== "undefined") cards.splitOpen = openNow ? approval.id : "";
    });
    ["session", "always"].forEach(function (scope) {
      var item = el("button", "", t("ui.next.card.allow." + scope));
      item.type = "button"; item.setAttribute("role", "menuitem");
      item.addEventListener("click", function () { approveScope(scope); });
      menu.appendChild(item);
    });
    split.appendChild(main); split.appendChild(caret); split.appendChild(menu);
    acts.appendChild(split);
  }
  var refuse = el("button", "act", t("ui.next.act.deny"));
  refuse.type = "button";
  refuse.addEventListener("click", function () {
    if (typeof cards !== "undefined") cards.splitOpen = "";
    postJson("/api/deny", { id: approval.id }).then(function () { toast(t("ui.next.done.denied")); readAgain(["cards", "attention", "state"]); }, failed);
  });
  acts.appendChild(refuse);
  box.appendChild(acts);
  more.appendChild(el("div", "why", t(approval.onceOnly ? "ui.next.card.scopeNote.onceOnly" : "ui.next.card.scopeNote")));
  return box;
}

function handoverCard(handover, agent) {
  var box = cardBox("need", t("ui.next.card.handover", { name: agent.name, reason: handover.reason || "" })), acts = el("div", "acts");
  box.appendChild(kept(el("div", "", handover.instruction)));
  var open = el("a", "act-primary", t("ui.next.card.openComputer")), back = el("button", "act", t("ui.next.card.handBack")), more = cardMore(box);
  open.href = handover.desktopPath || agent.desktopUrl || "#"; open.target = "_blank"; open.rel = "noopener";
  back.addEventListener("click", function () {
    postJson("/api/handover/back", { agent: agent.id, id: handover.id }).then(function () { readAgain(["cards", "attention", "state"]); }, function (error) {
      if (error && error.status === 409) { toast(t("ui.next.ask.requestChanged")); loadCards(); }
      else failed(error);
    });
  });
  acts.appendChild(open); acts.appendChild(back);
  box.appendChild(acts);
  more.appendChild(el("div", "why", t("ui.next.card.handoverNote")));
  return box;
}

function credentialsCard(need, agent) {
  var box = cardBox("stuck", t("ui.next.card.credentials", { name: agent.name, title: need.title || "" }));
  (need.items || []).filter(function (item) { return item.state !== "present"; }).forEach(function (item) {
    box.appendChild(el("div", "", item.id + " — " + item.why));
  });
  if (canOperateInstallation()) {
    var link = el("button", "act", t("ui.next.card.credentialsOpen"));
    link.addEventListener("click", function () { openSettingsPane("team"); });
    box.appendChild(link);
  }
  return box;
}

/** Tool approvals waiting on this agent: rendered inline at the end of the thread next to the active step (INV-2545). */
function inlineApprovalCards(agent) {
  if (!agent) return [];
  return cards.approvals.filter(function (row) { return row.agentId === agent.id; }).map(function (row) { return approvalCard(row, agent); });
}

/**
 * What this agent waits on the person for that "Needs you" does not list, as cards in the waiting entry. A handed-over desktop and the
 * credentials a task lacks are listed (INV-2880): the entry for them is made from the list (listedEntries, next-dock-ui.ts), so the
 * pill and the sidebar count them once, together. What a template import lacks is no request: nothing on the host lists it, only this.
 */
function pendingCards(agent) {
  var mine = function (row) { return row.agentId === agent.id; }, out = [];
  var asks = secretAskCards(agent);
  asks.forEach(function (node) { out.push(node); }); // one card per AskSecret call (next-ask-ui.ts, INV-2496)
  if (secretListError && asks.length === 0) out.push(secretAskRefreshCard());
  Object.keys(cards.credentials).forEach(function (key) {
    if (key.indexOf("task:") !== 0 && mine(cards.credentials[key])) out.push(credentialsCard(cards.credentials[key], agent));
  });
  return out;
}

// ── Cards an agent draws itself (ShowUI). One per surface id; later messages update it in place. ──

function vendorReady(run) {
  if (window.A2UI) { run(); return; }
  cards.waiting.push(run);
  if (cards.vendor !== "idle") return;
  cards.vendor = "loading";
  var script = document.createElement("script");
  script.src = "/vendor/a2ui.js";
  script.onload = function () { cards.vendor = "ready"; var runs = cards.waiting; cards.waiting = []; runs.forEach(function (fn) { fn(); }); };
  script.onerror = function () { cards.vendor = "failed"; cards.waiting = []; if (next.view === "chat") render(); };
  document.head.appendChild(script);
}

function pressSurface(item, action) {
  if (!action || !action.name || !chat.agentId) return;
  var context = action.context && Object.keys(action.context).length ? ": " + JSON.stringify(action.context) : "";
  // The line the server parses a press from (show-ui.ts ACTION_LINE); the same in every language.
  var text = t("ui.next.card.actionLine", { name: JSON.stringify(String(action.name)), id: item.id, context: context }), now = Date.now();
  // The same press again within five seconds is somebody checking it landed, not a second choice.
  if (item.sent && item.sent.text === text && now - item.sent.at < 5000) return;
  item.sent = { text: text, at: now };
  item.done.textContent = t("ui.next.card.pressed", { name: action.name });
  // A card in an open topic answers in that topic: the work it was drawn for is recorded there.
  postJson("/api/prompt", { agent: chat.agentId, conversation: item.conversation, text: text, surfaceAction: { surface: item.id, name: action.name } }).catch(failed);
}

function mountSurface(item) {
  if (!window.A2UI || item.closed) return;
  if (!item.processor) {
    item.processor = new window.A2UI.MessageProcessor([window.A2UI.catalog], function (action) { pressSurface(item, action); }, { validationConfig: window.A2UI.validation });
    item.processor.onSurfaceDeleted(function () { item.closed = true; item.body.textContent = ""; });
  }
  var broke = null;
  while (item.applied < item.messages.length) {
    try { item.processor.processMessages([item.messages[item.applied]]); } catch (error) { broke = broke || error; }
    item.applied++;
  }
  // A redraw that does not hold is not allowed to replace a card that did (INV-3357): the person keeps what they saw.
  var kept = item.kept;
  item.kept = null;
  if (broke && kept) {
    console.warn("card " + item.id + " kept as drawn: its record does not draw (" + broke.message + ")");
    item.refused = JSON.stringify(item.messages);
    item.processor = kept.processor; item.surface = kept.surface; item.messages = kept.messages; item.applied = kept.applied;
  } else if (broke) item.done.textContent = broke.message;
  if (!item.surface) {
    var surface = item.processor.getSurface(item.id);
    if (!surface) return;
    item.surface = document.createElement("a2ui-surface");
    item.surface.surface = surface;
    item.body.replaceChildren(item.surface);
  }
  // Comments on the card's parts (INV-3346): marked again once the redraw has landed, by component id and row key.
  var notes = cardComments(item, chat.agentId);
  setTimeout(function () { if (notes.marks) notes.marks(); }, 60);
}

/** The card for a surface id, made once and kept: redrawing the thread moves the same node, it does not rebuild the card. */
function surfaceItem(id, title, conversation) {
  var where = conversation || chat.conversation, key = chat.agentId + "/" + where + "/" + id, item = cards.surfaces[key];
  if (!item) {
    item = cards.surfaces[key] = { id: id, conversation: where, messages: [], applied: 0, base: null, live: [], recorded: {}, node: el("div", "card-plain"), body: el("div", "card-ui", t("ui.next.card.drawing")), done: el("div", "why") };
    item.head = el("div", "card-head", title || "");
    item.node.appendChild(item.head); item.node.appendChild(item.body); item.node.appendChild(item.done);
  } else if (title) item.head.textContent = title;
  return item;
}

/**
 * Messages for a surface, by the ShowUI call that sent them (04-F19). The record gives each call's whole draw, in the
 * order the calls were made; a live event gives one call's new part. The card is the newest draw the page has from the
 * record, with the live parts of the calls made after it: each call is taken once from either source, and a draw the
 * page had not seen rebuilds the card from it. It was judged by the length of its list: a second call with as many
 * messages as the first was dropped after a reload, and a longer one skipped the messages the first had already counted.
 */
function feedSurface(id, title, messages, whole, conversation, callId) {
  var item = surfaceItem(id, title, conversation), got = (messages || []).slice();
  var call = callId || (whole ? "draw:" + JSON.stringify(got) : "live:" + item.live.length); // a record from before calls were named: its words name it
  var seen = item.recorded[call] || item.live.some(function (row) { return row.call === call; });
  if (whole && !item.recorded[call]) { item.recorded[call] = true; item.base = { call: call, messages: got }; }
  else if (!whole && !seen) item.live.push({ call: call, messages: got });
  surfaceSync(item);
  if (cards.vendor === "failed") item.body.textContent = t("ui.next.card.noVendor");
  else vendorReady(function () { mountSurface(item); });
  return item.node;
}

/** What the card should have processed: the newest draw from the record, then the live parts of the calls since. Started again when that is not what it has. */
function surfaceSync(item) {
  var base = item.base, after = base ? item.live.map(function (row) { return row.call; }).indexOf(base.call) + 1 : 0, want = base ? base.messages.slice() : [];
  item.live.slice(after).forEach(function (row) { if (!item.recorded[row.call]) want = want.concat(row.messages); });
  if (item.refused === JSON.stringify(want)) return; // tried, and it does not draw: the card stays as it is
  if (JSON.stringify(want.slice(0, item.messages.length)) !== JSON.stringify(item.messages)) {
    // What is showing is kept until the rebuild holds (mountSurface).
    if (item.surface && !item.closed) item.kept = { processor: item.processor, surface: item.surface, messages: item.messages, applied: item.applied };
    item.processor = null; item.surface = null; item.closed = false; item.applied = 0;
    if (!item.kept) item.body.textContent = t("ui.next.card.drawing");
  }
  item.messages = want;
}

function cardsEvent(event) {
  var kind = event.type;
  // What was put in front of the person is read (pageEvent, by the store's marks); what ended left by its id. An approval of
  // this conversation's agent that ended left a line in its thread (INV-2385).
  if (kind === "comments_changed") commentsChanged(event);
  else if (kind === "approval_settled" && event.agentId === chat.agentId && next.view === "chat") loadThread();
  else if (kind === "credentials_needed") { cards.credentials[event.key] = event; if (next.view === "chat") render(); }
  else if (kind === "credentials_covered") {
    // The task starts by itself: the store took its item out of "Needs you" (page-store.ts); the card goes in the same draw (INV-2880).
    delete cards.credentials[event.key];
    if (next.view === "chat") render();
  }
  else if (kind === "surface" && event.agentId === chat.agentId && (event.conversation || "main") === chat.conversation) {
    feedSurface(event.surfaceId, event.title, event.messages || [], false, event.conversation, event.toolUseId);
    chat.liveSurfaces[event.surfaceId] = true;
    if (next.view === "chat") render();
  }
}

function closeSplitMenus() {
  cards.splitOpen = "";
  Object.keys(store.ui.forms).forEach(function (key) { if (key.indexOf("more:") === 0) delete store.ui.forms[key]; }); // the work's "…" menu (next-stop-work-ui.ts)
  if (typeof localUi !== "undefined") localUi.always = "";
  document.querySelectorAll(".split-menu").forEach(function (node) { node.hidden = true; });
  document.querySelectorAll(".split-caret").forEach(function (node) { node.setAttribute("aria-expanded", "false"); });
}

function cardsStart() {
  loadCards();
  document.addEventListener("click", closeSplitMenus);
  document.addEventListener("keydown", function (event) { if (event.key === "Escape") closeSplitMenus(); });
  // The folders of this computer send no event when one connects or goes offline: their chips are read while they are on screen.
  // This is not a read of the cards; every card's ending is an event (INV-2853).
  setInterval(function () { if (document.visibilityState === "visible" && next.view === "chat" && localAvailable()) loadThisComputer(); }, 5000);
}
`;
