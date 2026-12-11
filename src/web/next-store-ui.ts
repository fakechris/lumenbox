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
  chat.live = null; chat.forks = []; chat.loadedFor = ""; chat.loading = ""; chat.entries = []; chat.unread = []; chat.conversation = "main"; chat.plan = null; chat.liveSurfaces = {};
  chat.landed = ""; chat.markQuestion = ""; // what a press on "Needs you" landed on was that agent's (next-land-ui.ts)
  if (typeof need !== "undefined") need.focusOpen = false;
  if (typeof clearChatJump === "function") clearChatJump();
  chat.agentId = agentId; chat.request++;
  return true;
}
/** What the conversation says when no turn could be started on what was sent in it: on the conversation itself, until a turn does start. */
function stallLine(agent, conversation) {
  var stall = agent && storeStalled(store, agent.id, conversation);
  if (!stall) return null;
  var line = el("div", "aside", t("ui.next.chat.notStarted", { name: agent.name, error: stall.error }));
  if (line.setAttribute) { line.setAttribute("role", "status"); line.setAttribute("data-stalled", "1"); }
  return line;
}
`;
