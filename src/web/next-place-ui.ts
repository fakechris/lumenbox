/**
 * Where a person is on the right side, kept (INV-3534). Each tab has its own place: what is open in it, where it is
 * scrolled to, and for Files which file. An agent has its own tabs. The place is held by the page and by its address, and
 * by nothing else: a reload comes back to both sides, and the browser's back is one step back on the right.
 *
 * One rule ties the browser's history to the pane: as many entries stand behind this one as there are steps back on the
 * right (sideDepth). Whatever changes the pane, sideHistory puts that right: going in adds an entry, a way out pressed on
 * the page takes one off, and one thing replaced by another at the same depth rewrites the entry it is on.
 */
export const NEXT_PLACE_JS = `
/** What names a session on the right in the address: the conversation, whose it is when not the middle's, the run of a timed task, the request a teammate's work answers. */
function sideRefKeys() { return ["session", "of", "routine", "box", "run", "asked"]; }
function sideRef(layer) {
  var about = layer.about, routine = (layer.run && about.routine) || null, all = { session: layer.conversation, of: layer.agentId !== chat.agentId ? layer.agentId : "", asked: about.askedId || (about.claim ? about.claim.id : "") };
  if (routine) Object.assign(all, { routine: routine.slug, box: routine.boxId, run: layer.run });
  return Object.fromEntries(Object.entries(all).filter(function (pair) { return pair[1]; }));
}
/** The same, read back: what to open, or null when it names nothing that is read on the right. "under" is the conversation it was opened from inside of. */
function sideRefLayer(ref, under) {
  if (!ref || !ref.session || !(besideOwn(ref.session) || ref.of)) return null;
  var about = ref.run && ref.routine ? { routine: { slug: ref.routine, boxId: ref.box || "" }, run: { run: ref.run } } : {};
  if (ref.asked && ref.of && ref.of !== chat.agentId && !ref.run) about.claim = { id: ref.asked, from: under || "main" }; // only a teammate's work answers a request, and the host says which (besideClaim)
  return { agentId: ref.of || chat.agentId, conversation: ref.session, about: about };
}
/** Where the reader is, in the middle and on the right. The same again means they have not gone anywhere since, nor gone and come back. */
function sideSpot() { return JSON.stringify([next.view, chatTarget(), screen2.turns, panel.taskId]); }

/** What of the address is the right side's. */
function sideForget(url) { ["side", "file", "fileBox", "under"].concat(sideRefKeys()).forEach(function (key) { url.searchParams.delete(key); }); }
/** The files' own place for the agent being left, and that of the agent now in the middle. */
function sideFilesLeave() { return { of: screen2.filesOf, dir: screen2.dir, preview: screen2.preview, via: screen2.via, fileBox: screen2.fileBox }; }
function sideFilesCome(held) {
  held = held || { of: "session", dir: "", preview: "", via: null, fileBox: "" };
  screen2.filesOf = held.of; screen2.via = held.via; screen2.fileBox = held.fileBox; screen2.fileBoxOf = chat.agentId; screen2.reviewSig = "";
  selectScreenFile(held.preview);
  screen2.filesRequest++; screen2.box = screenBox(); screen2.root = ""; screen2.dir = held.dir; screen2.entries = []; screen2.error = ""; screen2.errorCode = ""; screen2.loading = false;
  if (screen2.open && screen2.tab === "files" && held.of === "all") loadFiles(held.dir, !!held.preview);
}

/** Whether a tab holds something opened from its list. */
function sideHolds(agentId, tab) { return tab === "files" ? screen2.filesOf === "all" && !!screen2.preview : besideStack(agentId, tab).length > 0; }
/** The dot on a tab that is not shown and still holds what was opened in it, with its name for whoever cannot see a dot. */
function sideTabMarks(agent) {
  document.querySelectorAll("[data-screen]").forEach(function (button) {
    var tab = button.dataset.screen, on = tab !== screen2.tab && sideHolds(agent.id, tab), top = on && tab !== "files" ? besideStack(agent.id, tab).slice(-1)[0] : null;
    if (on) button.dataset.holds = "1"; else delete button.dataset.holds;
    button.title = on ? t("ui.next.screen.holds", { name: top ? besideName(top) : screen2.preview.split("/").pop() }) : "";
  });
}

/** What the right side shows, as the address says it: the tab, and the session, file or folder open in it. */
function sideNow() {
  if (!screen2.open || next.view !== "chat" || !next.agents[chat.agentId]) return null;
  var files = screen2.tab === "files" && screen2.filesOf === "all", layer = files ? fileVia() : besideTop(next.agents[chat.agentId]), stack = layer ? besideStack(layer.home, layer.tab) : [];
  return { tab: screen2.tab, layer: layer, under: stack.slice(0, stack.indexOf(layer)), // a file's is the session it was opened from; under it, the ones that was opened from
    file: files ? screen2.preview || (screen2.dir ? screen2.dir.replace(/\\/$/, "") + "/" : "") : "", fileBox: files ? screen2.fileBox : "" };
}
/** Written beside the agent in the address, so a reload stays in it (rememberPlace). What the address asked for and is not opened yet is kept. */
function sideAddress(url) {
  var at = screen2.wanted || sideNow();
  sideForget(url);
  if (!at) return;
  url.searchParams.set("side", at.tab);
  if (at.file) url.searchParams.set("file", at.file);
  if (at.file && at.fileBox) url.searchParams.set("fileBox", at.fileBox);
  if (!at.layer) return;
  var put = function (layer) { return at === screen2.wanted ? layer.ref : sideRef(layer); }, top = put(at.layer);
  sideRefKeys().forEach(function (key) { if (top[key]) url.searchParams.set(key, top[key]); });
  if (at.under.length) url.searchParams.set("under", JSON.stringify(at.under.map(put)));
}
/**
 * Read from the address, and opened when the agents are known (screenArrive). An address from before named only the session;
 * a conversation named there may be one that is read on the right.
 */
function sideFromAddress() {
  var params = new URLSearchParams(location.search), tab = params.get("side") || "", top = {}, under = [];
  sideRefKeys().forEach(function (key) { top[key] = params.get(key) || ""; });
  top.session = top.session || params.get("conversation") || "";
  try { under = JSON.parse(params.get("under") || "[]"); } catch (error) { under = []; }
  if (!Array.isArray(under) || !under.every(function (ref) { return ref && sideRefKeys().every(function (key) { return ref[key] === undefined || typeof ref[key] === "string"; }); })) under = [];
  var open = function (ref, at) { var layer = sideRefLayer(ref, at ? under[at - 1].session : ""); if (layer) layer.ref = ref; return layer; };
  var layer = open(top, under.length), below = under.map(open);
  if (params.has("m") && params.get("agent") === chat.agentId) {
    if (layer && layer.agentId === chat.agentId && layer.conversation === params.get("conversation")) layer.about.originalIndex = params.get("m");
    else if (!layer) chat.anchor = { originalIndex: params.get("m") };
  }
  if (!layer || below.indexOf(null) >= 0) below = [];
  if (["desktop", "files", "routines", "out"].indexOf(tab) < 0) tab = layer ? besideTabOf(top.session) : "";
  if (tab) screen2.wanted = { tab: tab, layer: layer, under: below, file: tab === "files" ? params.get("file") || "" : "", fileBox: params.get("fileBox") || "" };
}
function sideOpenWanted(want) {
  screen2.open = true; screen2.tab = want.tab;
  if (want.layer) {
    var tab = want.tab === "files" ? besideTabOf((want.under[0] || want.layer).conversation) : want.tab, stack = besideStack(chat.agentId, tab);
    // What it was opened from inside of stands under it again, and is read when it is come back to. One that is still there is kept.
    want.under.forEach(function (one, at) {
      var layer = besideLayer(chat.agentId, tab, one.agentId, one.conversation, one.about);
      if (stack[at] && stack[at].id === layer.id) return;
      layer.stale = true; stack.length = at; stack.push(layer); besideClaim(layer);
    });
    besideOpen(want.layer.agentId, want.layer.conversation, want.layer.about, stack[want.under.length - 1] || null, tab);
  }
  if (want.file && want.file.slice(-1) !== "/") { openSandboxFile(want.file, want.fileBox, !!want.layer); return; }
  if (want.layer) return;
  if (want.file) { screen2.filesOf = "all"; screen2.box = screenBox(); loadFiles(want.file); return; } // a folder of the sandbox it is read in now
  renderScreen();
}

/** How many steps back there are on the right. A file opened from a session has that session under it. */
function sideDepth() {
  if (!screen2.open || next.view !== "chat" || !next.agents[chat.agentId]) return 0;
  var under = screen2.over ? 1 : 0; // over the conversation, leaving it is a step too
  if (screen2.tab !== "files") return under + besideStack(chat.agentId, screen2.tab).length;
  if (!sideHolds(chat.agentId, "files")) return under;
  var via = fileVia();
  return under + 1 + (via ? besideStack(via.home, via.tab).indexOf(via) + 1 : 0);
}
/** One step back on the right, the same as its own back button: out of what is open, and from a list that covers the conversation, back to that. */
function sideStep() {
  if (!sideHolds(chat.agentId, screen2.tab)) { screen2.open = false; renderScreen(); }
  else if (screen2.tab === "files") closeScreenFile(); else besideBack();
}

/** Makes the browser's history as deep as the pane is. True while an entry is being taken off: the address is then of the entry being left, and waits. */
function sideHistory() {
  if (typeof history === "undefined" || !history.pushState || next.view !== "chat" || !chat.agentId || screen2.wanted) return false;
  if (screen2.popping) return true;
  var depth = sideDepth(), at = (history.state && history.state.side) || 0;
  while (at < depth) history.pushState({ side: ++at }, "", location.href);
  if (at === depth) return false;
  screen2.popping = true;
  // An entry that cannot be gone back to (none is there) is made this one instead: the page must not wait for it for ever.
  screen2.poppingTimer = setTimeout(function () { screen2.popping = false; history.replaceState({ side: sideDepth() }, "", location.href); renderScreen(); }, 1000);
  history.go(depth - at);
  return true;
}
/** The browser went back or forward. True when that was a step on the right, which leaves the middle as it is. */
function sidePop() {
  if (screen2.popping) {
    clearTimeout(screen2.poppingTimer); screen2.popping = false; renderScreen();
    return true;
  }
  var params = new URLSearchParams(location.search), to = (history.state && history.state.side) || 0, depth = sideDepth();
  if (next.view !== "chat" || params.has("view") || !params.has("agent") || to === depth) return false;
  if (to > depth) { // forward: what was there is in the address
    if (params.get("agent") === chat.agentId) sideFromAddress();
    renderScreen(); return true;
  }
  screen2.stepping = true;
  try { while (sideDepth() > to) sideStep(); } finally { screen2.stepping = false; }
  renderScreen();
  return true;
}
`;
