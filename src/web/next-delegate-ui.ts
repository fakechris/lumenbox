/**
 * A piece of work an agent asked a teammate for (INV-3304). The teammate does it in a conversation of that work's own
 * (peerWorkConversation, work-attention.ts): not its main conversation, and one the conversation list leaves out. Which
 * conversation is the host's own record: the send's receipt names the message, and the teammate's record of what it heard
 * names the conversation that message was taken up in. So "open it" asks for exactly that, and opens it on the right as a
 * session (INV-3533): the conversation that asked stays in the middle. A request the host has no such record of is said
 * to be not shown.
 *
 * It is read, not written to: what a person's words there would start has not been established (INV-3313), so it says to
 * tell the agent that asked. A record from before the receipt named the message opens the teammate's main conversation,
 * read on the right as it was done, at the message when exactly one there is this sender's with these words.
 */
export const NEXT_DELEGATE_JS = `
/**
 * Opens what a teammate did about a request. "asked" is the step's record: whom, the words sent and the message's id;
 * "from" is the session on the right it was pressed in, if any. Only while the reader is still where they pressed, in the
 * middle and on the right (sideSpot): an answer that comes after they went elsewhere moves nothing.
 */
function openDelegation(asked, from) {
  var sender = next.agents[from ? from.agentId : chat.agentId];
  if (!asked || !asked.toId) return;
  var spot = sideSpot(), press = chat.delegationPress = (chat.delegationPress || 0) + 1;
  var about = { label: delegationLabel(asked), asked: besideAskId(asked), askedId: asked.id || "", askedIn: from ? from.conversation : chat.conversation,
    landing: { from: sender ? sender.name : "", text: String(asked.text || ""), to: asked.to || "" } };
  var still = function () { return chat.delegationPress === press && sideSpot() === spot; };
  if (!asked.id) { besideOpen(asked.toId, "main", about, from); return; }
  getJson("/api/conversations?agent=" + encodeURIComponent(asked.toId) + "&heard=" + encodeURIComponent(asked.id)).then(function (got) {
    var row = (got.conversations || [])[0];
    if (!still()) return;
    if (!row) { toast(t("ui.next.session.delegationUnheard", { name: asked.to || "" })); return; }
    besideOpen(asked.toId, row.id, about, from);
  }, function (error) { if (still()) failed(error); });
}
/** What a request is called on the right: its own words. */
function delegationLabel(asked) { return clip(String(asked.text || ""), 60) || asked.to || ""; }
/** The request of this conversation with this name (besideAskId), or null while it is not among what has been read. */
function delegationNamed(id) { var one = delegationsHere().filter(function (row) { return besideAskId(row.asked) === id; })[0]; return one ? one.asked : null; }

/** Where in these entries a teammate's message is: the one that this sender sent with these words, or -1 when there is none or more than one. */
function delegationAt(entries, from, text) {
  var want = String(text || "").trim(), found = [];
  if (!want || !from) return -1;
  (entries || []).forEach(function (entry, index) {
    if (entry.kind !== "peer") return;
    (entry.messages || []).forEach(function (message) { if (message.from === from && String(message.text || "").trim() === want) found.push(index); });
  });
  return found.length === 1 ? found[0] : -1;
}

/** The pieces of work asked of teammates in the conversation on screen, newest first: whom, the words, and whether they have answered. */
function delegationsHere() {
  var out = [];
  (chat.entries || []).forEach(function (entry) {
    if (entry.kind !== "tools") return;
    (entry.tools || []).forEach(function (tool) { if (tool.delegate && !tool.isError && !tool.delegate.unsent) out.push({ asked: tool.delegate, at: entry.at || "" }); });
  });
  return out.reverse();
}
`;
