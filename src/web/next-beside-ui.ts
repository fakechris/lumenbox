/**
 * A session read beside the conversation (INV-3532): the middle stays the agent's main conversation, and what was opened
 * from a list on the right is read on the right, with a line over it that goes back to where it was opened from.
 *
 * `chat` is the conversation in the middle and nothing here writes to it. Each session open on the right is a layer of its
 * own — its target, its record, its live words, its place in the reading — kept in one stack (screen2.layers): opening from inside a layer
 * puts another on top, and back takes the top one off. The thread itself is drawn by the same drawEntries as the middle.
 */
export const NEXT_BESIDE_CSS = `
.beside-bar { position: sticky; top: -12px; z-index: 1; display: flex; align-items: center; gap: 8px; min-width: 0; flex: none;
  margin: -12px -12px 0; padding: 8px 12px; background: var(--surface); border-bottom: 1px solid var(--border); font-size: 13px; }
.beside-back { flex: none; max-width: 60%; border: 0; background: none; padding: 4px 6px 4px 0; font: inherit; color: var(--accent); cursor: pointer;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.beside-here { flex: 1; min-width: 0; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.beside-session { display: flex; flex-direction: column; gap: 12px; min-width: 0; }
.beside-session .thread, .beside-session .fork-pane { width: 100%; }
.beside-session .fork-pane { margin-bottom: 0; }
.beside-live { display: flex; flex-direction: column; gap: 12px; } .beside-live[hidden] { display: none; }
`;

export const NEXT_BESIDE_JS = `
/** The session on top for this agent on this tab, or null: another agent's layers, or another tab's, are not what is shown. */
function besideTop(agent) {
  var top = screen2.layers[screen2.layers.length - 1];
  if (!top || !agent || screen2.layers[0].agentId !== agent.id) return null;
  return top.tab === screen2.tab ? top : null;
}
function besideKey(layer) { return JSON.stringify([layer.depth, layer.agentId, layer.conversation]); }
function besideName(layer) { return layer.about.label || conversationLabel(layer.conversation); }

/** Opens a session on the right, over what is there now. The place in what it covers is kept for the way back. */
function besideOpen(agentId, conversation, about) {
  var under = screen2.layers[screen2.layers.length - 1], body = $("screen-body");
  // Left behind by another agent, or on another tab: not under this one, so back does not lead there.
  if (under && (screen2.layers[0].agentId !== agentId || under.tab !== screen2.tab)) { screen2.layers = []; under = null; }
  if (under && under.conversation === conversation) return;
  var layer = { tab: screen2.tab, depth: screen2.layers.length, agentId: agentId, conversation: conversation, about: about || {},
    entries: [], forks: [], live: null, pending: [], cursor: null, read: null, installed: null, again: false,
    under: body ? body.scrollTop : 0, focus: true };
  screen2.layers.push(layer);
  screen2.open = true;
  besideRead(layer);
  renderScreen();
}
/** A background run opened on the right. The same facts its page in the middle is opened with (openForkPage, next-fork-ui.ts). */
function besideFork(fork, agentId) {
  if (!fork || !fork.child) return;
  var name = String(fork.title || fork.brief || "").replace(/\\s+/g, " ").trim();
  besideOpen(fork.agentId || agentId, fork.child, { label: clip(name, 60), parent: fork.parent || "main", fork: fork });
}
function besideBack() {
  var gone = screen2.layers.pop();
  if (!gone) return;
  if (gone.tab === "out" && typeof sideOutStale === "function") sideOutStale(gone.agentId); // the list may have changed while it was covered
  renderScreen();
  var body = $("screen-body");
  if (body) body.scrollTop = gone.under;
}
function besideHolds(layer) { return screen2.layers.indexOf(layer) >= 0; }

/**
 * Reads a layer's record. While a read is out, what happens in the conversation waits: the snapshot says how things stood
 * at its cursor, and only what came after it is applied over it, so no word is lost and none is said twice.
 */
function besideRead(layer) {
  if (layer.read && layer.read.state === "loading") { layer.again = true; return; }
  if (layer.read) { layer.read.again(); return; }
  pageRead(layer, "read", function () {
    layer.pending = [];
    return getJson("/api/transcript?sent=1&requests=1&sync=1&agent=" + encodeURIComponent(layer.agentId) + "&conversation=" + encodeURIComponent(layer.conversation));
  }, function () { return besideHolds(layer); }, function () {
    var state = layer.read && layer.read.state;
    if (state === "ready" && layer.installed !== layer.read) { layer.installed = layer.read; besideInstall(layer, layer.read.value); }
    if (state !== "loading") {
      var waited = layer.pending; layer.pending = [];
      waited.forEach(function (row) { besideApply(layer, row.event, row.cursor); });
      if (layer.again) { layer.again = false; besideRead(layer); return; }
    }
    renderScreen();
  });
}
function besideInstall(layer, snapshot) {
  var list = Array.isArray(snapshot) ? snapshot : snapshot.entries || [];
  layer.entries = sessionIsBackground(layer.conversation) ? forkWordsOnly(list) : list;
  layer.cursor = chatCursor(snapshot.cursor);
  layer.live = snapshot.live ? Object.assign({}, snapshot.live) : null;
  if (layer.live) layer.live.doing = forkDoingText(layer.live.doing);
  (snapshot.forks || []).forEach(function (fork) { besideForkIs(layer, fork); });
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
  screen2.layers.forEach(function (layer) {
    if (event.type === "reset") { layer.live = null; besideRead(layer); return; }
    if (event.agentId !== layer.agentId) return;
    var ofRun = event.type === "fork_update" && event.fork && (event.fork.child === layer.conversation || event.fork.parent === layer.conversation);
    if (!ofRun && (event.conversation || "main") !== layer.conversation) return;
    if (layer.read && layer.read.state === "loading") layer.pending.push({ event: event, cursor: cursor });
    else besideApply(layer, event, cursor);
  });
}
function besideApply(layer, event, cursor) {
  var at = chatCursor(cursor), read = layer.cursor;
  if (at && read && at.epoch === read.epoch && at.seq <= read.seq) return; // the record already holds it
  var kind = event.type, live = layer.live;
  if (kind === "fork_update") { besideForkIs(layer, event.fork); renderScreen(); return; }
  if ((kind === "turn_failed" || kind === "turn_interrupted") && (event.scope || event.conversation === undefined)) return; // of no turn here (chatEvent)
  if (kind === "turn_started") layer.live = { text: "", doing: "" };
  else if (kind === "text" && typeof event.delta === "string") {
    if (!live) live = layer.live = { text: "", doing: "" };
    if (!live.at) live.at = event.at;
    live.text = (live.text || "") + event.delta; besideSoon(); return;
  } else if (kind === "tool_start") {
    besideSaid(layer, { aside: true, live: true });
    layer.live = { text: "", doing: forkDoingText(event.phrase) || event.tool || "", step: true };
  } else if (kind === "turn_finished" || kind === "turn_failed" || kind === "turn_interrupted") {
    besideSaid(layer, {}); layer.live = null; besideRead(layer);
  } else if (storeRecordEvent(kind)) { besideRead(layer); return; }
  else return;
  renderScreen();
}
/** What it was saying stays said until the record that holds it is read. */
function besideSaid(layer, more) {
  var text = layer.live && String(layer.live.text || "").trim();
  if (text) layer.entries = layer.entries.concat([Object.assign({ kind: "text", role: "assistant", text: text, messageAt: layer.live.at }, more)]);
}
/** Words as they come are drawn at most once a frame, and only they are: the record above keeps its folds and what the reader selected. */
function besideSoon() {
  if (screen2.layerFrame) return;
  screen2.layerFrame = requestAnimationFrame(function () {
    screen2.layerFrame = 0;
    var agent = next.agents[chat.agentId], layer = besideTop(agent), body = $("screen-body"), old = body && body.querySelector("[data-beside-live]");
    if (!layer || !old || body.firstChild.dataset.beside !== besideKey(layer)) { renderScreen(); return; }
    var atEnd = besideAtEnd(body);
    old.replaceWith(besideLive(agent, layer));
    if (atEnd) body.scrollTop = body.scrollHeight;
  });
}
function besideAtEnd(body) { return body.scrollHeight - body.scrollTop - body.clientHeight < 80; }

/** What it is saying and doing now, or an empty place for it. */
function besideLive(agent, layer) {
  var box = el("div", "beside-live"), live = layer.live;
  box.dataset.besideLive = "1"; box.hidden = !live;
  if (!live) return box;
  if (live.text) box.appendChild(bubble({ role: "assistant", text: live.text, messageAt: live.at }, true));
  var bar = el("div", "livebar");
  bar.appendChild(el("span", "dot"));
  bar.appendChild(el("span", "live-text", live.doing ? t("ui.next.chat.doingStep", { step: live.doing }) : t("ui.next.chat.working", { name: agent.name })));
  box.appendChild(bar);
  return box;
}

function besideThread(agent, layer) {
  var thread = el("div", "thread");
  drawEntries(thread, layer.entries, null, layer.conversation);
  thread.appendChild(besideLive(agent, layer));
  if (layer.forks.length) {
    var strip = el("div", "fork-strip");
    layer.forks.forEach(function (fork) { strip.appendChild(renderForkChip(fork, function () { besideFork(fork, layer.agentId); })); });
    thread.appendChild(strip);
  }
  return thread;
}

/**
 * Draws the session on top into the pane. Redrawn whenever something changes, so what the reader has open, where they are
 * and what holds the keyboard are put back; somebody reading the end is kept at the end.
 */
function besideDraw(body, agent, layer) {
  var key = besideKey(layer), was = body.firstChild, same = !!was && !!was.dataset && was.dataset.beside === key;
  var kept = same ? keepEdits(body) : null, top = body.scrollTop, atEnd = !same || besideAtEnd(body);
  var onBack = same && !!document.activeElement && document.activeElement.className === "beside-back";
  var box = el("section", "beside-session"), bar = el("div", "beside-bar"), under = screen2.layers[layer.depth - 1];
  box.dataset.beside = key;
  var back = el("button", "beside-back", "‹ " + t("ui.next.screen.backTo", { where: under ? besideName(under) : t("ui.next.screen." + layer.tab) }));
  back.type = "button"; back.title = back.textContent;
  back.addEventListener("click", besideBack);
  bar.appendChild(back); bar.appendChild(el("span", "beside-here", besideName(layer))); box.appendChild(bar);
  if (layer.about.fork) box.appendChild(forkHead(agent, layer.about.fork));
  var unread = pageReadNote(layer.read);
  if (unread && (layer.read.state === "failed" || !pageReadHas(layer.read))) box.appendChild(unread);
  box.appendChild(besideThread(agent, layer));
  if (sessionIsBackground(layer.conversation)) box.appendChild(el("p", "session-note", t("ui.next.session.backgroundNote")));
  body.replaceChildren(box);
  if (kept) restoreEdits(body, kept);
  body.scrollTop = atEnd ? body.scrollHeight : top;
  if (layer.focus || onBack) { layer.focus = false; back.focus({ preventScroll: true }); }
}
`;
