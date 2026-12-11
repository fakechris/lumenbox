/**
 * The page's side of its store (INV-2853, page-store.ts): the one store, and the few functions through which the
 * conversation reads it and changes who is being talked to. Part of the conversation's script (next-chat-ui.ts), so
 * whatever runs the conversation has the store with it.
 */
import { PAGE_STORE_JS } from "./page-store.ts";

export const NEXT_STORE_JS = `
${PAGE_STORE_JS}
/** Whether the agent has a turn in flight, in any of its conversations: the store's answer, which is the server's (page-store.ts, INV-2853). */
function agentRunning(agent) { return !!agent && storeAgentRunning(store, agent.id); }
/**
 * The one place the agent being talked to changes (INV-2853). What was the last one's goes with it — its words under
 * way, its thread, plan and cards, what a press landed on, the read in flight for it — so nothing of one agent is
 * drawn, or acted on, as another's. True when it changed.
 */
function setChatTarget(agentId) {
  if (agentId === chat.agentId) return false;
  chat.live = null; chat.forks = []; chat.loadedFor = ""; chat.loading = ""; chat.readFailed = ""; chat.entries = []; chat.unread = []; chat.conversation = "main"; chat.plan = null; chat.liveSurfaces = {};
  chat.landed = ""; chat.markQuestion = ""; // what a press on "Needs you" landed on was that agent's (next-land-ui.ts)
  if (typeof need !== "undefined") need.focusOpen = false;
  if (typeof clearChatJump === "function") clearChatJump();
  chat.agentId = agentId; chat.request++;
  return true;
}
/**
 * Whether drawing the conversation should start a read of it: it is not loaded, none is out, and the last one did not
 * fail. A read that failed is a state the page shows (readFailedBlock), not something every redraw tries again (04-F18).
 */
function chatNeedsRead() {
  return !!chat.agentId && chat.loading !== chat.agentId && chat.loadedFor !== chat.agentId && chat.readFailed !== chatTarget();
}
/** What stands where the conversation would be when it could not be read: that it could not, and the way to ask again. */
function readFailedBlock() {
  if (chat.readFailed !== chatTarget() || chat.loadedFor === chat.agentId) return null;
  var box = el("div", "empty"), again = el("button", "act", t("ui.next.act.retry"));
  again.type = "button";
  again.addEventListener("click", function () { loadThread(); });
  box.appendChild(el("span", "", t("ui.next.chat.readFailed"))); box.appendChild(again);
  return box;
}
/** Whether the person asked to stop the turn shown here: the store's, so no read of the thread can un-press it or leave it pressed (04-F9). */
function chatStopping() { return !!chat.live && storeStopping(store, chat.agentId, chat.conversation); }
/**
 * The mark on a message no turn could be started on (INV-2853): on the message itself, as a reply that did not reach its
 * chat is marked on its own bubble (undeliveredMark), with the reason, until a turn does start in its conversation.
 * Null for every other message, and for one that is not drawn there is nothing to mark.
 */
function notStartedMark(entry, conversation) {
  var agent = next.agents[chat.agentId], ids = (entry.causedBy || []).concat(entry.messageId ? [entry.messageId] : []);
  var stall = agent && entry.role === "user" && storeNotStarted(store, agent.id, conversation, ids);
  if (!stall) return null;
  var line = el("div", "msg-unsent", t("ui.next.chat.notStarted", { name: agent.name, error: stall.error }));
  if (line.dataset) line.dataset.state = "not-started";
  if (line.setAttribute) line.setAttribute("role", "status");
  return line;
}
`;
