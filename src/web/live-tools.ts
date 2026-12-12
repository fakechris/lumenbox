/** The live and replay paths keep the same call identity (INV-1784). No agent-wide pending slot. */
export const LIVE_TOOLS_JS = String.raw`/* Live tool calls */
var openCall = new Map();
var liveReplay = null;
var replayedText = new Map();
var replayedMessages = new Set();
function rememberReplayedText(entry) {
  (entry.causedBy || []).forEach(function (id) { replayedMessages.add(id); });
  if (entry.executionId && typeof entry.textThrough === "number") replayedText.set(entry.executionId, Math.max(replayedText.get(entry.executionId) || 0, entry.textThrough));
}
function unseenLivePrompt(e) {
  if (!e.messageId) return true;
  if (replayedMessages.has(e.messageId)) return false;
  replayedMessages.add(e.messageId); return true;
}
function unseenLiveText(e) {
  if (e.type !== "text" || !e.executionId || typeof e.textEnd !== "number" || typeof e.textStart !== "number") return true;
  var through = replayedText.get(e.executionId) || 0;
  if (e.textEnd <= through) return false;
  if (e.textStart < through) e.delta = e.delta.slice(through - e.textStart);
  replayedText.set(e.executionId, e.textEnd);
  return true;
}
function liveCallKey(e) {
  return e.turnId && e.toolUseId ? JSON.stringify([e.agentId, e.conversation || "main", e.turnId, e.toolUseId, e.executionId || e.turnAttempt || e.attempt || 1]) : null;
}
function rememberLiveCall(e, work, call) {
  var key = liveCallKey(e);
  if (key) openCall.set(key, { work: work, call: call, settled: call.result !== undefined });
}
function beginLiveReplay() {
  var replay = { events: [] };
  liveReplay = replay;
  return replay;
}
function finishLiveReplay(replay) {
  if (liveReplay !== replay) return;
  liveReplay = null;
  replay.events.forEach(function (raw) { stream.onmessage({ data: raw.data, replayedEventId: raw.lastEventId }); });
}
function handleLiveTool(e) {
  if (e.type !== "tool_start" && e.type !== "tool_end") return false;
  if (!inView(e)) return true;
  var key = liveCallKey(e), pending = key && openCall.get(key);
  if (e.type === "tool_start") {
    if (pending) return true;
    if (openAgent) { openAgent.streaming = false; openAgent.queued = false; redrawItem(openAgent); openAgent = null; }
    if (!openWork) openWork = pushItem({ kind: "work", calls: [], startAt: new Date().toISOString(), done: false });
    var call = { name: e.tool, detail: toolDetail(e.tool, e.input), result: key ? undefined : "{{ui.app.live-result-unavailable}}", isError: false, diff: e.diff || null, turnId: e.turnId, toolUseId: e.toolUseId, executionId: e.executionId, attempt: e.turnAttempt || e.attempt };
    openWork.calls.push(call);
    rememberLiveCall(e, openWork, call);
    redrawItem(openWork);
  } else if (pending && !pending.settled) {
    pending.settled = true;
    pending.call.result = e.summary || "";
    pending.call.isError = e.isError === true;
    pending.call.gate = e.gate || null;
    if (e.screenshot) pending.call.shot = e.screenshot;
    redrawItem(pending.work);
  }
  // Old producers without call ids are read from durable history, never guessed into another row.
  return true;
}
/* End live tool calls */`;
