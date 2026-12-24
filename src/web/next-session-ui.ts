/**
 * What the middle of the page is of, and how a session of an agent is opened (INV-3300, INV-3533). The middle is the
 * agent's main conversation; a conversation it has in another chat is drawn in it as a topic. A timed task's
 * conversation, one run of it, a background run and a teammate's work on a request are sessions of their own: they are
 * read on the right (next-beside-ui.ts), and opening one never changes what is in the middle, but for choosing the agent
 * it belongs to when it is asked for from a page that is not that agent's.
 *
 * One thing is still said from a topic in the middle: telling an agent more about a run it sent out from another chat
 * (guideForkViaParent, next-fork-ui.ts). The line over the page then says so and goes back.
 */
export const NEXT_SESSION_CSS = `
.session-crumb { display: flex; align-items: center; gap: 6px; flex: 1 1 0; min-width: 0; overflow: hidden; color: var(--muted); font-size: 13px; }
.session-crumb > * { flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.session-crumb > :first-child { flex-shrink: 0; }
.session-crumb button { border: 0; background: none; padding: 0; color: inherit; font: inherit; cursor: pointer; text-decoration: underline dotted; }
.session-crumb .here { color: var(--ink); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.session-note { margin: 0 auto; padding: 10px 16px; color: var(--muted); font-size: 13px; text-align: center; }
`;

export const NEXT_SESSION_JS = `
/**
 * Opens a session of an agent on the right: a conversation of its, or with about.run one run of a timed task. The one way
 * in, wherever it is listed. "from" is the session on the right it was opened from inside of, if any. Asked for from
 * another agent's page or another view, the agent is chosen first, so the middle is that agent's main conversation.
 */
function openSession(agentId, conversation, about, from) {
  if (!from && (agentId !== chat.agentId || next.view !== "chat")) openChat(agentId);
  besideOpen(agentId, conversation, about, from);
}

/**
 * What this page is of, asked by everything that acts on "the conversation": what is searched and exported, which topics
 * are shown and counted as seen, whose work and files stand beside it, and what its link names. The main conversation is
 * the agent's whole: its topics are drawn in it and are part of it.
 */
function sessionIsMain() { return chat.conversation === "main"; }
/** The link that opens this page again. */
function sessionLink() {
  var url = new URL(location.origin + "/");
  url.searchParams.set("agent", chat.agentId); url.searchParams.set("conversation", chat.conversation);
  return url.href;
}
/** Whether something recorded for one of the agent's conversations — a piece of work, a receipt, something waiting on the person — belongs on this page. */
function sessionShows(conversation) { return (conversation || "main") === chat.conversation; }
/** Whether a piece of work is pinned on this page: all of the agent's in its main conversation, a topic's own in a topic. */
function sessionHolds(row) { return sessionIsMain() || sessionShows(row.conversation); }
function sessionIsBackground(conversation) { return (conversation || "").indexOf("fork/") === 0; }

/** A background run's record as it is read: its closing line for the agent that sent it (HANDOFF: {...}) is the host's, not something it said. */
function forkWordsOnly(entries) {
  return entries.filter(function (entry) {
    if (entry.kind !== "text" || entry.role !== "assistant" || typeof entry.text !== "string") return true;
    entry.text = forkVisibleText(entry.text); return entry.text !== "";
  });
}

/** The line over a topic opened in the middle: the agent's main conversation, one press back to it, and the topic. Nothing over the main conversation. */
function sessionCrumb(agent) {
  var crumb = $("session-crumb");
  if (!crumb) return;
  crumb.hidden = !agent || sessionIsMain(); crumb.replaceChildren();
  if (crumb.hidden) return;
  var home = el("button", "", t("ui.next.chat.main"));
  home.type = "button";
  home.addEventListener("click", function () { openChat(agent.id); });
  nameConversation(chat.agentId, chat.conversation, function () { if (next.view === "chat") render(); });
  crumb.appendChild(home); crumb.appendChild(el("span", "", "›")); crumb.appendChild(el("span", "here", conversationLabel(chat.conversation)));
}

/**
 * A file named in a folded step opens in Files, as one named in a message does. A file that was read is named whole, as
 * code (drawEntries, fold), so its path is one thing to press however long it is or whatever spaces it holds. "agentId" is
 * whose step it is, where that is not the agent in the middle.
 */
function foldLinks(list, agentId) {
  var agent = next.agents[agentId || chat.agentId];
  if (agent && agent.boxId && typeof linkifyWorkspacePaths === "function") linkifyWorkspacePaths(list, agent.boxId, agentId);
}

/** What is open on the right, in the address, so a reload stays in it: the conversation, whose it is where not the agent's own, and for one run its task and its id. */
function sessionAddress(url) {
  var top = besideShown(), at = top || screen2.wanted;
  if (!at) return;
  url.searchParams.set("session", at.conversation);
  if (at.agentId !== chat.agentId) url.searchParams.set("of", at.agentId);
  var routine = at.about.routine;
  if (at.about.run && routine) { url.searchParams.set("routine", routine.slug || ""); url.searchParams.set("box", routine.boxId || ""); url.searchParams.set("run", at.about.run.run); }
}
/** Read once at the start, and opened when the agents are known (screenArrive): the agent's main conversation in the middle, and this on the right. */
function sessionFromAddress() {
  var params = new URLSearchParams(location.search), session = params.get("session") || params.get("conversation"), run = params.get("run"), slug = params.get("routine");
  if (!besideOwn(session)) return;
  screen2.wanted = { agentId: params.get("of") || chat.agentId, conversation: session, about: run && slug ? { routine: { slug: slug, boxId: params.get("box") || "" }, run: { run: run } } : {} };
}
`;
