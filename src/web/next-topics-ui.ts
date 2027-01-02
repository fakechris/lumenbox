/**
 * An agent's topics in other chats, inside its one conversation (INV-1896).
 *
 * Bob works almost only in Feishu topics. On 2026-11-15 they were cards at the foot of his main conversation, each a
 * "From Feishu" label over a line of raw markdown; a click swapped the whole page for that topic, and the way back was
 * a drop-down at the top. With several agents and several chats per agent the person no longer knew where they were.
 *
 * So an agent has one conversation. A topic sits in it at the time of its last answer, as the question that opened it
 * (marked with the chat it came through) and the agent's last answer as written; it opens in place, and the page never
 * leaves the agent. What is typed below always goes to the agent here.
 */
export const NEXT_TOPICS_JS = `
/** The chat a message came through, as its mark: a small icon, named in words for whoever cannot see it. */
var DOOR_MARKS = {
  feishu: { color: "#3370ff", path: "M5 7.5 12 4l7 3.5v6.2L12 20l-7-6.3Z M8.5 9.3l3.5 2 3.5-2" },
  dingtalk: { color: "#1677ff", path: "M7 5h7.5a3.5 3.5 0 0 1 0 7H10l3 7H9.6L7 12.5Z" },
  telegram: { color: "#2aabee", path: "M4.5 11.6 19 5.5l-2.6 13-4.6-3.6-2.4 2.3.3-3.6 6-5.6-7.6 4.7Z" }
};
function doorMark(door) {
  var mark = DOOR_MARKS[door], node = el("span", "door");
  if (!mark) return null;
  node.title = t("ui.next.door." + door); node.setAttribute("role", "img"); node.setAttribute("aria-label", node.title);
  node.style.background = mark.color;
  node.innerHTML = '<svg viewBox="0 0 24 24" width="12" height="12" aria-hidden="true"><path d="' + mark.path + '" fill="none" stroke="#fff" stroke-width="2" stroke-linejoin="round"/></svg>';
  return node;
}
function doorOf(conversation) { var door = /^(feishu|dingtalk|telegram)/.exec(conversation || ""); return door ? door[1] : ""; }

/** The topic state is one agent's: whichever way another agent was chosen, what was open for the last one is forgotten. */
function topicsOf(agentId) {
  if (chat.topicsFor === agentId) return;
  chat.topicsFor = agentId; chat.topics = {}; chat.topicSeen = {}; chat.topicExtra = []; chat.focusAsked = "";
  chat.conversations = []; chat.conversationsTotal = 0; chat.olderPending = false;
}

/**
 * The agent's conversations, thirty at a time with each one's last answer. The first page is the newest: read again, it
 * refreshes those rows and keeps the older ones the person asked for. A later page adds to the list, once.
 */
function loadConversations(id, offset) {
  if (offset) { if (chat.olderPending) return; chat.olderPending = true; }
  var request = offset ? 0 : ++store.ui.conversationAsked;
  getJson("/api/conversations?agent=" + encodeURIComponent(id) + "&replies=1&limit=30&offset=" + offset).then(function (got) {
    if (offset) chat.olderPending = false;
    if (chat.agentId !== id || (!offset && request !== store.ui.conversationAsked)) return;
    topicsOf(id);
    var fresh = got.conversations || [], have = {};
    (offset ? chat.conversations : fresh).forEach(function (row) { have[row.id] = true; });
    chat.conversations = offset ? chat.conversations.concat(fresh.filter(function (row) { return !have[row.id]; }))
      : fresh.concat(chat.conversations.filter(function (row) { return !have[row.id]; })); // a new topic moves the page down: keep by id, not by place
    chat.conversationsTotal = got.total || chat.conversations.length;
    topicsSeen(id);
    if (next.view === "chat") render();
  }, function () { if (offset) chat.olderPending = false; });
}

/** Everything said with the agent, here and in its topics, in time order: what search looks through and export writes. */
function conversationEntries(exportsByTopic) {
  var main = exportsByTopic ? exportsByTopic.get(chat.conversation) : chat.entries;
  if (!sessionIsMain()) return main.slice(); // a topic opened in the middle is searched and exported as itself (next-session-ui.ts)
  var blocks = chat.conversations.concat(chat.topicExtra).filter(function (row) { return row.id !== chat.conversation; }).map(function (row) {
    var door = doorOf(row.id), state = chat.topics[row.id], entries = exportsByTopic ? exportsByTopic.get(row.id) : state && state.entries;
    var said = entries ? entries.map(function (entry) { return marked(entry, door, row.id); }) : [{ kind: "text", role: "user", text: row.firstLine || "", source: door || undefined }]
      .concat(row.lastReply ? [{ kind: "text", role: "assistant", text: row.lastReply.text }] : []);
    return { at: topicTime(row), entries: said };
  }).sort(function (x, y) { return x.at.localeCompare(y.at); });
  var out = [];
  main.forEach(function (entry) {
    var at = entry.at || entry.to || entry.from;
    while (at && blocks.length && blocks[0].at < String(at)) out = out.concat(blocks.shift().entries);
    out.push(entry);
  });
  blocks.forEach(function (block) { out = out.concat(block.entries); });
  return out;
}

/**
 * Said in the chat, so marked with it: the record of a topic carries the chat in its name, not on each line. Words that
 * carried files also carry the topic's name, so each file opens from that conversation's copy (next-chat-ui.ts toldFile).
 */
function marked(entry, door, conversation) {
  var said = entry.kind === "text" && entry.role === "user" && !entry.source && door ? Object.assign({}, entry, { source: door }) : entry;
  return said.files && said.files.length ? Object.assign({}, said, { conversation: conversation }) : said;
}

/** A topic whose last answer is on screen has been read there: its count is cleared as the main conversation's is. */
function topicsSeen(id) {
  var agent = next.agents[id];
  if (!agent || !chatVisible() || !sessionIsMain()) return; // topics are on screen in the main conversation only
  ((agent.facts && agent.facts.unreadIn) || []).forEach(function (entry) {
    var row = chat.conversations.filter(function (candidate) { return candidate.id === entry.conversation; })[0];
    if (!row || row.id === chat.conversation || chat.topicSeen[row.id] === topicTime(row)) return;
    chat.topicSeen[row.id] = topicTime(row);
    postJson("/api/agents/viewed", { id: id, conversation: row.id }, undefined, { keepEdits: true }).then(refreshSoon, function () {});
  });
}

function topicTime(row) { return String((row.lastReply && row.lastReply.at) || row.lastAt || ""); }

/**
 * The topics set among what was said here by time: \`before(entry)\` gives those older than it, \`rest()\` the newer ones.
 * A result asked for in a topic stands under that topic; one from a topic not loaded stands at the time it was reported.
 * Results asked for here are not this function's: they stand at the foot of the conversation, as they always have.
 */
function topicsBetween(delivered) {
  var agent = next.agents[chat.agentId], results = {}, unread = {}, seen = {};
  delivered.forEach(function (row) { var where = row.conversation || "main"; (results[where] = results[where] || []).push(row); });
  ((agent && agent.facts && agent.facts.unreadIn) || []).forEach(function (entry) { unread[entry.conversation] = entry.count; });
  var queue = chat.conversations.concat(chat.topicExtra).filter(function (row) {
    if (row.id === chat.conversation || seen[row.id] || !sessionIsMain()) return false; // a session shows itself, not the agent's other topics
    seen[row.id] = true; return true;
  }).map(function (row) { return { at: topicTime(row), draw: function () { return topicNode(row, results[row.id] || [], unread[row.id]); } }; });
  Object.keys(results).filter(function (where) { return where !== chat.conversation && !seen[where] && sessionIsMain(); }).forEach(function (where) {
    results[where].forEach(function (row) { queue.push({ at: String((row.report && row.report.at) || row.createdAt || ""), draw: function () { return resultCard(row); } }); });
  });
  queue.sort(function (x, y) { return x.at.localeCompare(y.at); });
  function take(until) {
    var out = [];
    while (queue.length && (until === undefined || queue[0].at < until)) out.push(queue.shift().draw());
    return out;
  }
  return { before: function (entry) { var at = entry.at || entry.to || entry.from; return at ? take(String(at)) : []; }, rest: function () { return take(); } };
}

/** One topic: closed, the question and the last answer; open, everything said there, drawn as this conversation is. */
function topicNode(row, results, unread) {
  var id = row.id, door = doorOf(id), state = chat.topics[id], node = el("div", "topic"), foot = el("div", "why");
  node.dataset.topic = id; foot.classList.add("topic-foot");
  if (state && state.entries) {
    var body = el("div", "topic-body");
    drawEntries(body, state.entries.map(function (entry) { return marked(entry, door, id); }), null, id);
    node.appendChild(body);
  } else {
    var asked = el("div", "msg-me"), mark = doorMark(door);
    if (mark) asked.appendChild(mark);
    asked.appendChild(document.createTextNode(row.firstLine || t("ui.next.chat.another")));
    node.appendChild(asked);
    if (row.lastReply) node.appendChild(rich(row.lastReply.text + (row.lastReply.cut ? " …" : ""), "msg"));
  }
  var marks = [], agent = next.agents[chat.agentId];
  // Whether it is being answered is the store's to say: the turns in flight, read and kept by turn id (page-store.ts, INV-2853).
  if (storeRunningIn(store, chat.agentId, id)) marks.push(t("ui.next.chat.working", { name: agent ? agent.name : "" }));
  if (results.length) marks.push(t("ui.next.chat.waitsHere", { n: results.length }));
  if (unread) marks.push(t("ui.next.chat.unreadHere", { n: unread }));
  if (topicTime(row)) marks.push(agoText(topicTime(row)));
  foot.textContent = marks.join(" · ");
  var toggle = el("button", "elsewhere", t(state && state.entries ? "ui.next.chat.topicClose" : state ? "ui.next.chat.topicOpening" : "ui.next.chat.topicOpen"));
  toggle.addEventListener("click", function () { if (chat.topics[id]) { delete chat.topics[id]; render(); } else openTopic(id); });
  foot.appendChild(toggle);
  node.appendChild(foot);
  results.forEach(function (result) { node.appendChild(resultCard(result)); });
  return node;
}

/**
 * Read a topic, or read an open one again (what is shown stays until the new read lands). Only the newest read is kept.
 * Quiet while the page is being drawn: the answer's arrival draws it again. A longer \`tail\` reads further back.
 */
function openTopic(id, quiet, tail) {
  var agentId = chat.agentId, was = chat.topics[id] || {}, request = ++chat.topicAsked;
  chat.topics[id] = { entries: was.entries, loading: true, request: request, tail: tail || was.tail || 0 };
  if (!quiet) render();
  var url = "/api/transcript?sent=1&requests=1" + (chat.topics[id].tail ? "&tail=" + chat.topics[id].tail : "");
  if (chat.focus === id) url += anchorQuery(); // next-land-ui.ts
  getJson(url + "&agent=" + encodeURIComponent(agentId) + "&conversation=" + encodeURIComponent(id)).then(function (entries) {
    var state = chat.topics[id];
    if (chat.agentId !== agentId || !state || state.request !== request) return;
    chat.topics[id] = { entries: entries, request: request, tail: state.tail };
    postJson("/api/agents/viewed", { id: agentId, conversation: id }, undefined, { keepEdits: true }).then(refreshSoon, function () {});
    render();
  }, function (error) {
    var state = chat.topics[id];
    if (chat.agentId !== agentId || !state || state.request !== request) return;
    // Not opened: the person may open it again; a topic asked for by a link is not asked for again on its own.
    if (state.entries) chat.topics[id] = { entries: state.entries, request: request, tail: state.tail }; else delete chat.topics[id];
    if (chat.focus === id) chat.focus = "";
    failed(error); render();
  });
}

/** Older topics than the thirty newest, asked for. */
function olderTopicsButton() {
  if (!(chat.conversationsTotal > chat.conversations.length) || !sessionIsMain()) return null;
  var more = el("button", "elsewhere", t("ui.next.chat.older", { n: chat.conversationsTotal - chat.conversations.length }));
  more.disabled = chat.olderPending;
  more.addEventListener("click", function () { loadConversations(chat.agentId, chat.conversations.length); });
  return more;
}

/** A topic asked for by name (a link, the work panel): opened where it sits and brought into view. True while it is being brought. */
function focusTopic(view) {
  var id = chat.focus;
  if (!id) return false;
  var node = Array.prototype.filter.call(view.querySelectorAll("[data-topic]"), function (candidate) { return candidate.dataset.topic === id; })[0];
  if (!node) {
    // Older than the topics loaded: read that one by name, once; an answer for another agent or another ask is not this one's.
    if (chat.focusAsked !== id) {
      var agentId = chat.agentId;
      chat.focusAsked = id;
      getJson("/api/conversations?agent=" + encodeURIComponent(agentId) + "&replies=1&ids=" + encodeURIComponent(id)).then(function (got) {
        if (chat.agentId !== agentId || chat.focusAsked !== id) return;
        chat.topicExtra = chat.topicExtra.concat(got.conversations || []);
        if (!(got.conversations || []).length) chat.focus = ""; // gone, or never this agent's: the conversation as it is
        render();
      }, function () { if (chat.agentId === agentId && chat.focusAsked === id) { chat.focus = ""; render(); } });
    }
    return false;
  }
  if (!chat.topics[id]) openTopic(id, true);
  node.scrollIntoView({ block: "start" });
  return true;
}

/** Another of the agent's conversations, asked for from elsewhere on the page: the agent's conversation, with that topic open. */
/** Whether the panel stands beside the conversation (a wide window) instead of over it. */
function panelDocked() { return typeof matchMedia === "function" && matchMedia("(min-width: 1100px)").matches; }
/** Shows a conversation. "beside" is asked from the panel: where the panel stands beside the conversation it stays open, so what was being read is not lost. */
function showConversation(agentId, conversation, beside) {
  if (typeof orgEditor !== "undefined" && orgEditor) return leaveForApp(Object.assign({ agent: agentId }, conversation ? { conversation: conversation } : {}));
  // A timed task's, a run's or a teammate's work is read on the right, over the agent's main conversation in the middle.
  if (besideOwn(conversation)) { openSession(agentId, conversation); return; }
  screen2.turns++; // gone to a topic of the same conversation is gone, too (sideSpot)
  sideAway(); if (agentId !== chat.agentId || !sessionIsMain()) openChat(agentId, undefined, beside && panelDocked()); // topics open in the main conversation
  enterChat(); if (!(beside && panelDocked())) closePanel();
  if (conversation && conversation !== chat.conversation) chat.focus = conversation; else chat.jump = true;
  render();
}

/**
 * What happens in a topic while the page is open. Whether it is being answered is the store's (the line under it is drawn
 * from the turns in flight). Here: its record may have changed, so an open topic is read again — on any event that names
 * it but the words and steps that stream (storeRecordEvent), so an event nobody listed here cannot leave an open topic
 * showing what is no longer so (INV-2853). The list of topics is read again when something was said or a turn ended.
 */
function topicEvent(event) {
  var id = event.conversation;
  if (!id || !storeRecordEvent(event.type)) return;
  if (typeof recapEvent === "function") recapEvent(event);
  if (event.type === "prompt" || event.type === "turn_finished" || event.type === "turn_failed" || event.type === "turn_interrupted") loadConversations(chat.agentId, 0);
  if (chat.topics[id]) openTopic(id, true); // open or still opening: read again, and the read under way gives way to this one
}
`;
