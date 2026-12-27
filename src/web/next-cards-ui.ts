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
import { NEXT_SPLIT_MENU_CSS, NEXT_SPLIT_MENU_JS } from "./next-split-menu-ui.ts";

export const NEXT_CARDS_CSS = `${NEXT_SPLIT_MENU_CSS}
/* A card the agent drew (docs/79): the elements' own look, in this page's words for the colours they name. */
.card-ui { --text-soft: var(--muted); --surface-2: var(--bg); --radius-md: 8px; --danger: var(--bad); --danger-soft: var(--bad-soft); --accent-strong: var(--accent); }
${showUiCss(".card-ui", ".card-ui")}
.card-ui a2ui-basic-row:has(a2ui-basic-button) { flex-wrap: wrap; }
.card-ui a2ui-basic-button, .card-ui .a2ui-button { max-width: 100%; overflow-wrap: anywhere; white-space: normal; }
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
`;

export const NEXT_CARDS_JS = `${NEXT_SPLIT_MENU_JS}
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
    main.type = "button"; caret.type = "button";
    caret.setAttribute("aria-label", t("ui.next.card.allowMore"));
    main.addEventListener("click", function () { approveScope("once"); });
    wireSplitMenu(caret, menu, typeof cards !== "undefined" && cards.splitOpen === approval.id, function (open) {
      if (typeof cards !== "undefined") cards.splitOpen = open ? approval.id : "";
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
  if (!action || !action.name || !item.agentId) return;
  var context = action.context && Object.keys(action.context).length ? ": " + JSON.stringify(action.context) : "";
  // The line the server parses a press from (show-ui.ts ACTION_LINE); the same in every language.
  var text = t("ui.next.card.actionLine", { name: JSON.stringify(String(action.name)), id: item.id, context: context }), now = Date.now();
  // Coalesce a double tap on this step. A refusal is immediately retryable. A lost receipt is not a reason to resend.
  var previous = item.sent;
  if (previous && previous.text === text && (previous.pending || now - previous.at < 5000)) return;
  var sent = item.sent = { text: text, pending: true, at: now };
  item.done.textContent = t("ui.next.chat.sending");
  function finish(message, retry) {
    if (item.sent !== sent) return; // another choice or the agent's next step already replaced it
    sent.pending = false;
    if (retry) item.sent = null;
    if (!item.broken) item.done.textContent = message;
  }
  return postJson("/api/prompt", { agent: item.agentId, conversation: item.conversation, text: text,
    surfaceAction: { surface: item.id, name: action.name } }, AbortSignal.timeout(30000)).then(function (reply) {
    finish(t(reply && reply.accepted ? "ui.next.card.pressed" : "ui.next.card.unknown"));
  }, function (error) {
    var refused = error.status >= 400 && error.status < 500 && error.data && error.data.error;
    finish(refused ? t("ui.next.failed", { error: refused }) : t("ui.next.card.unknown"), !!refused);
  });
}

/** The card for a surface id, made once and kept: redrawing the thread moves the same node, it does not rebuild the card. */
function surfaceItem(id, title, conversation, agentId) {
  var where = conversation || chat.conversation, who = agentId || chat.agentId, key = who + "/" + where + "/" + id, item = cards.surfaces[key];
  if (!item) {
    item = cards.surfaces[key] = { id: id, agentId: who, conversation: where, calls: [], live: [], known: {}, taken: [], refused: "",
      node: el("div", "card-plain"), body: el("div", "card-ui", t("ui.next.card.drawing")), done: el("div", "why") };
    item.done.setAttribute("role", "status");
    item.head = el("div", "card-head", title || "");
    item.node.appendChild(item.head); item.node.appendChild(item.body); item.node.appendChild(item.done);
  } else if (title) item.head.textContent = title;
  return item;
}

/**
 * A card is the ShowUI calls that made it, each known by its id (04-F19). A read of the conversation gives the calls the
 * record holds, in order: the first begins the card, each later one is what it changed (surface-calls.ts). A live event
 * gives one call as it is made. A card takes each call once, whichever told it first, so a read that says nothing new
 * leaves it, and what the person entered on it, as it is.
 */
function recordedSurface(surface, conversation, agentId) {
  var item = surfaceItem(surface.surfaceId, surface.title, conversation, agentId);
  if (surface.calls) {
    item.calls = surface.calls;
    var told = -1; // up to the newest the record holds, the record is what happened
    item.live.forEach(function (row, at) { if (surface.calls.some(function (known) { return known.call === row.call; })) told = at; });
    item.live = item.live.slice(told + 1);
    surface.calls.forEach(function (row) { item.known[row.call] = true; });
  }
  showSurface(item);
  return item.node;
}

function liveSurface(event) {
  var item = surfaceItem(event.surfaceId, event.title, event.conversation), call = event.toolUseId || "live:" + Object.keys(item.known).length;
  if (!item.known[call]) item.live.push({ call: call, messages: event.messages || [] });
  item.known[call] = true;
  showSurface(item);
}

function showSurface(item) {
  if (cards.vendor === "failed") item.body.textContent = t("ui.next.card.noVendor");
  else vendorReady(function () { mountSurface(item); });
}

/** Whether a call begins the card: what came before it is over. */
function surfaceBegins(row) { return !!(row.messages[0] && row.messages[0].createSurface); }

/** Which card this is, among those that had its id: the call that began it, also where the record gives only its last calls. */
function surfaceBegan(row) { return row.began || row.call; }

/** The calls that make the card what it is now: what the record holds, then what happened since, from where it last began. */
function surfaceCalls(item) {
  var calls = item.calls.concat(item.live), from = 0;
  calls.forEach(function (row, at) { if (surfaceBegins(row)) from = at; });
  return calls.slice(from);
}

/**
 * Brings a card to its calls. Usually the ones it has not taken come after those it has, and are given to it. When it
 * missed one in between, or the page was loaded again, it is built from the start, and what the person entered goes back
 * in where it was: after the last call they had seen, so a value the agent has changed since is the agent's (INV-3340).
 * A call they had not seen may stand before that one, or the record may no longer reach back to it: an entry then goes in
 * only where the agent's value is still the one it was entered over.
 */
function mountSurface(item) {
  if (!window.A2UI) return;
  var want = surfaceCalls(item), seen = item.taken, fresh = function (row) { return seen.indexOf(row.call) < 0; };
  var missing = want.filter(fresh), after = missing.length ? want.indexOf(missing[0]) : want.length, broke = null;
  var tried = JSON.stringify(want.map(function (row) { return row.call; }));
  // Built before the page knew who is here: once it does, what that person had entered goes in, unless they began anew.
  var again = item.early && settings.me && !surfaceEntries(item).length && keptEntries(item).entries.length > 0;
  if (settings.me) item.early = false;
  if ((missing.length || again) && item.refused !== tried) {
    // Each ShowUI redraw describes the whole tree. A2UI merges by id, so omitted nodes would be left as orphans.
    var layout = want.flatMap(function (row) { return row.messages; }).filter(function (message) { return message.updateComponents; }).pop();
    var shape = layout && JSON.stringify(layout.updateComponents.components.map(function (part) { return [part.id, part.component]; }));
    if (item.processor && !again && shape === item.shape && !missing.some(surfaceBegins) && want.slice(after).every(fresh)) broke = takeSurfaceCalls(item, missing, layout);
    else if (surfaceBegins(want[0])) {
      var was = { processor: item.processor, agent: item.agent, surface: item.surface, taken: seen, closed: item.closed, began: item.began };
      var entered = item.processor && !again ? { began: item.began, call: seen[seen.length - 1], entries: surfaceEntries(item) } : keptEntries(item);
      // The newest call the entries were made after; none when the card has begun again since: they were for another card.
      var at = entered.began === surfaceBegan(want[0]) ? 0 : -1;
      want.forEach(function (row, index) { if (row.call === entered.call || (!again && !fresh(row))) at = index; });
      startSurface(item); item.began = surfaceBegan(want[0]); item.early = !settings.me;
      broke = takeSurfaceCalls(item, want.slice(0, at + 1), layout);
      if (at >= 0) enterSurface(item, entered.entries);
      broke = takeSurfaceCalls(item, want.slice(at + 1), layout) || broke;
      // A redraw that does not hold is not allowed to replace a card that did (INV-3357): the person keeps what they saw.
      if (broke && was.surface && !was.closed) {
        console.warn("card " + item.id + " kept as drawn: its record does not draw (" + broke.message + ")");
        item.refused = tried; broke = null; missing = [];
        item.processor = was.processor; item.agent = was.agent; item.surface = was.surface; item.taken = was.taken; item.closed = was.closed; item.began = was.began;
      }
    }
    if (!broke && item.refused !== tried) item.shape = shape;
  }
  // A reread keeps the receipt. A different step carries its own selection in the card itself.
  if (!broke && item.sent && missing.length && item.refused !== tried) {
    item.sent = null;
    item.done.textContent = "";
  }
  if (broke) item.done.textContent = item.broken = broke.message;
  else if (item.broken && missing.length) { if (item.done.textContent === item.broken) item.done.textContent = ""; item.broken = ""; }
  if (item.closed) { item.body.textContent = ""; return; }
  if (!item.surface) {
    var surface = item.processor && item.processor.getSurface(item.id);
    if (!surface) return; // its beginning is not here yet: the read after the turn brings it
    item.surface = document.createElement("a2ui-surface");
    item.surface.surface = surface;
  }
  if (item.shown !== item.surface) { item.shown = item.surface; item.body.replaceChildren(item.surface); }
  // Comments on the card's parts (INV-3346): marked again once the redraw has landed, by component id and row key.
  var notes = cardComments(item, item.agentId);
  setTimeout(function () { if (notes.marks) notes.marks(); }, 60);
}

/** Two processors: the one the person sees and works on, and one given only the agent's data, to tell theirs from the agent's. */
function startSurface(item) {
  item.processor = new window.A2UI.MessageProcessor([window.A2UI.catalog], function (action) { pressSurface(item, action); }, { validationConfig: window.A2UI.validation });
  item.agent = new window.A2UI.MessageProcessor([window.A2UI.catalog], function () {}, { validationConfig: window.A2UI.validation });
  item.processor.onSurfaceDeleted(function () { item.closed = true; });
  item.surface = null; item.taken = []; item.closed = false;
}

function takeSurfaceCalls(item, calls, layout) {
  var broke = null;
  calls.forEach(function (row) {
    row.messages.forEach(function (message) {
      // A read can cover several redraws. Only the final tree matters, but every data edit still applies.
      if (message.updateComponents && message !== layout) return;
      try { item.processor.processMessages([message]); if (!message.updateComponents) item.agent.processMessages([message]); } catch (error) { broke = broke || error; }
    });
    item.taken.push(row.call);
  });
  return broke;
}

/** What a card's data holds at a path, as one of its two processors has it. */
function surfaceData(item, processor, path) { var surface = processor.getSurface(item.id); return surface && surface.dataModel ? surface.dataModel.get(path) : undefined; }

/** What the person has entered on a card, where its data is not what the agent's calls left, and the agent's value it was entered over. */
function surfaceEntries(item) {
  var out = [];
  (function walk(agents, now, path) {
    var both = agents && now && typeof agents === "object" && typeof now === "object" && Array.isArray(agents) === Array.isArray(now) && (!Array.isArray(now) || now.length === agents.length);
    if (both) Object.keys(now).forEach(function (key) { if (key !== "") walk(agents[key], now[key], path + "/" + key.replace(/~/g, "~0").replace(/\\//g, "~1")); });
    else if (path && now !== undefined && JSON.stringify(agents) !== JSON.stringify(now)) out.push({ path: path, value: now, over: agents });
  })(surfaceData(item, item.agent, "/"), surfaceData(item, item.processor, "/"), "");
  return out;
}

function enterSurface(item, entries) {
  entries.forEach(function (entry) {
    if (JSON.stringify(surfaceData(item, item.agent, entry.path)) !== JSON.stringify(entry.over)) return;
    try { item.processor.processMessages([{ version: "v0.9", updateDataModel: { surfaceId: item.id, path: entry.path, value: entry.value } }]); }
    catch (error) { console.warn("card " + item.id + ": an entry has no place on it now (" + error.message + ")"); }
  });
}

/** Where a card's entries wait while this tab loads the page again. */
function entriesKey(item) { return "lumen-card:" + JSON.stringify([item.agentId, item.conversation, item.id]); }

/** Whether a card hides what is typed on it: such a card's entries are not kept, nor put on one that came to hide them. */
function surfaceHides(item) {
  return surfaceCalls(item).some(function (row) {
    return row.messages.some(function (message) { return !!message.updateComponents && message.updateComponents.components.some(function (part) { return part.variant === "obscured"; }); });
  });
}

function keptEntries(item) {
  try { var kept = JSON.parse(sessionStorage.getItem(entriesKey(item))); if (kept && Array.isArray(kept.entries) && settings.me && kept.who === (settings.me.principalId || "") && !surfaceHides(item)) return kept; } catch (error) {}
  return { call: "", entries: [] };
}

/** The page is going away: what is entered is kept for this tab and this person, as somebody else may sign in here next. Never what was typed where the card hides it. */
function keepEntries() {
  Object.keys(cards.surfaces).forEach(function (key) {
    var item = cards.surfaces[key];
    if (!item.processor || item.early) return;
    var entries = item.closed || surfaceHides(item) ? [] : surfaceEntries(item);
    try {
      if (entries.length) sessionStorage.setItem(entriesKey(item), JSON.stringify({ who: (settings.me && settings.me.principalId) || "", began: item.began, call: item.taken[item.taken.length - 1], entries: entries }));
      else sessionStorage.removeItem(entriesKey(item));
    } catch (error) {}
  });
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
    liveSurface(event);
    chat.liveSurfaces[event.surfaceId] = true;
    if (next.view === "chat") render();
  }
}

function cardsStart() {
  loadCards();
  window.addEventListener("pagehide", keepEntries);
  document.addEventListener("click", closeSplitMenus);
  document.addEventListener("keydown", function (event) { if (event.key === "Escape") closeSplitMenus(); });
  // The folders of this computer send no event when one connects or goes offline: their chips are read while they are on screen.
  // This is not a read of the cards; every card's ending is an event (INV-2853).
  setInterval(function () { if (document.visibilityState === "visible" && next.view === "chat" && localAvailable()) loadThisComputer(); }, 5000);
}
`;
