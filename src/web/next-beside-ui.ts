/**
 * What is read beside the conversation (INV-3532, INV-3533): the middle is always the agent's main conversation, and a
 * background run, a timed task or one run of it, or a teammate's work on a request is read on the right, with a line over
 * it that goes back to where it was opened from.
 *
 * `chat` is the conversation in the middle and nothing here writes to it. Each session open on the right is a layer of its
 * own — its target, its record, its live words — and the layers are kept per agent and per tab (screen2.places): opening
 * from inside a layer puts another on top, and back takes the top one off. The thread itself is drawn by the same
 * drawEntries as the middle. What is typed to a timed task is next-beside-say-ui.ts.
 */
export const NEXT_BESIDE_CSS = `
.beside-bar { position: sticky; top: -12px; z-index: 1; display: flex; align-items: center; gap: 8px; min-width: 0; flex: none;
  margin: -12px -12px 0; padding: 8px 12px; background: var(--surface); border-bottom: 1px solid var(--border); font-size: 13px; }
.beside-back { flex: none; max-width: 60%; border: 0; background: none; padding: 4px 6px 4px 0; font: inherit; color: var(--accent); cursor: pointer;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.beside-here { flex: 1; min-width: 0; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.beside-from { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; color: var(--muted); font-size: 12.5px; }
.beside-session { display: flex; flex-direction: column; gap: 12px; min-width: 0; }
.sidechat-link { display: block; max-width: 100%; margin-top: 6px; text-align: start; overflow-wrap: anywhere; }
.beside-from .why { min-width: 0; overflow-wrap: anywhere; }
.beside-session .thread, .beside-session .fork-pane, .beside-session .run-head { width: 100%; }
.beside-session .fork-pane, .beside-session .run-head { margin-bottom: 0; }
.beside-live { display: flex; flex-direction: column; gap: 12px; } .beside-live[hidden] { display: none; }
[data-opened="1"] { border-color: var(--accent); box-shadow: 0 0 0 1px var(--accent); }
.opened-mark { flex: none; margin-left: 6px; font-size: 11.5px; font-weight: 500; color: var(--accent); }
.beside-flash { animation: beside-flash 1.6s ease-out; border-radius: 10px; }
@keyframes beside-flash { 0%, 60% { outline: 2px solid var(--accent); outline-offset: 3px; } 100% { outline: 2px solid transparent; outline-offset: 3px; } }
@media (prefers-reduced-motion: reduce) { .beside-flash { animation: none; outline: 2px solid var(--accent); outline-offset: 3px; } }
`;

export const NEXT_BESIDE_JS = `
/** What is open beside one agent's conversation: a stack of sessions for each tab. Kept while the page is, for each agent. */
function besidePlace(agentId) { return screen2.places[agentId] || (screen2.places[agentId] = { tab: "", open: {} }); }
function besideStack(agentId, tab) { var open = besidePlace(agentId).open; return open[tab] || (open[tab] = []); }
/** The session on top for this agent on the tab being shown, or null where the tab shows its own list. */
function besideTop(agent) { return agent ? besideStack(agent.id, screen2.tab).slice(-1)[0] || null : null; }
/** The session a person can see on the right now, or null. */
function besideShown() { return screen2.open && next.view === "chat" ? besideTop(next.agents[chat.agentId]) : null; }
function besideAll() {
  var out = [];
  Object.keys(screen2.places).forEach(function (home) { var open = screen2.places[home].open; Object.keys(open).forEach(function (tab) { out = out.concat(open[tab]); }); });
  return out;
}
function besideHolds(layer) { return besideStack(layer.home, layer.tab).indexOf(layer) >= 0; }

/** Whether a conversation is one that is read on the right: any but the agent's main one and its topics, which are drawn in it. */
function isSideThread(id) { return (id || "").indexOf("sidechat-") === 0; }
function sidePointOf(id) { return id.split("-")[1]; }
function openSidechat(entry, id) {
  var conversation = id || "sidechat-" + entry.sidePoint + "-" + newMessageId();
  besideOpen(chat.agentId, conversation, { source: entry.text });
  var input = $("screen-say").querySelector("textarea");
  if (input && !watchOnly()) input.focus({ preventScroll: true });
}
function sidechatLinks(node, entry) {
  node.dataset.sidePoint = entry.sidePoint;
  (entry.sidechats || []).forEach(function (row, index) {
    var title = t("ui.next.msg.sidechat") + " " + (index + 1) + (row.title ? " · " + clip(row.title, 44) : "");
    var link = el("button", "act sidechat-link", "↳ " + title);
    link.type = "button"; link.dataset.opens = besideId(chat.agentId, row.id, "");
    link.addEventListener("click", function () { openSidechat(entry, row.id); });
    node.appendChild(link);
  });
}
function sidechatHead(layer) {
  var point = sidePointOf(layer.conversation);
  var entry = chat.entries.find(function (row) { return row.sidePoint === point; });
  var source = entry ? entry.text : layer.about.source;
  var from = el("div", "beside-from"), go = el("button", "act", t("ui.next.screen.locate"));
  from.appendChild(el("span", "why", t("ui.next.msg.sideFrom") + (source ? " · " + clip(source, 72) : "")));
  go.type = "button"; go.dataset.locate = "1"; go.addEventListener("click", function () { besideLocate(layer); });
  from.appendChild(go);
  return from;
}
function besideOwn(conversation) { return /^(sidechat-|fork\\/|routine\\/|peer-)/.test(conversation || ""); }
function besideTabOf(conversation) { return (conversation || "").indexOf("routine/") === 0 ? "routines" : "out"; }
/** What names an open session on whatever opens it (data-opens): whose it is, the conversation, and for one run of a timed task the run. */
function besideId(agentId, conversation, run) { return JSON.stringify([agentId, conversation, String(run || "")]); }
/** What names a request to a teammate on its card and in the list: the conversation it was taken up in is known only once it is asked for. */
function besideAskId(asked) { return "ask:" + (asked.id || asked.toId + ":" + asked.text); }

/** A session on the right, not read yet. */
function besideLayer(home, tab, agentId, conversation, about) {
  var run = about && about.run ? String(about.run.run || "") : "";
  return { id: besideId(agentId, conversation, run), home: home, tab: tab, agentId: agentId, conversation: conversation, run: run, about: about || {},
    entries: [], forks: [], live: null, pending: [], cursor: null, read: null, installed: null, again: false, stale: false, placed: false };
}
/** Whether the host's own record of this run says it was done in the conversation this page is of. An address only claims it, and so is not enough to say anything there. */
function besideRunHere(layer) { var run = layer.about.run; return runHasPage(run) && run.agentId === layer.agentId && run.conversation === layer.conversation; }
/** A run's record names whose it is and where it was done, and that is what the page is of from then on, whatever it was opened as. */
function besideRunIs(layer, run) {
  layer.about.run = run;
  if (!runHasPage(run) || besideRunHere(layer)) return;
  layer.agentId = run.agentId; layer.conversation = run.conversation; layer.id = besideId(run.agentId, run.conversation, layer.run);
}

/**
 * An address says which request a teammate's work answers. That is only a claim: until the host's record of what the teammate
 * heard names this very conversation, the page is not called by the request's words nor leads to its card, and never when it
 * names another. The same record a press on the card asks for (openDelegation).
 */
function besideClaim(layer) {
  var claim = layer.about.claim;
  if (!claim || claim.out) return;
  claim.out = true;
  getJson("/api/conversations?agent=" + encodeURIComponent(layer.agentId) + "&heard=" + encodeURIComponent(claim.id)).then(function (got) {
    var row = (got.conversations || [])[0], about = layer.about;
    if (about.claim !== claim) return;
    delete about.claim;
    if (row && row.id === layer.conversation && !about.asked) { about.askedId = claim.id; about.asked = besideAskId({ id: claim.id }); about.askedIn = claim.from; }
    if (besideHolds(layer)) renderScreen();
  }, function () { claim.out = false; }); // not known: asked again with the next read
}

/**
 * Opens a session on the right. "from" is the layer it was opened from inside of: it then goes on top of that one, and back
 * leads there. Opened from anywhere else it stands on its tab's list. The same session asked for again is the one already open.
 * "at" is the tab an address names (a reload): nobody pressed anything, so the keyboard stays where it is.
 */
function besideOpen(agentId, conversation, about, from, at) {
  screenArrive();
  var home = chat.agentId, inside = !!from && from.home === home && besideHolds(from), tab = inside ? from.tab : at || besideTabOf(conversation);
  var stack = besideStack(home, tab), run = about && about.run ? String(about.run.run || "") : "", id = besideId(agentId, conversation, run);
  if (inside) stack.length = stack.indexOf(from) + 1;
  else stack.length = stack[0] && stack[0].id === id ? 1 : 0;
  var layer = stack[stack.length - 1];
  if (layer && layer.id === id) Object.keys(about || {}).forEach(function (key) { if (layer.about[key] === undefined || key === "question" || key === "landing") layer.about[key] = about[key]; });
  else { layer = besideLayer(home, tab, agentId, conversation, about); stack.push(layer); besideRead(layer); }
  besideClaim(layer);
  layer.focus = !at; layer.landed = false;
  if (typeof closePanel === "function" && typeof panel !== "undefined" && panel.taskId) closePanel(); // a work's panel stands where this is read
  screen2.open = true; screen2.tab = tab;
  renderScreen();
}
/** One step back: to the session this was opened from, else to the tab's list. */
function besideBack() {
  var layer = besideShown();
  if (!layer) return;
  besideStack(layer.home, layer.tab).pop();
  if (layer.tab === "out" && typeof sideOutStale === "function") sideOutStale(layer.home); // the list may have changed while it was covered
  renderScreen();
}

/** The timed task a session is of: what it was opened with, and its name once the schedules are read, which a reload has not done. */
function besideRoutine(layer) {
  var had = layer.about.routine || { slug: layer.conversation.split("/").slice(1).join("/") };
  if (had.name) return had;
  if (!settings.routines) sideRoutinesRead({ id: layer.home });
  var matches = (settings.routines || []).filter(function (row) {
    return row.slug === had.slug && row.runnerId === layer.agentId && (!had.boxId || row.boxId === had.boxId);
  });
  // A refresh can change which schedules match. Keep the address separate from the displayed name.
  return matches.length === 1 ? Object.assign({}, matches[0], had) : had;
}
function besideName(layer) {
  if (isSideThread(layer.conversation)) return t("ui.next.msg.sidechat");
  var asked = !layer.about.label && layer.about.asked ? delegationNamed(layer.about.asked) : null; // after a reload the conversation says what was asked
  if (asked) layer.about.label = delegationLabel(asked);
  if (layer.about.label) return layer.about.label;
  if (besideTabOf(layer.conversation) === "routines") {
    var routine = besideRoutine(layer), name = routine.name || routine.slug || "";
    return layer.run && layer.about.run.at ? name + " · " + runWhen(layer.about.run.at) : name;
  }
  var fork = layer.about.fork;
  if (fork) return clip(fork.title || fork.brief || "", 60);
  nameConversation(layer.agentId, layer.conversation, renderScreen);
  return conversationLabel(layer.conversation);
}
/** Whether what happens in the conversation now is a later run's than the one being read. */
function besidePast(layer) { return !!layer.run && nextRunKind(layer.about.run.outcome) !== "running"; }

/**
 * Reads a layer's record: one run of a timed task from the run's own record, a teammate's work as it was done, any other
 * conversation as a conversation is read. While a conversation's read is out, what happens in it waits: the snapshot says how
 * things stood at its cursor, and only what came after it is applied over it, so no word is lost and none is said twice.
 */
function besideRead(layer) {
  layer.stale = false;
  if (layer.read && layer.read.state === "loading") { layer.again = true; return; }
  if (layer.read) { layer.read.again(); return; }
  var still = function () { return besideHolds(layer); };
  pageRead(layer, "read", function () {
    layer.pending = []; besideClaim(layer);
    if (layer.run) return getJson("/api/schedules/runs/process?" + besideRunQuery(layer));
    var whole = "&agent=" + encodeURIComponent(layer.agentId) + "&conversation=" + encodeURIComponent(layer.conversation);
    if (layer.about.originalIndex !== undefined) whole += "&originalIndex=" + encodeURIComponent(layer.about.originalIndex);
    return getJson("/api/transcript?sync=1" + (layer.agentId === layer.home && layer.conversation.indexOf("peer-") !== 0 ? "&sent=1&requests=1&unread=1" : "") + whole);
  }, still, function () {
    var state = layer.read && layer.read.state;
    if (state === "ready" && layer.installed !== layer.read.value) { layer.installed = layer.read.value; besideInstall(layer, layer.read.value); }
    if (state !== "loading") {
      var waited = layer.pending; layer.pending = [];
      waited.forEach(function (row) { besideApply(layer, row.event, row.cursor); });
      if (layer.again) { layer.again = false; besideRead(layer); return; }
    }
    renderScreen();
  });
  // What the results ledger holds of a run is its own read, said as it stands over the thread (next-run-ui.ts).
  if (layer.run) pageRead(layer.about, "delivered", function () {
    return getJson("/api/schedules/results?" + besideRunQuery(layer) + "&limit=1").then(function (held) { return (held.results || [])[0] || null; });
  }, still, renderScreen);
}
function besideRunQuery(layer) {
  var routine = layer.about.routine || {};
  return "slug=" + encodeURIComponent(routine.slug || "") + "&boxId=" + encodeURIComponent(routine.boxId || "") + "&run=" + encodeURIComponent(layer.run);
}
/** Reads it again now where it can be seen, else when it is come back to. */
function besideStale(layer) { if (besideShown() === layer) besideRead(layer); else layer.stale = true; }

function besideInstall(layer, got) {
  if (isSideThread(layer.conversation)) sidechatUsageRead(layer);
  var list = Array.isArray(got) ? got : got.entries || [];
  if (layer.run && got.run) besideRunIs(layer, got.run);
  // Each entry says whose it is and where: what is drawn of it later (its files, its calls, a path in it) is asked of that conversation.
  list.forEach(function (entry) { entry.agentId = layer.agentId; entry.conversation = layer.conversation; });
  layer.entries = sessionIsBackground(layer.conversation) ? forkWordsOnly(list) : list;
  if (layer.run) {
    layer.about.elsewhere = !!got.elsewhere; layer.about.inferred = !!got.inferred; layer.about.coverage = got.coverage || ""; layer.about.brief = got.brief || "";
    if (besidePast(layer)) layer.live = null;
    return;
  }
  layer.cursor = chatCursor(got.cursor);
  layer.live = got.live ? Object.assign({}, got.live) : null;
  if (layer.live) layer.live.doing = forkDoingText(layer.live.doing);
  (got.forks || []).forEach(function (fork) { besideForkIs(layer, fork); });
  if (typeof besideHeard === "function") besideHeard(layer);
  if (layer.agentId === layer.home && besideShown() === layer && chatVisible() && chatUnread(next.agents[layer.agentId], layer.conversation)) {
    // looked at, as a conversation in the middle is (seeChat)
    postJson("/api/agents/viewed", { id: layer.agentId, conversation: layer.conversation }, undefined, { keepEdits: true }).then(function () { readAgain(["state"]); }, function () {});
  }
}
/** One background run as it stands now: the layer's own, or one sent out of it. An older record does not replace a later one. */
function besideForkIs(layer, fork) {
  if (fork.child === layer.conversation) { layer.about.fork = forkLater(layer.about.fork, fork); return; }
  if (fork.parent !== layer.conversation) return;
  var held = layer.forks.filter(function (one) { return one.id === fork.id; })[0];
  layer.forks = held ? layer.forks.map(function (one) { return one === held ? forkLater(held, fork) : one; }) : layer.forks.concat([fork]);
}

/** An event of the stream, given to every session open on the right that it is about. The middle is told separately (chatEvent). */
function besideEvent(event, cursor) {
  if (!event) return;
  besideAll().forEach(function (layer) {
    if (event.type === "reset") { layer.live = null; besideStale(layer); return; }
    if (event.agentId !== layer.agentId) return;
    var ofRun = event.type === "fork_update" && event.fork && (event.fork.child === layer.conversation || event.fork.parent === layer.conversation);
    if (!ofRun && (event.conversation || "main") !== layer.conversation) return;
    if (besidePast(layer)) return;
    // A run's own record has no place in the stream to be replayed from: what happens meanwhile is applied as it comes.
    if (!layer.run && layer.read && layer.read.state === "loading") layer.pending.push({ event: event, cursor: cursor });
    else besideApply(layer, event, cursor);
  });
}
function besideApply(layer, event, cursor) {
  var at = chatCursor(cursor), read = layer.cursor;
  if (at && read && at.epoch === read.epoch && at.seq <= read.seq) return; // the record already holds it
  var kind = event.type, live = layer.live;
  if (kind === "fork_update") { besideForkIs(layer, event.fork); renderScreen(); return; }
  if ((kind === "turn_failed" || kind === "turn_interrupted") && (event.scope || event.conversation === undefined)) return; // of no turn here (chatEvent)
  if (kind === "turn_started") {
    storeStopOver(store, layer.agentId, layer.conversation);
    layer.live = { text: "", doing: "", turnId: event.turnId, executionId: event.executionId };
  } else if (kind === "text" && typeof event.delta === "string") {
    if (!live) live = layer.live = { text: "", doing: "" };
    if (!live.at) live.at = event.at;
    live.text = (live.text || "") + (event.hostNotice === "empty_output" ? t("ui.next.chat.ended.empty") : event.delta); besideSoon(); return;
  } else if (kind === "retrying" && live && event.discardPartial) {
    live.text = ""; delete live.at;
  } else if (kind === "tool_start") {
    besideSaid(layer, { aside: true, live: true });
    layer.live = { text: "", doing: forkDoingText(event.phrase) || event.tool || "", step: true, turnId: live && live.turnId, executionId: live && live.executionId };
  } else if (kind === "turn_finished" || kind === "turn_failed" || kind === "turn_interrupted") {
    besideSaid(layer, {}); layer.live = null; storeStopOver(store, layer.agentId, layer.conversation); besideStale(layer);
  } else if (kind === "surface" || storeRecordEvent(kind)) { besideStale(layer); return; }
  else return;
  if (layer.live && !layer.live.executionId && event.executionId && (!layer.live.turnId || layer.live.turnId === event.turnId)) layer.live.executionId = event.executionId;
  renderScreen();
}
/** What it was saying stays said until the record that holds it is read. */
function besideSaid(layer, more) {
  var text = layer.live && String(layer.live.text || "").trim();
  if (text && sessionIsBackground(layer.conversation)) text = forkVisibleText(text, true);
  if (text) layer.entries = layer.entries.concat([Object.assign({ kind: "text", role: "assistant", text: text, messageAt: layer.live.at, agentId: layer.agentId, conversation: layer.conversation }, more)]);
}
/** Words as they come are drawn at most once a frame, and only they are: the record above keeps its folds and what the reader selected. */
function besideSoon() {
  if (screen2.layerFrame) return;
  screen2.layerFrame = requestAnimationFrame(function () {
    screen2.layerFrame = 0;
    var layer = besideShown(), body = $("screen-body"), old = body && body.querySelector("[data-beside-live]");
    if (!layer) return;
    if (!old || body.firstChild.dataset.beside !== layer.id) { renderScreen(); return; }
    var atEnd = besideAtEnd(body);
    old.replaceWith(besideLive(layer));
    if (atEnd) body.scrollTop = body.scrollHeight;
  });
}
function besideAtEnd(body) { return body.scrollHeight - body.scrollTop - body.clientHeight < 80; }

/** What it is saying and doing now, or an empty place for it. */
function besideLive(layer) {
  var box = el("div", "beside-live"), live = layer.live, agent = next.agents[layer.agentId] || {};
  box.dataset.besideLive = "1"; box.hidden = !live;
  if (!live) return box;
  var words = sessionIsBackground(layer.conversation) ? forkVisibleText(live.text, true) : live.text;
  if (words) box.appendChild(bubble({ role: "assistant", text: words, messageAt: live.at, agentId: layer.agentId, conversation: layer.conversation }, true));
  var bar = el("div", "livebar");
  bar.appendChild(el("span", "dot"));
  bar.appendChild(el("span", "live-text", storeStopping(store, layer.agentId, layer.conversation) ? t("ui.next.chat.stopping")
    : live.doing ? t("ui.next.chat.doingStep", { step: live.doing }) : t("ui.next.chat.working", { name: agent.name || "" })));
  box.appendChild(bar);
  return box;
}

function besideThread(layer) {
  var thread = el("div", "thread"), entries = typeof besideSent === "function" ? besideSent(layer) : layer.entries;
  drawEntries(thread, entries, null, layer.conversation, layer);
  if (typeof besideWaits === "function") besideWaits(layer).forEach(function (card) { thread.appendChild(card); }); // what waits on the person in it (next-beside-say-ui.ts)
  thread.appendChild(besideLive(layer));
  if (layer.forks.length) {
    var strip = el("div", "fork-strip");
    layer.forks.forEach(function (fork) { strip.appendChild(renderForkChip(fork, function () { openForkPage(fork, layer); })); });
    thread.appendChild(strip);
  }
  return thread;
}

/** What stands over the record: what the run is, where it came from, and the way to that place in the conversation in the middle. */
function besideHead(layer) {
  if (isSideThread(layer.conversation)) return [sidechatHead(layer)].concat(sidechatUsage(layer));
  var out = [], about = layer.about, first = besideStack(layer.home, layer.tab)[0] === layer, agent = next.agents[layer.agentId];
  // Only for what the main conversation holds a card of: anything else came from the session the back line names, or from a list.
  if (first && (about.asked ? about.askedIn === "main" : about.fork && about.fork.parent === "main")) {
    var from = el("div", "beside-from", t("ui.next.screen.fromMain")), go = el("button", "act", t("ui.next.screen.locate"));
    go.type = "button"; go.dataset.locate = "1";
    go.addEventListener("click", function () { besideLocate(layer); });
    from.appendChild(go); out.push(from);
  }
  if (layer.run && pageReadHas(layer.read)) {
    out.push(runHead(about));
    var whole = el("button", "act", t("ui.next.session.whole"));
    whole.type = "button"; whole.dataset.whole = "1";
    whole.addEventListener("click", function () { besideOpen(layer.agentId, layer.conversation, { routine: about.routine }, layer); });
    var line = el("div", "beside-from"); line.appendChild(whole); out.push(line);
  }
  if (about.fork) out.push(forkHead(agent, about.fork));
  return out;
}
/** Brings what opened this into view in the middle, and marks it for a moment. Nothing else of the middle changes. */
function besideLocate(layer) {
  sideAway();
  var view = $("view"), node = Array.prototype.filter.call(view.querySelectorAll("[data-opens]"), function (one) { return besideIs(layer, one.dataset.opens); })[0];
  if (isSideThread(layer.conversation)) node = Array.from(view.querySelectorAll("[data-side-point]")).find(function (one) { return one.dataset.sidePoint === sidePointOf(layer.conversation); });
  if (!node) { toast(t("ui.next.screen.locateGone")); return; }
  node.scrollIntoView({ block: "center" });
  if (typeof syncChatScrollMode === "function") syncChatScrollMode(view, "reading");
  if (typeof chatStay === "function") chatStay();
  next.scrollTop = view.scrollTop;
  node.classList.add("beside-flash");
  setTimeout(function () { node.classList.remove("beside-flash"); }, 1700);
}

/** Whether a name on a card or a row is this session's. */
function besideIs(layer, id) { return layer.id === id || (!!layer.about.asked && layer.about.asked === id); }
/** Marks, in the conversation and in the lists, what is open on the right: the same mark in both places, gone from both together. */
function besideMarks() {
  if (typeof document === "undefined" || !document.querySelectorAll) return;
  document.querySelectorAll("[data-opens]").forEach(besideMark);
}
/** The same for one card or row. Whatever builds one marks it: the conversation draws its cards again without the right side drawing. */
function besideMark(node) {
  var open = screen2.open && chat.agentId ? besidePlace(chat.agentId).open : {};
  var on = Object.keys(open).some(function (tab) { var top = open[tab][open[tab].length - 1]; return !!top && besideIs(top, node.dataset.opens); });
  var mark = node.querySelector(".opened-mark");
  if (on) node.dataset.opened = "1"; else delete node.dataset.opened;
  if (on && !mark) node.appendChild(el("span", "opened-mark", t("ui.next.screen.opened"))); else if (!on && mark) mark.remove();
}

/**
 * Draws the session on top into the pane. Redrawn whenever something changes, so what the reader has open, where they are
 * and what holds the keyboard are put back; somebody reading the end is kept at the end. A session is first shown at its
 * end, one run of a timed task at its beginning; one come back to is where it was left (renderScreen).
 */
function besideDraw(body, layer) {
  var was = body.firstChild, same = !!was && !!was.dataset && was.dataset.beside === layer.id;
  var kept = same ? keepEdits(body) : null, top = body.scrollTop, atEnd = same && besideAtEnd(body), ready = pageReadHas(layer.read);
  var onBack = same && !!document.activeElement && document.activeElement.className === "beside-back";
  var box = el("section", "beside-session"), bar = el("div", "beside-bar"), stack = besideStack(layer.home, layer.tab), under = stack[stack.indexOf(layer) - 1];
  box.dataset.beside = layer.id;
  var back = el("button", "beside-back", "‹ " + t("ui.next.screen.backTo", { where: under ? besideName(under) : t("ui.next.screen." + layer.tab) }));
  if (isSideThread(layer.conversation) && !under) back.textContent = "‹ " + t("ui.next.msg.sideBack");
  back.type = "button"; back.title = back.textContent;
  back.addEventListener("click", function () {
    if (isSideThread(layer.conversation) && !under) { screen2.open = false; renderScreen(); }
    else besideBack();
  });
  bar.appendChild(back); bar.appendChild(el("span", "beside-here", besideName(layer))); box.appendChild(bar);
  besideHead(layer).forEach(function (node) { box.appendChild(node); });
  var unread = pageReadNote(layer.read);
  if (unread && (layer.read.state === "failed" || !ready)) box.appendChild(unread);
  box.appendChild(besideThread(layer));
  var note = sessionIsBackground(layer.conversation) ? t("ui.next.session.backgroundNote") : layer.about.asked || layer.conversation.indexOf("peer-") === 0
    ? t("ui.next.session.askedNote", { name: (next.agents[layer.agentId] || {}).name || "" }) : "";
  if (note) box.appendChild(el("p", "session-note", note));
  body.replaceChildren(box);
  if (kept) restoreEdits(body, kept);
  if (!layer.placed) { body.scrollTop = layer.run ? 0 : body.scrollHeight; layer.placed = ready; }
  else body.scrollTop = atEnd ? body.scrollHeight : top;
  if (ready && !layer.landed) { layer.landed = true; besideLand(body, layer); }
  if (layer.focus || onBack) { layer.focus = false; back.focus({ preventScroll: true }); }
}
/** What a press asked this session to show: a question that waits in it, or the message a teammate's request came as. Once per press. */
function besideLand(body, layer) {
  var want = layer.about.landing, node = null;
  if (layer.about.originalIndex !== undefined) {
    delete layer.about.originalIndex; node = body.querySelector("[data-anchored]");
    if (!node) { toast(t("ui.next.archive.missing")); return; }
  }
  else if (layer.about.question) node = Array.prototype.filter.call(body.querySelectorAll("[data-question-id]"), function (one) { return one.dataset.questionId === layer.about.question; })[0];
  else if (want) {
    var at = delegationAt(layer.entries, want.from, want.text), key = at < 0 ? "" : "peer:" + layer.conversation + ":" + (layer.entries[at].at || at);
    node = key && Array.prototype.filter.call(body.querySelectorAll("details.fold"), function (one) { return one.dataset.foldKey === key; })[0];
    if (node) node.open = true;
    else if (layer.conversation === "main") toast(t("ui.next.session.delegationNotFound", { name: want.to })); // its own conversation opens with the request
  }
  if (!node) return;
  node.classList.add("landed"); node.scrollIntoView({ block: "center" });
}
`;
