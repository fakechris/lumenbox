/** Only the local shell gets a sequence number and fixed labels. Conversation and message IDs stay on the page. */
export const NEXT_JOURNEYS_JS = `
chat.journeySeq = 0; chat.journeyShares = new Map(); chat.journeyReplies = new Map();
function journeyStart(event) {
  var send = globalThis.window?.lumenboxShell?.journey;
  if (!send) return;
  var sequence = ++chat.journeySeq;
  try { send(sequence, event, "started", "none"); } catch (_) { return; }
  return function (outcome, code) {
    try { send(sequence, event, outcome, code || "none"); } catch (_) {}
  };
}
function journeyShare(key, outcome, code) {
  if (!outcome) {
    if (!chat.journeyShares.has(key)) {
      var finish = journeyStart("share");
      if (finish) chat.journeyShares.set(key, finish);
    }
  } else if (chat.journeyShares.has(key)) {
    chat.journeyShares.get(key)(outcome, code);
    chat.journeyShares.delete(key);
  }
}
function journeyQuestion(key, messageId) {
  if (!globalThis.window?.lumenboxShell?.journey || chat.journeyReplies.has(key) || chat.loadedFor !== chat.agentId || chat.readFailed ||
      chat.entries.concat(chat.unread).some(function (row) { return row.role === "user"; })) return;
  var finish = journeyStart("first_reply");
  if (finish) chat.journeyReplies.set(key, { id: messageId, finish: finish });
}
function journeyEnd(key, outcome, code) {
  var item = chat.journeyReplies.get(key);
  if (!item) return;
  item.finish(outcome, code);
  chat.journeyReplies.delete(key);
}
function journeyRead(key, entries) {
  var item = chat.journeyReplies.get(key);
  if (!item) return;
  var question = entries.find(function (row) { return row.role === "user" && (row.causedBy || []).includes(item.id); });
  if (question?.turnId) item.turn = question.turnId;
  if (entries.some(function (row) {
    return row.role === "assistant" && !row.aside && (row.text || row.files?.length) &&
      ((item.turn && row.turnId === item.turn) || (row.causedBy || []).includes(item.id));
  })) journeyEnd(key, "success");
}
function journeyTurn(event) {
  var key = JSON.stringify([event.agentId, event.conversation || "main"]), item = chat.journeyReplies.get(key);
  if (!item) return;
  if (event.type === "turn_failed" && event.messageIds?.includes(item.id)) journeyEnd(key, "failure", "other");
  if (event.type !== "turn_ended" || !event.messages?.some(function (message) { return message.id === item.id; })) return;
  item.turn = event.turnId;
  if (event.outcome?.how === "failed") journeyEnd(key, "failure", "other");
  if (event.outcome?.how === "interrupted") journeyEnd(key, "interrupted", "cancelled");
}
if (globalThis.window?.lumenboxShell?.journey) window.addEventListener("pagehide", function () {
  chat.journeyShares.forEach(function (finish) { finish("interrupted", "abandoned"); });
  chat.journeyReplies.forEach(function (item) { item.finish("interrupted", "abandoned"); });
  chat.journeyShares.clear(); chat.journeyReplies.clear();
});
`;
