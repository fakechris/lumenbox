/**
 * A piece of work an agent asked a teammate for (INV-3304). The teammate does it in a conversation of that work's own
 * (peerWorkConversation, work-attention.ts): not its main conversation, and one the conversation list leaves out. Which
 * conversation is the host's own record: the send's receipt names the message, and the teammate's record of what it heard
 * names the conversation that message was taken up in. So "open it" asks for exactly that, and opens it in the middle as a
 * session. Nothing is matched by words or by time; a request the host has no such record of is said to be not shown.
 *
 * Its page is read, not written to: what a person's words there would start has not been established (INV-3313), so the
 * page says to tell the agent that asked. A record from before the receipt named the message opens the teammate's main
 * conversation, at the message when exactly one there is this sender's with these words.
 */
export const NEXT_DELEGATE_JS = `
/** Whether the conversation on screen is a teammate's work on somebody's request: a page that is read. */
function sessionIsAsked() { return chat.conversation.indexOf("peer-") === 0; }

/**
 * Opens what a teammate did about a request. "asked" is the step's record: whom, the words sent and the message's id.
 * Only while the reader is still where they pressed: an answer that comes after they went elsewhere moves nothing.
 */
function openDelegation(asked) {
  var from = next.agents[chat.agentId];
  if (!asked || !asked.toId) return;
  var want = { agentId: asked.toId, from: from ? from.name : "", text: String(asked.text || ""), to: asked.to || "" }, key = chatTarget();
  var back = { agentId: chat.agentId, conversation: chat.conversation, session: chat.session || null, name: want.from }, press = chat.delegationPress = (chat.delegationPress || 0) + 1;
  var still = function () { return chat.delegationPress === press && next.view === "chat" && chatTarget() === key; };
  if (!asked.id) { chat.landPeer = want; openChat(want.agentId); return; }
  getJson("/api/conversations?agent=" + encodeURIComponent(want.agentId) + "&heard=" + encodeURIComponent(asked.id)).then(function (got) {
    var row = (got.conversations || [])[0];
    if (!still()) return;
    if (!row) { toast(t("ui.next.session.delegationUnheard", { name: want.to })); return; }
    chat.landPeer = { agentId: want.agentId, from: want.from, text: want.text, to: want.to, conversation: row.id };
    if (row.id === "main") openChat(want.agentId); else openSession(want.agentId, row.id, { label: clip(want.text, 60), askedBy: back });
  }, function (error) { if (still()) failed(error); });
}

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

/** Opens, marks and brings into view the fold that holds the request. */
function delegationShown(node) {
  node.open = true; node.classList.add("landed"); node.dataset.delegation = "1";
  node.scrollIntoView({ block: "center" });
}
/** The fold drawn for an entry of the conversation: by its key for teammates' messages, by its stretch for work nobody here asked for. */
function delegationFold(name, value) {
  var found = null;
  document.querySelectorAll("#view .thread details.fold").forEach(function (fold) { if (fold.dataset[name] === value) found = fold; });
  return found;
}

/**
 * After the teammate's conversation has been read: the fold that holds the request is opened, marked and brought into
 * view; or the page says it was not found. Asked once per press, and dropped if the page has moved on.
 *
 * A request the teammate had not asked for is, in its conversation, work nobody there asked for: it is inside one of the
 * folded stretches of such work, which the page reads only when opened. So those stretches are read, newest first and a few
 * at most, until one holds the request.
 */
function landDelegation() {
  var want = chat.landPeer;
  if (!want) return;
  var where = want.conversation || "main", here = function () { return next.view === "chat" && chat.agentId === want.agentId && chat.conversation === where; };
  if (!here()) { chat.landPeer = null; return; }
  if (chat.loadedFor !== chat.agentId) return;
  chat.landPeer = null;
  var missing = function () { toast(t("ui.next.session.delegationNotFound", { name: want.to })); };
  var at = delegationAt(chat.entries, want.from, want.text), entry = at < 0 ? null : chat.entries[at];
  var node = entry ? delegationFold("foldKey", "peer:" + where + ":" + (entry.at || at)) : null;
  if (node) { delegationShown(node); return; }
  if (where !== "main") return; // its own conversation opens with the request; nothing to look for further
  var stretches = chat.entries.filter(function (row) { return row.kind === "background"; }).reverse().slice(0, 8), agentId = chat.agentId, still = here;
  var held = [], failedRead = false;
  var look = function () {
    var stretch = stretches.shift();
    if (!stretch) {
      if (!still()) return;
      var fold = held.length === 1 && !failedRead ? delegationFold("span", held[0]) : null; // one stretch holds it, and every stretch was read
      if (fold) delegationShown(fold); else missing();
      return;
    }
    var span = stretch.first + "-" + stretch.last, onward = function () { if (still()) look(); };
    getJson("/api/transcript?agent=" + encodeURIComponent(agentId) + "&conversation=main&span=" + span).then(function (got) {
      if (delegationAt(got.entries || [], want.from, want.text) >= 0) held.push(span);
      onward();
    }, function () { failedRead = true; onward(); });
  };
  if (String(want.text || "").trim()) look(); else missing();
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
