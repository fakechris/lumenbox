/**
 * A piece of work an agent asked a teammate for (INV-3304). The teammate does it in a conversation of that work's own
 * (peerWorkConversation, work-attention.ts): not its main conversation, and not one the sender's record names. So "open it"
 * finds that conversation among the teammate's by what the record holds on both sides, who sent the request and the words
 * that were sent, and opens it in the middle as a session. Found only when both are the same; never by when it happened.
 *
 * Its page is read, not written to: what a person's words there would start has not been established (INV-3313), so the
 * page says to tell the agent that asked. Where the request is not in a conversation of its own (the teammate was already
 * on that work, or an older record), the teammate's main conversation is opened at the message; and where it is not there
 * either, the page says it could not show which message it was.
 */
export const NEXT_DELEGATE_JS = `
/** Whether the conversation on screen is a teammate's work on somebody's request: a page that is read. */
function sessionIsAsked() { return chat.conversation.indexOf("peer-") === 0; }

/**
 * Opens what a teammate did about a request. "asked" is the step's record: whom, and the words sent. The teammate's
 * conversations that are work on requests are read, newest first and a few at most, until one opens with this request.
 */
function openDelegation(asked) {
  var from = next.agents[chat.agentId];
  if (!asked || !asked.toId) return;
  var want = { agentId: asked.toId, from: from ? from.name : "", text: String(asked.text || ""), to: asked.to || "" };
  var back = { agentId: chat.agentId, conversation: chat.conversation, name: want.from }, press = chat.delegationPress = (chat.delegationPress || 0) + 1;
  // Only while the reader is still where they pressed: an answer that comes after they went elsewhere moves nothing.
  var still = function () { return chat.delegationPress === press && next.view === "chat" && chat.agentId === back.agentId && chat.conversation === back.conversation; };
  var inMain = function () { if (!still()) return; chat.landPeer = want; openChat(want.agentId); };
  if (!want.text.trim() || !want.from) { inMain(); return; }
  getJson("/api/conversations?agent=" + encodeURIComponent(want.agentId) + "&asked=1&limit=200").then(function (got) {
    var theirs = (got.conversations || []).filter(function (row) { return String(row.id).indexOf("peer-") === 0; }).slice(0, 12);
    var look = function () {
      var row = theirs.shift();
      if (!still()) return;
      if (!row) { inMain(); return; }
      getJson("/api/transcript?agent=" + encodeURIComponent(want.agentId) + "&conversation=" + encodeURIComponent(row.id)).then(function (read) {
        if (!still()) return;
        if (delegationAt(Array.isArray(read) ? read : read.entries, want.from, want.text) < 0) { look(); return; }
        chat.landPeer = { agentId: want.agentId, from: want.from, text: want.text, to: want.to, conversation: row.id };
        openSession(want.agentId, row.id, { label: clip(want.text, 60), askedBy: back });
      }, look);
    };
    look();
  }, inMain);
}

/** Where in the conversation on screen a teammate's message is: the newest that this sender sent with these words, or -1. */
function delegationAt(entries, from, text) {
  var want = String(text || "").trim(), found = -1;
  if (!want || !from) return -1;
  (entries || []).forEach(function (entry, index) {
    if (entry.kind !== "peer") return;
    if ((entry.messages || []).some(function (message) { return message.from === from && String(message.text || "").trim() === want; })) found = index;
  });
  return found;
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
  var look = function () {
    var stretch = stretches.shift();
    if (!stretch) { if (still()) missing(); return; }
    getJson("/api/transcript?agent=" + encodeURIComponent(agentId) + "&conversation=main&span=" + stretch.first + "-" + stretch.last).then(function (got) {
      if (!still()) return;
      if (delegationAt(got.entries || [], want.from, want.text) < 0) { look(); return; }
      var fold = delegationFold("span", stretch.first + "-" + stretch.last);
      if (fold) delegationShown(fold); else missing();
    }, function () { if (still()) missing(); });
  };
  if (String(want.text || "").trim()) look(); else missing();
}

/** The pieces of work asked of teammates in the conversation on screen, newest first: whom, the words, and whether they have answered. */
function delegationsHere() {
  var out = [];
  (chat.entries || []).forEach(function (entry) {
    if (entry.kind !== "tools") return;
    (entry.tools || []).forEach(function (tool) { if (tool.delegate && !tool.isError) out.push({ asked: tool.delegate, at: entry.at || "" }); });
  });
  return out.reverse();
}
`;
