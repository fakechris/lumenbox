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
/** What of the address is the right side's. */
function sideForget(url) { ["side", "session", "of", "routine", "box", "run", "file", "fileBox"].forEach(function (key) { url.searchParams.delete(key); }); }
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
  var files = screen2.tab === "files" && screen2.filesOf === "all";
  return { tab: screen2.tab, layer: files ? fileVia() : besideTop(next.agents[chat.agentId]), // a file's is the session it was opened from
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
  var layer = at.layer, routine = layer.about.routine;
  url.searchParams.set("session", layer.conversation);
  if (layer.agentId !== chat.agentId) url.searchParams.set("of", layer.agentId);
  if (layer.about.run && routine) { url.searchParams.set("routine", routine.slug || ""); url.searchParams.set("box", routine.boxId || ""); url.searchParams.set("run", layer.about.run.run); }
}
/**
 * Read from the address, and opened when the agents are known (screenArrive). An address from before named only the session;
 * a conversation named there may be one that is read on the right.
 */
function sideFromAddress() {
  var params = new URLSearchParams(location.search), session = params.get("session") || params.get("conversation"), run = params.get("run"), slug = params.get("routine"), tab = params.get("side") || "";
  var about = run && slug ? { routine: { slug: slug, boxId: params.get("box") || "" }, run: { run: run } } : {};
  var layer = besideOwn(session) || params.get("of") && session ? { agentId: params.get("of") || chat.agentId, conversation: session, about: about } : null;
  if (["desktop", "files", "routines", "out"].indexOf(tab) < 0) tab = layer ? besideTabOf(session) : "";
  if (tab) screen2.wanted = { tab: tab, layer: layer, file: tab === "files" ? params.get("file") || "" : "", fileBox: params.get("fileBox") || "" };
}
function sideOpenWanted(want) {
  screen2.open = true; screen2.tab = want.tab;
  if (want.layer) besideOpen(want.layer.agentId, want.layer.conversation, want.layer.about, null, want.file ? besideTabOf(want.layer.conversation) : want.tab);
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
