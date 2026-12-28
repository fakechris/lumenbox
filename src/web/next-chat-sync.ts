/** Conversation snapshot/SSE coordination (INV-2550). Only this boundary installs a history snapshot.
 * States: ready -> reading (buffer events) -> ready (snapshot then uncovered events), or reset -> reading.
 * A request is scoped to an agent AND conversation. The snapshot includes the server's transient
 * live projection as well as its transcript; its cursor covers both, including discarded text.
 *
 * While another view is shown, events for the open conversation are not applied: the conversation is marked as
 * missed, and enterChat(), the one way back into the chat view, reads the thread again (INV-2841).
 */
export const CHAT_SYNC_JS = String.raw`
var chatSync = { key: "", generation: 0, phase: "ready", pending: [], cursor: null, live: null, retryTimer: null };
function chatCursor(value) {
  var match = /^(.*):(\d+)$/.exec(value || "");
  return match ? { epoch: match[1], seq: Number(match[2]) } : null;
}
var chatMissed = ""; // the conversation whose events went unapplied while another view was shown
/** Whether another view is shown, so that an event for the open conversation is not applied; if so, it is read on the way back. */
function chatMissedAway() {
  if (next.view === "chat") return false;
  chatMissed = chatTarget();
  return true;
}
/** Shows the chat view. Every way back into it comes through here, so what the open conversation missed is read; when it missed nothing, nothing is asked. */
function enterChat() {
  if (next.view === "settings" && typeof leaveSettingsPane === "function") leaveSettingsPane();
  if (next.view !== "chat" && typeof recapLeft === "function") recapLeft(); // back from another view is coming back
  next.view = "chat";
  var missed = chatMissed === chatTarget();
  chatMissed = "";
  if (missed && chat.agentId) loadThread();
}
function chatSyncReset() {
  if (chatSync.timer) clearTimeout(chatSync.timer);
  if (chatSync.retryTimer) clearTimeout(chatSync.retryTimer);
  chatSync = { key: chatTarget(), generation: chatSync.generation + 1, phase: "ready", pending: [], cursor: null, live: null, retryTimer: null };
}
function chatReadBegin() {
  if (chatSync.key !== chatTarget()) chatSyncReset();
  if (chatSync.replaying) { chatSync.readAgain = true; return null; }
  if (chatSync.phase === "reading") { chatSync.readAgain = true; return null; }
  if (chatSync.retryTimer) clearTimeout(chatSync.retryTimer);
  chatSync.retryTimer = null;
  chatSync.phase = "reading"; chatSync.pending = [];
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
  if (chatMissedAway()) return; // a read that answers while another view is shown replays what it buffered into here
  applyChatEvent(event);
  if (typeof usageEvent === "function") usageEvent(event); // next-usage-ui.ts
  if (chat.live && !chat.live.executionId && event.executionId && (!chat.live.turnId || chat.live.turnId === event.turnId)) chat.live.executionId = event.executionId;
}
function chatSyncNeedsRead() {
  if (next.view !== "chat" || chatSync.key !== chatTarget()) return false;
  if (chat.unread.some(function (entry) { return entry.unread; })) return true;
  return chat.sent.some(function (row) {
    return row.agentId === chat.agentId && row.conversation === chat.conversation && (!row.queued || !!chat.live);
  });
}
function chatSyncSchedule() {
  if (chatSync.retryTimer) clearTimeout(chatSync.retryTimer);
  chatSync.retryTimer = null;
  if (!chatSyncNeedsRead()) return;
  var key = chatSync.key;
  chatSync.retryTimer = setTimeout(function () {
    chatSync.retryTimer = null;
    if (key === chatTarget() && chatSync.key === key && chatSyncNeedsRead()) loadThread();
  }, 2000);
}
function chatReadFinish(read, snapshot, install) {
  if (!chatReadCurrent(read)) return false;
  if (chatSync.timer) clearTimeout(chatSync.timer);
  var pending = chatSync.pending;
  chatSync.pending = []; chatSync.phase = "ready";
  // An older server has no cross-connection boundary. Retain compatibility, but never invent a cursor.
  var entries = Array.isArray(snapshot) ? snapshot : snapshot.entries;
  chatSync.cursor = chatCursor(snapshot.cursor);
  chatSync.replaying = true;
  install(entries);
  if (!Array.isArray(snapshot)) {
    chat.live = snapshot.live ? Object.assign({}, snapshot.live) : null;
    if (Array.isArray(snapshot.forks)) chat.forks = typeof forksInstalled === "function" ? forksInstalled(snapshot.forks) : snapshot.forks;
    if (chat.live && typeof chat.live.doing === "object") chat.live.doing = chat.live.doing["{{@locale}}"] || chat.live.doing.en || "";
    var sendNow = chat.pendingSendNow.get(chatSync.key);
    if (sendNow) {
      if (!chat.live || (sendNow.executionId && chat.live.executionId && sendNow.executionId !== chat.live.executionId)) chat.pendingSendNow.delete(chatSync.key);
      else chat.live.interrupting = true;
    }
  }
  pending.forEach(function (row) { chatApplyEvent(row.event, row.cursor); });
  chatSync.replaying = false;
  if (chatSync.readAgain) { chatSync.readAgain = false; loadThread(); }
  else chatSyncSchedule();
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
  else chatSyncSchedule();
}
function chatEvent(event, cursor) {
  if (!event) return;
  if (event.type === "reset") {
    chatSyncReset(); chat.live = null; chat.forks = []; chat.liveSurfaces = {}; chat.pendingSendNow.clear();
    // The stream cannot say what was missed, in any of the agent's conversations: the topics that are open are read again too (INV-2853).
    if (chat.agentId && typeof openTopic === "function") Object.keys(chat.topics).forEach(function (id) { openTopic(id, true); });
    if (chat.agentId && !chatMissedAway()) loadThread();
    return;
  }
  chatSendNowEvent(event);
  // A failure that says it is of no turn (scope, INV-2853) ended nothing that was running here; nor did an ending that names no conversation.
  if ((event.type === "turn_failed" || event.type === "turn_interrupted") && (event.scope || event.conversation === undefined)) return;
  if (event.agentId !== chat.agentId) return;
  if (next.view === "chat" && typeof handleForkEvent === "function" && handleForkEvent(event)) return;
  if ((event.conversation || "main") !== chat.conversation) { topicEvent(event); return; }
  if (chatMissedAway()) return;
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
