/** Conversation snapshot/SSE coordination (INV-2550). Only this boundary installs a history snapshot.
 * States: ready -> reading (buffer events) -> ready (snapshot then uncovered events), or reset -> reading.
 * A request is scoped to an agent AND conversation. The snapshot includes the server's transient
 * live projection as well as its transcript; its cursor covers both, including discarded text.
 */
export const CHAT_SYNC_JS = String.raw`
var chatSync = { key: "", generation: 0, phase: "ready", pending: [], cursor: null, live: null };
function chatCursor(value) {
  var match = /^(.*):(\d+)$/.exec(value || "");
  return match ? { epoch: match[1], seq: Number(match[2]) } : null;
}
function chatSyncReset() {
  if (chatSync.timer) clearTimeout(chatSync.timer);
  chatSync = { key: chatTarget(), generation: chatSync.generation + 1, phase: "ready", pending: [], cursor: null, live: null };
}
function chatReadBegin() {
  if (chatSync.key !== chatTarget()) chatSyncReset();
  if (chatSync.replaying) { chatSync.readAgain = true; return null; }
  if (chatSync.phase === "reading") { chatSync.readAgain = true; return null; }
  chatSync.phase = "reading"; chatSync.pending = [];
  chatSync.live = chat.live ? Object.assign({}, chat.live) : null;
  var read = { key: chatSync.key, generation: ++chatSync.generation };
  if (typeof setTimeout === "function") chatSync.timer = setTimeout(function () {
    if (chatReadCurrent(read)) { chat.loading = ""; chatReadFailed(read); if (next.view === "chat") render(); }
  }, 15000);
  return read;
}
function chatReadCurrent(read) { return read.key === chatTarget() && read.generation === chatSync.generation; }
function chatApplyEvent(event, cursor) {
  var position = chatCursor(cursor), bound = chatSync.cursor;
  if (position && bound && position.epoch === bound.epoch && position.seq <= bound.seq) return;
  applyChatEvent(event);
  if (chat.live && event.executionId) chat.live.executionId = event.executionId;
}
function chatReadFinish(read, snapshot, install) {
  if (!chatReadCurrent(read)) return false;
  if (chatSync.timer) clearTimeout(chatSync.timer);
  var pending = chatSync.pending, live = chatSync.live;
  chatSync.pending = []; chatSync.phase = "ready";
  // An older server has no cross-connection boundary. Retain compatibility, but never invent a cursor.
  var entries = Array.isArray(snapshot) ? snapshot : snapshot.entries;
  chatSync.cursor = chatCursor(snapshot.cursor);
  chatSync.replaying = true;
  install(entries);
  if (!Array.isArray(snapshot)) {
    chat.live = snapshot.live ? Object.assign({}, snapshot.live) : null;
    if (Array.isArray(snapshot.forks)) chat.forks = snapshot.forks;
    if (chat.live && typeof chat.live.doing === "object") chat.live.doing = chat.live.doing["{{@locale}}"] || chat.live.doing.en || "";
    if (chat.live && live && chat.live.executionId && chat.live.executionId === live.executionId && live.stopping) chat.live.stopping = true;
    var sendNow = chat.pendingSendNow.get(chatSync.key);
    if (sendNow) {
      if (!chat.live || (sendNow.executionId && chat.live.executionId && sendNow.executionId !== chat.live.executionId)) chat.pendingSendNow.delete(chatSync.key);
      else chat.live.interrupting = true;
    }
  }
  pending.forEach(function (row) { chatApplyEvent(row.event, row.cursor); });
  chatSync.replaying = false;
  if (chatSync.readAgain) { chatSync.readAgain = false; loadThread(); }
  return true;
}
function chatReadFailed(read) {
  if (!chatReadCurrent(read)) return;
  if (chatSync.timer) clearTimeout(chatSync.timer);
  ++chatSync.generation; // A timed-out response may still arrive: it must never install.
  var pending = chatSync.pending; chatSync.pending = []; chatSync.phase = "ready";
  chatSync.replaying = true;
  pending.forEach(function (row) { chatApplyEvent(row.event, row.cursor); });
  chatSync.replaying = false;
  if (chatSync.readAgain) { chatSync.readAgain = false; loadThread(); }
}
function chatEvent(event, cursor) {
  if (!event) return;
  if (event.type === "reset") {
    chatSyncReset(); chat.live = null; chat.forks = []; chat.liveSurfaces = {}; chat.pendingSendNow.clear();
    if (chat.agentId && next.view === "chat") loadThread();
    return;
  }
  chatSendNowEvent(event);
  // Agent-wide failure/interruption notices have no conversation; the bus always follows with scoped turn_finished.
  if ((event.type === "turn_failed" || event.type === "turn_interrupted") && event.conversation === undefined) return;
  if (event.agentId !== chat.agentId) return;
  if (next.view === "chat" && typeof handleForkEvent === "function" && handleForkEvent(event)) return;
  if ((event.conversation || "main") !== chat.conversation) { topicEvent(event); return; }
  if (next.view !== "chat") return;
  if (chatSync.key !== chatTarget()) chatSyncReset();
  var position = chatCursor(cursor);
  if (position && chatSync.seen && position.epoch === chatSync.seen.epoch && position.seq <= chatSync.seen.seq) return;
  if (position && chatSync.cursor && position.epoch !== chatSync.cursor.epoch) {
    chatEvent({ type: "reset" });
  }
  if (position) chatSync.seen = position;
  if (chatSync.phase === "reading") { chatSync.pending.push({ event: event, cursor: cursor }); return; }
  chatApplyEvent(event, cursor);
}
`;
