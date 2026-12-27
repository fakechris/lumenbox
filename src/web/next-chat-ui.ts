import { NEXT_JOURNEYS_JS } from "./next-journeys-ui.ts";
import { MENTION_NEXT } from "./mention-ui.ts";
import { requestControlNames } from "../host/request-controls.ts";
import { MODEL_CALLS_JS } from "./next-model-calls-ui.ts";
import { CHAT_SYNC_JS } from "./next-chat-sync.ts";
import { NEXT_CHAT_LIVE_JS } from "./next-chat-live-ui.ts";
import { NEXT_STORE_JS } from "./next-store-ui.ts";
import { NEXT_DRAFT_JS } from "./next-draft-ui.ts";
import { NEXT_TYPING_JS } from "./next-typing-ui.ts";
/**
 * The conversation with one agent — the page's main line (INV-1825).
 *
 * A person remembers who they asked. So the landing is the agents on a computer and the conversation
 * with one of them, and that agent's work sits pinned at the top of its conversation rather than in a
 * list somewhere else. Default level (docs/99 §6): what was said. An agent's steps and what passed
 * between agents are one folded line each, opened on demand; the host's own notes are not shown.
 */
export const NEXT_CHAT_JS = `
${MODEL_CALLS_JS}
${NEXT_STORE_JS}
${CHAT_SYNC_JS}
${NEXT_CHAT_LIVE_JS}
${NEXT_DRAFT_JS}
${NEXT_TYPING_JS}
var chat = { sent: [], agentId: "", conversation: "main", conversations: [], forks: [], plan: null, box: "", entries: [], live: null,
  loading: "", loadedFor: "", request: 0, jump: false, liveSurfaces: {}, find: "", changing: "", tail: 0,
  pendingSendNow: new Map(),
  topicsFor: "", topics: {}, topicSeen: {}, topicExtra: [], topicAsked: 0, olderPending: false, focus: "", focusAsked: "",
  unread: [], expandedMsgs: {}, anchor: null, landed: "", markQuestion: "", session: null }; // what the server's queue says the agent has not read yet (INV-2386), and unfolded long user messages (INV-2545)
// sending: drafts that came back with the id they were being sent under; restored: whose are back (next-draft-ui.ts). lent: the box holds the cursor without having been given it (next-typing-ui.ts).
var chatComposer = { key: "", drafts: new Map(), quotes: new Map(), pending: new Set(), notices: new Map(), sending: new Map(), restored: "", lent: "" };
${NEXT_JOURNEYS_JS}
var markdown = window.markdownit ? window.markdownit({ html: false, linkify: true, breaks: true }) : null;

function agentsHere() {
  var rows = Object.keys(next.agents)
    .map(function (id) { return next.agents[id]; })
    .filter(function (agent) { return !chat.box || agent.boxId === chat.box; });
  return rowOrder(rows, "recent");
}
/** The sandboxes to choose between: the ones the server lists, else the ones the agents name. */
function boxesKnown() {
  if (boxes.list.length) return boxes.list.map(function (box) {
    return { id: box.id, name: box.name, kind: box.kind, connected: box.connected !== false,
      personal: !!box.personal, yours: !!box.yours, members: box.members, detail: box.detail };
  });
  var seen = {}, list = [];
  Object.keys(next.agents).forEach(function (id) {
    var agent = next.agents[id];
    if (agent.boxId && !seen[agent.boxId]) { seen[agent.boxId] = true; list.push({ id: agent.boxId, name: agent.boxName || agent.boxId, connected: true }); }
  });
  return list;
}
/** What needs the person from this agent: its own waiting state, or an inbox item on one of its tasks. */
function agentOwes(agent) {
  if (agent.facts && agent.facts.awaiting) return true;
  return next.mine.some(function (item) {
    var row = taskRows().filter(function (candidate) { return candidate.id === item.ref; })[0];
    return row && row.assigneeId === agent.id;
  });
}

function messageTime(at, entry) {
  if (typeof at !== "string" || !at || !Number.isFinite(Date.parse(at))) return null;
  var date = new Date(at), age = nextAgo(date.toISOString(), Date.now());
  var relative = t("ui.next.time." + age.key, { n: age.n });
  var exact = new Intl.DateTimeFormat(document.documentElement.lang || undefined, {
    year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", timeZoneName: "short"
  }).format(date);
  var detail = el("details", "msg-time"), summary = el("summary", "msg-time-summary");
  // A person's message is drawn from the page's own copy while it is sent, from the queue while it waits unread and from
  // the record once a turn took it in. It is one message throughout, so its fold is named by its id and the time shown,
  // which those three share: named by what only one of them carries, an opened time closed and lost focus at each change (INV-2681).
  var own = entry !== undefined && entry.role === "user" && entry.causedBy && entry.causedBy.length > 0;
  if (entry !== undefined) detail.dataset.foldKey = "message-time:" + JSON.stringify(own ? ["user", entry.causedBy, date.toISOString()] : [
    entry.role || "", entry.causedBy || [], entry.messageId || entry.id || "", entry.turnId || "",
    entry.executionId || "", entry.textThrough === undefined ? "" : entry.textThrough,
    entry.messageAt !== undefined ? entry.messageAt : entry.at || ""
  ]);
  var node = el("time", "msg-time-relative", relative);
  node.setAttribute("datetime", date.toISOString());
  node.setAttribute("title", exact);
  summary.setAttribute("aria-label", relative + ", " + exact);
  summary.appendChild(node);
  detail.appendChild(summary);
  if (entry && entry.role === "assistant" && entry.answeredBy) {
    exact += " · " + (entry.fallbackFrom ? t("ui.next.session.switched", { name: entry.answeredBy, from: entry.fallbackFrom }) : entry.answeredBy);
    detail.dataset.answeredBy = entry.answeredBy;
  }
  detail.appendChild(el("span", "msg-time-exact", exact));
  if (entry && entry.turnId) {
    var calls = el("button", "quiet", t("ui.next.calls.open")), records = el("div", "call-records");
    calls.type = "button"; records.hidden = true;
    calls.onclick = function () { showModelCalls(calls, entry, entry.agentId); };
    detail.appendChild(calls); detail.appendChild(records);
  }
  return detail;
}

function refreshMessageTimes(now) {
  if (typeof document === "undefined" || next.view !== "chat") return;
  document.querySelectorAll("time.msg-time-relative").forEach(function (node) {
    var at = node.getAttribute("datetime"), parsed = Date.parse(at || "");
    if (!Number.isFinite(parsed)) return;
    var age = nextAgo(new Date(parsed).toISOString(), now), relative = t("ui.next.time." + age.key, { n: age.n });
    node.textContent = relative;
    if (node.parentElement) node.parentElement.setAttribute("aria-label", relative + ", " + node.title);
  });
}

function refreshVisibleMessageTimes() {
  if (typeof document !== "undefined" && !document.hidden) refreshMessageTimes(Date.now());
}

if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
  document.addEventListener("visibilitychange", refreshVisibleMessageTimes);
}

if (typeof window !== "undefined" && typeof window.setInterval === "function") {
  window.setInterval(function () { refreshMessageTimes(Date.now()); }, 60000);
}

/** One agent's row in the sidebar. */
function agentRow(agent) {
  var row = el("button", "agent"), body = el("span", "body");
  row.setAttribute("aria-current", String(next.view === "chat" && agent.id === chat.agentId));
  row.title = agent.name + (agent.title ? " · " + agent.title : "");
  var title = el("div", "title-row"); title.appendChild(el("span", "title", agent.name));
  // The one that answers this person's direct messages in a chat channel (INV-2221).
  if (settings.me && settings.me.homeAgentId === agent.id) { var mark = el("span", "home-mark", t("ui.next.agent.home")); mark.title = t("ui.next.member.isHome"); title.appendChild(mark); }
  var deliverables = taskRows().filter(function (row) { return row.assigneeId === agent.id && typeof nextStateOf === "function" && nextGroupOf(nextStateOf(row).key) !== "done"; })
    .reduce(function (sum, row) { return sum + ((row.deliverables && row.deliverables.length) || 0); }, 0);
  if (deliverables > 0) {
    var badge = el("span", "deliver-mark", "📎" + deliverables);
    badge.title = t("ui.next.agent.deliverables", { n: deliverables });
    title.appendChild(badge);
  }
  body.appendChild(title);
  var owes = agentOwes(agent), roleLine = lineNode("role", memberLine(agent));
  if (owes && roleLine.classList && roleLine.classList.add) roleLine.classList.add("role-warn");
  body.appendChild(roleLine); // blocker highlighted in warn tone (INV-2546)
  row.appendChild(el("span", "who", initial(agent.name)));
  row.appendChild(body);
  if (member.paused[agent.id]) row.appendChild(el("span", "chip", t("ui.next.agent.paused")));
  else if (owes) row.appendChild(el("span", "chip-need", t("ui.next.agent.needs")));
  else if (agentRunning(agent)) row.appendChild(el("span", "dot"));
  else if (agent.facts && agent.facts.unreadCount) row.appendChild(el("span", "count", agent.facts.unreadCount));
  row.addEventListener("click", function () { openChat(agent.id); });
  return row;
}

/**
 * The sidebar (docs/112 §4): a heading per sandbox this person may use — "Your sandbox · Ready" for theirs — with the agents
 * in it under it, and why one is not ready with the button that works (first-screen-ui.ts). The one pressed is what the team
 * chips narrow; a new agent goes in the person's own sandbox unless they choose another (memberTarget, INV-2420).
 */
function renderSide() {
  var known = boxesKnown(), sandboxes = mySandboxes(known), list = $("agents");
  var chosen = function (id) { return sandboxes.some(function (box) { return box.id === id; }) || known.some(function (box) { return box.id === id; }); };
  var preferred = next.agents[chat.agentId] || next.agents[settings.me?.homeAgentId] || next.agents[chat.defaultId];
  if (!chat.box || !chosen(chat.box)) chat.box = preferred?.boxId || (sandboxes.length === 1 ? sandboxes[0].id : "");
  var everyone = agentsHere(), here = inTeam(everyone, teams.chosen);
  renderTeams(everyone);
  // The agent being talked to stays the one talked to when the list is narrowed to another team.
  // Before the agents are read there is nobody to compare with: a link that names an agent keeps naming it until then.
  if (!chat.agentId && !chat.missingAgent) {
    var start = here.find(function (row) { return row.id === preferred?.id; }) || (everyone.length === 1 && here.length === 1 && here[0]);
    if (start) setChatTarget(start.id);
  }
  list.replaceChildren();
  var all = rowOrder(Object.keys(next.agents).map(function (id) { return next.agents[id]; }), "recent");
  sandboxes.forEach(function (box) {
    list.appendChild(sandboxHeading(box));
    var why = sandboxWhy(box); if (why) list.appendChild(why);
    (box.id === chat.box ? here : all.filter(function (agent) { return box.id && agent.boxId === box.id; })).forEach(function (agent) { list.appendChild(agentRow(agent)); });
  });
  if (!sandboxes.length) here.forEach(function (agent) { list.appendChild(agentRow(agent)); });
  boxNotice();
  if (typeof renderSideNeeds === "function") renderSideNeeds();
  else {
    var needs = $("needs");
    needs.hidden = next.mine.length === 0;
    needs.textContent = t("ui.next.side.needs", { n: next.mine.length });
  }
}

function openChat(agentId, conversation, beside) {
  if (!beside && typeof panel !== "undefined" && panel.taskId && (agentId !== chat.agentId || (conversation || "main") !== chat.conversation)) closePanel();
  chat.find = ""; $("find").hidden = true; $("find-text").value = ""; sideAway();
  setChatTarget(agentId, conversation); // another agent's half-written words and its thread are not this one's
  // Out of another view, the address leaves it too: else ?view=settings stayed and a reload went back to Settings (INV-2324).
  if (next.view !== "chat") { selectView("chat", "", beside); writeViewAddress("chat"); }
  document.body.dataset.open = "1";
  if (agentId) firstScreenSee("opened"); // getting started's "Your agent" is done (first-screen-ui.ts)
  if (next.agents[agentId] && next.agents[agentId].boxId) chat.box = next.agents[agentId].boxId; // an agent on another computer brings its computer with it
  render();
  seeChat(false); // the conversation was already loaded: a click on it is a look too (INV-2369)
}

/**
 * Where the person is — the computer and the agent — kept in the address and in this browser, so a reload
 * stays put and a new sign-in comes back to it (INV-2064). Drawn from the chat view only: the other views
 * keep their own address.
 */
var PLACE_KEY = "lumen-place";
function rememberPlace() {
  if (next.view !== "chat" || screen2.popping) return;
  // The address names the agent only while its conversation is open: that is how readViewAddress reads it back,
  // and a narrow screen showing the list is not in a conversation. Nothing else in the address is touched.
  var url = new URL(location.href), open = !!chat.agentId && document.body.dataset.open === "1";
  ["agent", "conversation", "asker", "askerTalk", "m"].forEach(function (key) { url.searchParams.delete(key); });
  if (open) { url.searchParams.set("agent", chat.agentId); sideAddress(url); }
  if (url.href !== location.href) history.replaceState(history.state, "", url);
  try { localStorage.setItem(PLACE_KEY, JSON.stringify({ box: chat.box || "", agent: chat.agentId || "" })); } catch (error) {}
}
/** The remembered place, when the address names none. */
function recallPlace() {
  var place = null; try { place = JSON.parse(localStorage.getItem(PLACE_KEY) || "null"); } catch (error) {}
  if (!place || typeof place !== "object") return;
  if (typeof place.box === "string") chat.box = place.box;
  // Chosen, not opened: on a narrow screen a new visit still lands on the list, with that agent marked.
  if (typeof place.agent === "string" && place.agent) chat.agentId = place.agent;
}

/** What a person does with something that was said: shown on hover, never by default. */
function messageTools(entry, time) {
  var bar = el("div", "msg-tools");
  function tool(label, run) { var button = el("button", "", label); button.addEventListener("click", run); bar.appendChild(button); }
  tool(t("ui.next.msg.copy"), function () { navigator.clipboard.writeText(entry.text).then(function () { toast(t("ui.next.msg.copied")); }, failed); });
  if (entry.sidePoint && !watchOnly()) tool(t("ui.next.msg.branch"), function () { openSidechat(entry); });
  if (!entry.agentId || !/^(routine\\/|sidechat-)/.test(entry.conversation)) tool(t("ui.next.msg.quote"), function () { selectMessageQuote(entry); sideAway(); $("composer-text").focus(); });
  if (entry.turnId && time) tool(t("ui.next.calls.details"), function () { toggleReplyCalls(time); });
  if (!entry.agentId && entry.role === "user" && entry.text && !watchOnly()) tool(t("ui.next.msg.again"), function () { editMessageCopy(entry.text); });
  return bar;
}

function messageQuoteBody(quote, text) {
  var quoted = quote.text.split(String.fromCharCode(10)).slice(0, 6).map(function (line) { return "> " + line; }).join(String.fromCharCode(10));
  var nl = String.fromCharCode(10), lines = text.split(nl), header = "";
  while (lines.length && ${JSON.stringify(requestControlNames.map(name => "[" + name + "]"))}.includes(lines[0].trim())) header += lines.shift() + nl;
  return header + quoted + (lines.length ? nl + nl + lines.join(nl) : "");
}

function renderMessageQuote(key) {
  var preview = $("composer-quote");
  if (!preview) return;
  var target = key || chatComposer.key, quote = chatComposer.quotes.get(target);
  preview.hidden = target !== chatComposer.key || !quote;
  if (!quote || target !== chatComposer.key) return;
  $("composer-quote-author").textContent = quote.author;
  $("composer-quote-text").textContent = quote.text.split(String.fromCharCode(10)).slice(0, 6).join(String.fromCharCode(10));
}

function selectMessageQuote(entry) {
  var agent = next.agents[entry.agentId || chat.agentId] || {};
  var text = typeof entry.text === "string" ? entry.text : "";
  chatComposer.quotes.set(chatTarget(), {
    author: entry.role === "user" ? t("ui.next.chat.you") : agent.name || t("ui.next.msg.agent"),
    text: text.split(String.fromCharCode(10)).slice(0, 6).join(String.fromCharCode(10))
  });
  draftKeep(chatTarget()); renderMessageQuote(chatComposer.key); renderChatSend();
}

function clearMessageQuote(key) {
  var target = key || chatComposer.key;
  if (!target || !chatComposer.quotes.delete(target)) return false;
  draftKeep(target);
  if (target === chatComposer.key) {
    renderMessageQuote(target); renderChatSend(); $("composer-text").focus();
  }
  return true;
}

function bubble(entry, bare) {
  if (entry.routine && entry.told) return routineChatCard(entry);
  if (entry.aside && !entry.live) {
    var aside = el("div", "aside", entry.text), asideTime = messageTime(entry.messageAt !== undefined ? entry.messageAt : entry.at, entry);
    if (asideTime) aside.appendChild(asideTime);
    return aside;
  }
  var isLong = entry.role === "user" && typeof entry.text === "string" && (entry.text.length > 500 || entry.text.split("\\n").length > 8);
  var isRoutineBrief = entry.role === "user" && entry.source === "routine" && typeof entry.text === "string" && entry.text.startsWith("[scheduled]");
  var isFoldable = isLong || isRoutineBrief;
  var msgKey = isFoldable ? ((entry.causedBy && entry.causedBy[0]) || (entry.at ? entry.at + ":" + entry.text.slice(0, 32) : entry.text.slice(0, 64))) : "";
  var expandedMap = typeof chat !== "undefined" && chat.expandedMsgs ? chat.expandedMsgs : null;
  var isExpanded = !!(isFoldable && expandedMap && expandedMap[msgKey]);
  var baseCls = isRoutineBrief ? "msg-scheduled-hint" : entry.role === "user" ? (entry.unread ? "msg-me unread" : "msg-me") : "msg";
  var node = el("div", isFoldable && !isExpanded ? baseCls + " msg-folded" : baseCls);
  var pathContent = node;
  if (!bare) node.tabIndex = 0; // reachable by keyboard, so its tools are too
  if (entry.role === "user") {
    if (isFoldable) {
      var summary = isRoutineBrief ? el("span", "msg-routine-summary", t("ui.next.chat.scheduledInstructions")) : null;
      var body = el("div", "msg-body", entry.text);
      pathContent = body;
      if (summary) {
        summary.hidden = isExpanded;
        body.hidden = !isExpanded;
        node.appendChild(summary);
      }
      var toggle = el("button", "msg-more", t(isExpanded ? "ui.next.chat.readLess" : "ui.next.chat.readMore"));
      toggle.type = "button";
      toggle.setAttribute("aria-expanded", String(isExpanded));
      toggle.addEventListener("click", function () {
        var nowOpen = !(expandedMap && expandedMap[msgKey]);
        if (expandedMap) expandedMap[msgKey] = nowOpen;
        if (summary) summary.hidden = nowOpen;
        if (isRoutineBrief) body.hidden = !nowOpen;
        if (node.classList && node.classList.toggle) node.classList.toggle("msg-folded", !nowOpen);
        toggle.textContent = t(nowOpen ? "ui.next.chat.readLess" : "ui.next.chat.readMore");
        toggle.setAttribute("aria-expanded", String(nowOpen));
      });
      if (isRoutineBrief) node.appendChild(toggle);
      node.appendChild(body);
      if (!isRoutineBrief) node.appendChild(toggle);
    } else {
      // A reply that quotes: the quoted words stand over the bubble as their own mark, and the bubble holds the person's own.
      var parts = typeof nextQuotedParts === "function" && typeof entry.text === "string" ? nextQuotedParts(entry.text) : undefined;
      node.textContent = parts ? parts.rest : entry.text;
      if (parts) { var cited = el("span", "msg-quote", parts.quote.split(String.fromCharCode(10)).join(" ")); cited.title = parts.quote; node.classList.add("has-quote"); node.insertBefore(cited, node.firstChild); }
    }
  } else if (markdown) node.innerHTML = markdown.render(entry.text, { live: bare }); // raw HTML is off in the renderer: what is said cannot become markup
  else node.textContent = entry.text;
  var pathAgent = typeof next !== "undefined" && typeof chat !== "undefined" && next.agents ? next.agents[entry.agentId || chat.agentId] : null;
  if (pathAgent && pathAgent.boxId && typeof linkifyWorkspacePaths === "function") linkifyWorkspacePaths(pathContent, pathAgent.boxId, entry.agentId);
  if (entry.role === "user" && entry.handed && entry.handed.length) node.appendChild(handedFiles(entry)); // what it carried (INV-2492)
  // Said on a card: the person's words quote the work they answer, as a reply quotes a message (INV-2379); the quote opens it.
  if (entry.answers) {
    var quote = el("button", "quote", t("ui.next.chat." + (entry.answers.what === "returned" ? "returnedOn" : "answeredOn"), { title: clip(entry.answers.title, 80) }));
    quote.addEventListener("click", function () { openPanel(entry.answers.task); });
    node.insertBefore(quote, node.firstChild);
  }
  node.querySelectorAll("a").forEach(function (link) {
    link.target = "_blank"; link.rel = "noopener noreferrer";
    var href = link.getAttribute("href");
    if (href && href.indexOf("/?view=settings&pane=mine&skillDraft=") === 0) {
      var params = new URLSearchParams(href.slice(2));
      params.set("lang", "{{@locale}}");
      link.href = "/?" + params.toString();
      link.target = "_self";
      link.addEventListener("click", function (event) {
        if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        navigateView("settings", "mine", link.href);
      });
    }
  });
  // Words filed as a person's that the record cannot attribute are said to be so, not shown as theirs.
  if (entry.provenance === "unknown") node.insertBefore(el("div", "why", t("ui.next.chat.unknown")), node.firstChild);
  // Where a request came from when it was not typed here: the chat it arrived through, or a routine.
  if (entry.source && !isRoutineBrief) node.insertBefore(doorMark(entry.source) || el("div", "why", t("ui.next.chat.source." + entry.source)), node.firstChild);
  (entry.files || []).forEach(function (file) { toldFile(file, entry.conversation || chat.conversation, entry.agentId).forEach(function (one) { node.appendChild(one); }); });
  if (entry.role === "assistant" && typeof drawChecklist === "function") drawChecklist(node);
  if (entry.role === "assistant" && typeof entry.text === "string" && typeof renderEntityPills === "function") {
    renderEntityPills(node, entry.text);
  }
  var at = messageTime(entry.messageAt !== undefined ? entry.messageAt : entry.at, entry);
  if (at) node.appendChild(at);
  if (!bare) node.appendChild(messageTools(entry, at));
  if (!bare && entry.sidePoint) sidechatLinks(node, entry);
  if (entry.lost) node.appendChild(el("div", "why", t("ui.next.chat.notDelivered", { name: (next.agents[chat.agentId] || {}).name || "" })));
  // A reply that did not reach its chat says so on itself (INV-2849): the server marks the entry by the reply's own id (next-views-ui.ts).
  if (entry.undelivered && typeof undeliveredMark === "function") { node.dataset.undelivered = entry.undelivered.id; node.appendChild(undeliveredMark(entry.undelivered)); }
  // A message no turn could be started on says so on itself too, in the conversation it was sent in (next-store-ui.ts).
  var unstarted = typeof notStartedMark === "function" ? notStartedMark(entry, entry.conversation || chat.conversation) : null;
  if (unstarted) node.appendChild(unstarted);
  return node;
}

/**
 * A file a Tell carried (INV-1853), as a card. A task's deliverable opens from the task's copy. Any other file opens from the
 * copy kept as it was sent (INV-2770), the bytes a phone opens too, whatever the sandbox did to it since; one sent before
 * copies were kept, or whose copy could not be written, opens from the sandbox as it always did. A copy let go or removed
 * (INV-2769) is said under the name, and the card opens nothing: the sandbox's file now may not be what was sent.
 */
function toldFile(file, conversation, agentId) {
  var gone = !file.deliverable && (file.copyGone === "space-limit" || file.copyGone === "removed");
  if (gone) return [el("span", "file", file.name), el("div", "why", t("ui.next.chat.copyGone." + file.copyGone))];
  var card = el("a", "file", file.name), q = encodeURIComponent;
  card.href = file.deliverable ? "/api/tasks/deliverable?task=" + q(file.deliverable.task) + "&id=" + q(file.deliverable.id)
    : file.sha256 ? "/api/sent-file?agent=" + q(agentId || chat.agentId) + "&conversation=" + q(conversation || "main") + "&sha256=" + q(file.sha256) + "&name=" + q(file.name)
    : "/api/file?download=1&path=" + q(file.path || "");
  return [card];
}

/** What the person sent that the agent has not taken in yet (INV-2386): at the end, just above what it is doing now, quieter, and saying so. */
function unreadBubbles(thread, agent) {
  var action = chat.unread.filter(function (entry) { return entry.unread; }).length > 1 ? "ui.next.chat.sendAllNow" : "ui.next.chat.sendNow";
  chat.unread.forEach(function (entry) {
    var said = bubble(entry);
    if (said.dataset) said.dataset.queued = "1"; // drawn after the words as they come: the live patch puts them before these (next-chat-live-ui.ts)
    if (entry.unread) {
      var mark = el("div", "unread-mark", agentRunning(agent) ? t("ui.next.chat.notReadYetBusy", { name: agent.name }) : t("ui.next.chat.notReadYet"));
      if (entry.canSendNow && !watchOnly()) {
        var send = el("button", "send-now", t(action));
        send.title = t("ui.next.chat.interruptCapture");
        send.type = "button"; send.disabled = !chat.live || chatStopping() || chat.live.interrupting;
        send.addEventListener("click", function () { sendQueuedNow(entry.causedBy[0]); });
        mark.appendChild(send);
      }
      said.appendChild(mark);
    }
    thread.appendChild(said);
  });
}
function sendQueuedNow(messageId) {
  var live = chat.live;
  if (!live || chatStopping() || live.interrupting || watchOnly()) return;
  var pending = { key: chatTarget(), agentId: chat.agentId, conversation: chat.conversation, messageId: messageId, executionId: live.executionId };
  chat.pendingSendNow.set(pending.key, pending);
  live.interrupting = true; render();
  postJson("/api/send-now", { agent: chat.agentId, conversation: chat.conversation, messageId: messageId }).catch(function (error) {
    if (chat.pendingSendNow.get(pending.key) === pending) {
      chat.pendingSendNow.delete(pending.key);
      if (chatTarget() === pending.key) {
        if (chat.live === live || (pending.executionId && chat.live && chat.live.executionId === pending.executionId)) chat.live.interrupting = false;
        render(); loadThread();
      }
    }
    if (error.status !== 404) failed(error);
  });
}
function chatSendNowEvent(event) {
  if ((event.type === "turn_failed" || event.type === "turn_interrupted") && (event.scope || event.conversation === undefined)) return;
  var key = JSON.stringify([event.agentId, event.conversation || "main"]), pending = chat.pendingSendNow.get(key);
  if (!pending) return;
  if (event.type === "steered") {
    if (Array.isArray(event.messageIds) && event.messageIds.indexOf(pending.messageId) < 0) return;
    chat.pendingSendNow.delete(key);
  } else if (event.type === "turn_finished" || event.type === "turn_failed" || event.type === "turn_interrupted") chat.pendingSendNow.delete(key);
}
function fold(summary, lines, key, agentId) {
  var box = el("details", "fold"), list = el("ul");
  if (key && box.dataset) box.dataset.foldKey = key;
  box.appendChild(el("summary", "", summary));
  lines.forEach(function (line) {
    var item = el("li", line.bad ? "bad" : line.note ? "step-note" : "");
    if (line.head) { item.appendChild(el("b", "", line.head)); item.appendChild(line.code && line.text.charAt(0) === "/" ? el("code", "", line.text) : document.createTextNode(" " + line.text)); }
    else item.appendChild(document.createTextNode(line.text));
    list.appendChild(item);
  });
  box.appendChild(list); if (typeof foldLinks === "function") foldLinks(list, agentId);
  return box;
}
/** A question the agent put to the person, answerable where it was asked. */
function askCard(tool, agent, agentId, conversation, readOnly) {
  var marked = typeof chat !== "undefined" && !!chat.markQuestion && chat.markQuestion === tool.question.questionId; // landed on (next-land-ui.ts)
  var card = el("div", "ask"), acts = el("div", "acts"), choices = [];
  if (marked && card.classList) card.classList.add("landed");
  if (tool.question.questionId) card.dataset.questionId = tool.question.questionId;
  card.appendChild(el("div", "why", tool.question.closed ? t("ui.next.chat.questionClosed") :
    readOnly ? t("ui.next.line.waiting-for-response") : t("ui.next.chat.asked", { name: agent ? agent.name : "" })));
  card.appendChild(el("div", "", tool.question.question));
  if (readOnly || tool.question.closed) return card;
  (tool.question.options || []).forEach(function (option) {
    var pick = el("button", "act", option);
    if (tool.question.questionId) pick.disabled = !!store.ui.forms["sending:" + tool.question.questionId];
    pick.addEventListener("click", function () {
      var item = { with: agent ? agent.name : "", answer: { agentId: agentId, conversation: conversation, questionId: tool.question.questionId } };
      sendQuestionAnswer(item, option, choices, function () { settle(card, t("ui.next.done.sent", { name: item.with })); });
    });
    choices.push(pick);
    acts.appendChild(pick);
  });
  if (acts.childNodes.length) card.appendChild(acts);
  if (!(tool.question.options || []).length && tool.question.questionId) {
    var item = { with: agent ? agent.name : "", answer: { agentId: agentId, conversation: conversation, questionId: tool.question.questionId } };
    card.appendChild(questionAnswerForm(item, function () { settle(card, t("ui.next.done.sent", { name: item.with })); }));
  }
  if (tool.question.fallback) card.appendChild(el("div", "why", t("ui.next.chat.fallback", { text: tool.question.fallback })));
  return card;
}

/** Whether this agent's question in this conversation still waits on the person: the inbox lists it until it is answered or lapses. */
function questionWaits(questionId, agentId, conversation, includeReadOnly) {
  var items = includeReadOnly ? next.mine.concat(next.unread || []) : next.mine;
  return items.some(function (item) {
    return item.kind === "question" && item.answer && item.answer.agentId === (agentId || chat.agentId)
      && (item.answer.conversation || "main") === (conversation || chat.conversation)
      && (!questionId || item.answer.questionId === questionId);
  });
}

/** The agent's own plan for what it is doing here, when it keeps one. */
function planCard() {
  var todos = (chat.plan && chat.plan.todos) || [];
  if (todos.length === 0) return null;
  var done = todos.filter(function (item) { return item.status === "done"; }).length;
  var card = el("details", "plan"), list = el("ul");
  card.open = done < todos.length;
  card.appendChild(el("summary", "", t("ui.next.chat.plan", { done: done, total: todos.length })));
  todos.forEach(function (item) { list.appendChild(el("li", "todo-" + item.status, item.text)); });
  card.appendChild(list);
  if (done < todos.length && !watchOnly()) planFeedback(card, todos);
  return card;
}

function clip(text, limit) { text = String(text || "").replace(/\\s+/g, " "); return text.length > limit ? text.slice(0, limit) + "…" : text; }

/** What teammates said, by who said it and how much: the words themselves are one click away. */
function withMembers(messages) {
  var who = [];
  messages.forEach(function (message) { if (who.indexOf(message.from) < 0) who.push(message.from); });
  return t("ui.next.chat.with", { who: who.join(t("ui.next.chat.sep")), n: messages.length });
}

/**
 * Entries drawn as a person reads them: adjacent steps become one fold saying how long they took (INV-1924), the host's
 * notes are left out. between(entry) gives what goes before an entry in time (the agent's topics, in its own conversation); what it gives is drawn after the steps so far. "beside" is the session on the right they are of.
 */
function drawEntries(target, entries, between, conversation, beside) {
  var who = beside ? beside.agentId : chat.agentId;
  var steps = [], lastAsk = null, drawn = {}, since = "", lastAt = "", stepOrigin = "";
  var convKey = conversation || (typeof chat !== "undefined" && chat.conversation) || "main";
  var history = consentHistory(entries), beforeEntries = target.lastChild;
  // A single request can edit several fields separately. Each card opens the same current task.
  var lastReceipt = new Map();
  function routineKey(entry) {
    var ref = entry.told && entry.routine;
    return ref && entry.turnId && ref.boxId && ref.slug && JSON.stringify([entry.turnId, ref.boxId, ref.slug]);
  }
  entries.forEach(function (entry) {
    var key = routineKey(entry);
    if (key) lastReceipt.set(key, entry);
  });
  function flush(until) {
    if (steps.length === 0) return;
    target.appendChild(stepsFold(steps, since, until || lastAt, stepsKey(convKey, steps, stepOrigin), history.step, beside && who)); // next-fold-ui.ts
    steps = []; stepOrigin = "";
    since = until || lastAt; // the next run starts where this one ended, not at what was said before it
  }
  entries.forEach(function (entry, index) {
    if (history.holds(entry)) return;
    var key = routineKey(entry);
    if (key && lastReceipt.get(key) !== entry) return;
    var before = between ? between(entry) : [];
    if (before.length) { flush(); before.forEach(function (node) { target.appendChild(node); }); }
    if (entry.at) lastAt = entry.at;
    if (entry.kind === "tools") {
      // A question it put to the person (AskUser, INV-2382). The record holds its delivery as the call's result, so "no result yet" never
      // held after the turn, and the card never showed: whether it still waits is the inbox's to say (renderThread).
      (entry.tools || []).forEach(function (tool) {
        if (!tool.question || tool.isError) return;
        lastAsk = tool;
        if (tool.question.closed || tool.question.questionId && questionWaits(tool.question.questionId, who, convKey, true)) {
          var readOnly = !questionWaits(tool.question.questionId, who, convKey);
          flush(); target.appendChild(askCard(tool, next.agents[who], who, convKey, readOnly));
        }
      });
      // A colleague asked for a result is a line of its own, not a folded step: whom it waits on, and whether they answered.
      (entry.tools || []).forEach(function (tool) {
        if (!tool.delegate || tool.isError || tool.delegate.unsent) return;
        flush(); target.appendChild(delegateRow(tool.delegate, beside));
      });
      (entry.tools || []).forEach(function (tool) {
        if (!tool.surface || tool.isError) return;
        var card = recordedSurface(tool.surface, conversation, beside && who);
        if (tool.surface.still && drawn[tool.surface.surfaceId]) return; // only its data moved: it stays where it was drawn
        flush(); target.appendChild(card); drawn[tool.surface.surfaceId] = true;
      });
      var added = (entry.tools || []).filter(function (tool) { return !tool.question && !(((tool.surface && !tool.surface.still) || (tool.delegate && !tool.delegate.unsent)) && !tool.isError); });
      if (added.length && !stepOrigin) stepOrigin = stepsOrigin(entry, index);
      steps = steps.concat(stepsAt(added, entry.at));
      return;
    }
    if (entry.kind === "text" && entry.role === "user") lastAsk = null; // answered by what was said next
    if (entry.kind === "text" && entry.role === "assistant" && !entry.told && entry.aside) {
      // Pure mid-turn narration beside tool calls belongs in the expandable steps fold (INV-2771);
      // standalone opening replies (entry.opening) are messages sent to the person and stay as full bubbles (INV-2794).
      if (entry.live) {
        var note = String(entry.text || "").trim();
        if (note && !steps.some(function (step) { return step.note && step.text === note; })) {
          if (!stepOrigin) stepOrigin = stepsOrigin(entry, index);
          steps.push({ note: true, text: note });
        }
      }
      return;
    }
    flush(entry.at);
    since = entry.at || ""; // after an untimed entry nothing can be timed: the fold says how many steps instead
    if (entry.kind === "text") target.appendChild(history.reply(entry, drawnSaid(entry))); // next-land-ui.ts
    else if (entry.kind === "peer") {
      var peerLines = (entry.messages || []).map(function (message) { return { head: message.from, text: message.text }; });
      target.appendChild(fold(withMembers(entry.messages || []), peerLines, "peer:" + convKey + ":" + (entry.at || index), beside && who));
    }
    else if (entry.kind === "sent") target.appendChild(sentRow(entry));
    else if (entry.kind === "consent") target.appendChild(consentLine(entry));
    else if (entry.kind === "background") target.appendChild(backgroundRow(entry, conversation));
    else if (entry.kind === "status") target.appendChild(statusRow(entry));
    else if (entry.kind === "trigger" && entry.skipped) target.appendChild(earlierRow(entry, conversation));
  });
  flush();
  history.finish(target, convKey, beforeEntries);
  return { lastAsk: lastAsk, drawn: drawn };
}

/** A colleague asked for a result (INV-2037): waiting or answered, and one click to their side of it. */
function delegateRow(asked, beside) {
  var row = el("div", "sent"), mate = asked.toId && next.agents[asked.toId];
  row.appendChild(el("div", "why", t(asked.reported ? "ui.next.chat.delegateReported" : "ui.next.chat.delegateWaiting", { name: asked.to })));
  if (mate) {
    var open = el("button", "act", t("ui.next.chat.delegateOpen", { name: asked.to }));
    open.type = "button"; open.style.alignSelf = "flex-start"; open.dataset.opens = besideAskId(asked);
    open.addEventListener("click", function () { openDelegation(asked, beside); }); // what the teammate did about it, on the right (next-delegate-ui.ts)
    row.appendChild(open); besideMark(open);
  }
  return row;
}

/** The agent's one conversation: what was said here, with its topics in other chats set among it by time. */
function emptyThread(agent) {
  var empty = el("p", "empty", t(agent ? "ui.next.chat.empty" : "ui.next.chat.none"));
  if (!agent && canDriveAgents() && boxesKnown().length) {
    var add = el("button", "act-primary", t("ui.next.member.add"));
    add.addEventListener("click", function () { openMember(""); });
    empty.appendChild(add);
  }
  return empty;
}
function renderThread(view) {
  var thread = el("div", "thread"), agent = next.agents[chat.agentId];
  topicsOf(chat.agentId); renderReplyTo();
  // Looking for something: only what was said that holds it, here and in the topics, and none of the cards around it.
  if (chat.find) {
    var found = conversationEntries().filter(function (entry) { return threadFinds(entry, chat.find); });
    found.forEach(function (entry) { thread.appendChild(bubble(entry)); });
    renderThreadTools(found.length); view.appendChild(thread); if (typeof renderChatJump === "function") renderChatJump(view);
    return;
  }
  // What waits on the person is a card: a result to look at, or a request the agent wrote. One the person put off is a pin again until then.
  var mine = taskRows().filter(function (row) { return row.assigneeId === chat.agentId && sessionHolds(row); }), delivered = mine.filter(function (row) { return nextStateOf(row).key === "review" && !putOff(row); });
  // A request put to somebody else is read here, not answered (INV-3422): it stays a pin, as it is in any other conversation.
  var asking = mine.filter(function (row) { return row.status === "blocked" && row.mayAnswer !== false && nextNeedOf(row) && !putOff(row) && (row.conversation || "main") === chat.conversation; });
  // Waiting items show via the top floating pill + centered focus popover (next-focus-ui.ts, INV-2546).
  var settled = receiptsAmong(), made = deliveredAmong(); placeDock(agent ? needDock(agent) : null, agent);
  var owed = new Set(owedWork(next.mine).map(function (item) { return item.ref; }));
  mine.filter(function (row) { return nextGroupOf(nextStateOf(row).key) !== "done" && delivered.indexOf(row) < 0 && asking.indexOf(row) < 0; }).forEach(function (row) {
    var pin = el("button", "pin"), body = el("span", "body"), notMine = !owed.has(row.id);
    var reason = notMine && nextStateOf(row).key === "answer" ? t("ui.next.line.waiting-for-response") : reasonOf(row, notMine);
    body.appendChild(el("div", "title", row.title)); body.appendChild(lineNode("why", reason));
    pin.appendChild(chip(workState(row, notMine))); pin.appendChild(body);
    pin.addEventListener("click", function () { openPanel(row.id); });
    thread.appendChild(pin);
  });
  heldLines().forEach(function (line) { thread.appendChild(line); }); // next-views-ui.ts
  // The plan shown is the plan of what the person asked: one an agent made for work nobody here asked for stays with that work.
  var plan = planIsMine() ? planCard() : null, setup = setupCard(), asked = askedList();
  if (asked) thread.appendChild(asked);
  if (setup) thread.appendChild(setup);
  if (plan) thread.appendChild(plan);
  var older = olderTopicsButton(); if (older) thread.appendChild(older);
  var topics = topicsBetween(delivered), drew = drawEntries(thread, chat.entries, function (entry) { return settled.before(entry).concat(made.before(entry), topics.before(entry)); });
  topics.rest().concat(settled.rest(), made.rest()).forEach(function (node) { thread.appendChild(node); });
  var lastAsk = drew.lastAsk;
  // A card drawn in the turn still running is not in the record yet: it is kept from the live event.
  Object.keys(chat.liveSurfaces).forEach(function (id) { if (!drew.drawn[id]) thread.appendChild(surfaceItem(id).node); });
  if (lastAsk && storeExpired(store, chat.agentId, chat.conversation, lastAsk.question)) {
    thread.appendChild(fold(t("ui.next.chat.expired"), [{ text: lastAsk.question.question }], "expired:" + lastAsk.question.questionId));
  }
  if (chat.live) {
    // Its words and its steps are shown as they come only for what the person asked; other work is one line saying it is busy.
    var own = ownTurn();
    if (own && chat.live.text) {
      var liveBubble = bubble({ role: "assistant", text: chat.live.text, messageAt: chat.live.at }, true);
      if (liveBubble.dataset) liveBubble.dataset.liveBubble = "1";
      thread.appendChild(liveBubble);
    }
    unreadBubbles(thread, agent);
    // Stop is the composer's button (next-stop-ui.ts); this line says what it is doing, and once pressed, what it waits on.
    var bar = el("div", "livebar");
    if (bar.dataset) bar.dataset.liveBar = "1";
    bar.appendChild(el("span", "dot"));
    bar.appendChild(el("span", "live-text", liveBarText(agent)));
    thread.appendChild(bar);
  } else { unreadBubbles(thread, agent); var cut = typeof interruptedLine === "function" && interruptedLine(); if (cut) thread.appendChild(cut); } // next-result-ui.ts
  if (agent && typeof inlineApprovalCards === "function") {
    inlineApprovalCards(agent).forEach(function (card) { thread.appendChild(card); });
  }
  if (typeof renderConversationForkStrip === "function") renderConversationForkStrip(thread); if (typeof recapUnder === "function") recapUnder(thread); // where things stand (next-recap-ui.ts)
  if (thread.childNodes.length === 0) thread.appendChild(emptyThread(agent));
  view.appendChild(thread);
  if (next.keptView) { restoreEdits(view, next.keptView); next.keptView = null; } // open what was open before anything measures (render)
  if (focusTopic(view)) {
    if (typeof chatStay === "function") chatStay(); // brought to the topic: a jump still owed would take them from it with the next redraw (INV-3544)
    focusAnchor(view);
    if (!chat.anchor) { chat.focus = ""; chat.focusAsked = ""; }
    return;
  }
  if (focusAnchor(view)) return; // next-land-ui.ts
  // Follow the newest words only for somebody who was already reading the end (measured before the redraw).
  if (next.atEnd || chat.jump) scrollToEnd(view);
  else if (typeof chatScroll !== "undefined" && chatScroll.anchor && typeof restoreJumpPlace === "function") restoreJumpPlace(view, chatScroll.anchor);
  else view.scrollTop = next.scrollTop; // next-dock-ui.ts
  if (chat.loadedFor === chat.agentId && view.clientHeight !== 0) chat.jump = false; // drawn behind a phone's list of agents, it has not been at its end yet: owed until it is seen
  if (typeof syncChatScrollMode === "function") syncChatScrollMode(view);
  if (typeof noteChatJumpEntries === "function") noteChatJumpEntries(view); if (typeof renderChatJump === "function") renderChatJump(view);
}

function renderChat(view) {
  var agent = next.agents[chat.agentId];
  rememberPlace();
  $("view-title").textContent = agent ? agent.name : t("ui.next.nav.chat"); $("view-title").title = agent ? t("ui.next.thread.agent") : "";
  var avatar = $("chat-agent-avatar");
  if (avatar) { avatar.hidden = !agent; if (agent) { avatar.textContent = initial(agent.name); avatar.title = agent.name + " · " + t("ui.next.member.label"); } }
  $("view-hint").textContent = $("view-hint").title = agent ? roleOf(agent) : "";
  $("composer").hidden = !agent;
  $("composer-plus").hidden = !agent || watchOnly(); renderLocalBand(agent); renderPlusMenu(agent); // a file (INV-2492), this computer's folders (INV-2394)
  renderWatchOnly(); if (typeof renderUsage === "function") renderUsage(); if (typeof sessionCrumb === "function") sessionCrumb(agent);
  syncChatComposer(agent ? chatTarget() : "");
  var shortcut = /Mac/i.test((typeof navigator !== "undefined" && navigator.platform) || "") ? "⌘↵" : "Ctrl+Enter";
  var composerInput = $("composer-text");
  composerInput.placeholder = !agent ? "" : chat.live
    ? t("ui.next.chat.placeholderBusy", { name: agent.name, shortcut: shortcut })
    : t("ui.next.chat.placeholder", { name: agent.name });
  if (typeof sizeChatComposer === "function") sizeChatComposer(composerInput);
  if (agent && chatNeedsRead()) loadThread();
  if (chat.loadedFor === chat.agentId || !agent) renderThread(view);
  else { var unread = readFailedBlock(); if (unread) view.appendChild(unread); }
  // After the thread: Getting started (setupCard) decides whether the list says the model sentence, and the footer reads that (INV-2311).
  renderModelNotice();
  if (typeof forkOpenWanted === "function") forkOpenWanted(); // after the thread is drawn: what a press elsewhere asked this page to show
}

/** Whether the roster says this agent's conversation holds something the person has not seen. */
function chatUnread(agent, conversation) {
  var facts = agent && agent.facts;
  if (!facts) return false;
  if (facts.unreadIn) return facts.unreadIn.some(function (row) { return row.conversation === conversation && row.count > 0; });
  return facts.unreadCount > 0;
}

/**
 * Looking clears the count (INV-2369). A read is a look only while the conversation is on screen, and a look happened
 * at two more moments that sent nothing: a click on the agent whose conversation was already loaded, which redraws and
 * does not read, and the window coming back after a read made while it was hidden. Ada's badge stayed at one with
 * nothing new in her conversation. "force" is a fresh read; otherwise only an unread conversation is reported seen.
 * The row is redrawn at once where there was a count, so the badge does not outlive the look.
 */
function seeChat(force) {
  var id = chat.agentId, agent = next.agents[id];
  if (!id || chat.loadedFor !== id || !chatVisible() || (!force && !chatUnread(agent, chat.conversation))) return;
  var counted = agent && agent.facts && agent.facts.unreadCount;
  postJson("/api/agents/viewed", { id: id, conversation: chat.conversation }, undefined, { keepEdits: true }).then(function () { if (counted) readAgain(["state"]); }, function () {});
}
if (typeof document !== "undefined" && document.addEventListener) {
  document.addEventListener("visibilitychange", function () { if (document.visibilityState === "visible") seeChat(false); });
  window.addEventListener("focus", function () { seeChat(false); });
}

/** The conversation is on screen: this agent's, in a visible tab, not behind the agent list on a narrow screen. */
function chatVisible() {
  var narrow = window.matchMedia("(max-width: 720px)").matches;
  return next.view === "chat" && document.visibilityState === "visible" && (!narrow || document.body.dataset.open === "1");
}

/**
 * What a person sent that the record does not hold yet (INV-2367). /api/prompt answers once the message is queued, and
 * the turn writes it only after it has started, so a read in between misses it; the turn then looked like other work
 * ("busy with other work") and the person's own words were gone until it ended. Each message is kept by its id until
 * an entry it caused is in the record, and shown after what the record holds of the same agent and conversation.
 */
function withSent(entries, sent, agentId, conversation, busy) {
  var recorded = {}, unread = {};
  entries.forEach(function (entry) { (entry.causedBy || []).forEach(function (id) { (entry.unread ? unread : recorded)[id] = true; }); });
  // Not read yet is the queue's to say (INV-2386): such a message is drawn from the server's entry, and remembered as queued.
  var left = sent.filter(function (row) { return !recorded[row.messageId]; }).map(function (row) { return unread[row.messageId] ? Object.assign({}, row, { queued: true }) : row; });
  var here = left.filter(function (row) { return row.agentId === agentId && row.conversation === conversation && !unread[row.messageId]; });
  // Queued once, now neither queued nor in the record, and no turn running that could be writing it: the bus let it go.
  return { entries: entries.concat(here.map(function (row) {
    // Still the message it was a moment ago: its id and the time the host took it at go with it (INV-2681).
    return Object.assign({ kind: "text", role: "user", text: row.text, at: row.at, sending: true, causedBy: [row.messageId] },
      row.messageAt ? { messageAt: row.messageAt } : {}, row.handed ? { handed: row.handed } : {}, row.queued && !busy ? { lost: true } : {});
  })), sent: left };
}

/** Holds a sent message until the record has it: from this page's own send, or from the queue's "prompt" event for any of the person's pages. */
function noteSent(agentId, conversation, messageId, text, handed, at) {
  if (!agentId || !messageId || (!text && !(handed && handed.length))) return;
  var existing = chat.sent.filter(function (row) { return row.messageId === messageId; })[0];
  if (existing) {
    if (typeof at === "string" && Number.isFinite(Date.parse(at))) {
      existing.messageAt = at;
      chat.entries.concat(chat.unread).forEach(function (entry) { if ((entry.causedBy || []).includes(messageId)) entry.messageAt = at; });
      if (next.view === "chat") render();
    }
    return;
  }
  var row = Object.assign({ agentId: agentId, conversation: conversation || "main", messageId: messageId, text: text || "", at: new Date().toISOString(), messageAt: "" },
    typeof at === "string" && Number.isFinite(Date.parse(at)) ? { messageAt: at } : {});
  chat.sent = chat.sent.concat([handed && handed.length ? Object.assign(row, { handed: handed }) : row]);
  if (agentId === chat.agentId && (conversation || "main") === chat.conversation &&
      !chat.entries.concat(chat.unread).some(function (entry) { return (entry.causedBy || []).includes(messageId); })) {
    chat.unread = chat.unread.concat([Object.assign({ kind: "text", role: "user", sending: true, causedBy: [messageId] }, row)]);
    if (next.view === "chat") render();
  }
}

/** An id for a message this page sends, so the record's copy of it can be recognised (INV-2367). */
function newMessageId() {
  if (window.crypto && typeof window.crypto.randomUUID === "function") return window.crypto.randomUUID();
  return "m-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 12);
}

function loadThread() {
  var id = chat.agentId;
  if (!id) return;
  var read = chatReadBegin(); if (!read) return;
  var request = ++chat.request;
  chat.loading = id; chat.readFailed = "";
  var question = !chat.focus && typeof anchorQuery === "function" ? anchorQuery() : ""; // what a press on "Needs you" landed on (next-land-ui.ts)
  var carried = question ? chat.anchor : null; // the press this read is asked with: only its answer may say the message is not there (INV-2853)
  getJson("/api/transcript?sent=1&requests=1&unread=1&sync=1" + question + (chat.tail ? "&tail=" + chat.tail : "") + "&agent=" + encodeURIComponent(id) + "&conversation=" + encodeURIComponent(chat.conversation)).then(function (snapshot) {
    if (!chatReadCurrent(read)) return;
    chatReadFinish(read, snapshot, function (entries) {
    // Whether a turn is in flight is asked of this conversation, not of the agent: a turn in one of its topics is not one here (INV-2853).
    var busy = !!storeRunningIn(store, id, chat.conversation);
    if (chat.loadedFor !== id) { chat.jump = true; chat.live = busy && next.agents[id] ? { text: "", doing: doingNow(next.agents[id]), step: true } : null; }
    journeyRead(chatTarget(), entries);
    var merged = withSent(entries, chat.sent, id, chat.conversation, busy); chat.sent = merged.sent; draftHeard(entries); // INV-2367
    // What the record does not hold yet waits at the end, below what the agent is saying now, whatever the record holds above it (INV-2495).
    chat.entries = merged.entries.filter(function (entry) { return !entry.unread && !entry.sending; }); chat.unread = merged.entries.filter(function (entry) { return entry.unread || entry.sending; });
    chat.loadedFor = id; chat.loading = ""; chat.anchorRead = carried;
    });
    if (next.view === "chat") render();
    seeChat(true); // a read on screen is a look (INV-2369 for the other times one happens)
    // Beside the thread, and allowed to fail: a viewer may not read the plan, and one conversation needs no picker.
    getJson("/api/progress?agent=" + encodeURIComponent(id) + "&conversation=" + encodeURIComponent(chat.conversation)).then(function (plan) { if (request === chat.request) { chat.plan = plan; if (next.view === "chat") render(); } }, function () {});
    loadConversations(id, 0); if (typeof readUsage === "function") readUsage();
  }, function (error) { if (!chatReadCurrent(read)) return; chat.loading = ""; chat.readFailed = chatTarget(); chatReadFailed(read); failed(error); if (next.view === "chat") render(); });
}

/** The step a running turn is on, as the live line said it before a reload (INV-2398): "" until the first step, as live. */
function doingNow(agent) {
  var doing = agent.facts && agent.facts.doing;
  return doing && doing.conversation === chat.conversation ? doing.phrase["{{@locale}}"] || doing.phrase.en : "";
}

/** "@Bob …" typed to Ada is said to Bob: the agent whose name leads the message, when it is another one. */
${MENTION_NEXT}

function chatTarget() { return JSON.stringify([chat.agentId, chat.conversation]); }

function sizeChatComposer(input) {
  if (!input || !input.style) return;
  input.style.height = "";
  if (input.value || (input.scrollHeight && input.clientHeight && input.scrollHeight > input.clientHeight)) {
    input.style.height = Math.min(input.scrollHeight, 180) + "px";
  }
}

function renderChatSend() {
  var key = chatComposer.key, pending = chatComposer.pending.has(key), status = $("composer-send-status");
  status.textContent = pending ? t("ui.next.chat.sending") : chatComposer.notices.get(key) || (chatComposer.capture ? t("ui.next.calls.enabled") : "");
  status.hidden = !status.textContent;
  $("composer-send").disabled = watchOnly() || pending;
  renderAttach(); renderStopSend(); if (typeof drawCapture === "function") drawCapture();
}

async function sendMessage(now) {
  var key = chatTarget(), draft = chatDraft(key), text = draft.trim(), quote = chatComposer.quotes.get(key) || null, files = attachCount() ? attachReady() : null;
  if ((!text && !files && !quote) || !chat.agentId || key !== chatComposer.key || watchOnly() || chatComposer.pending.has(key)) return;
  // Files go with the message once each is up; until then, or while one failed, the message waits and says why (INV-2492).
  if (files && files.wait) { chatComposer.notices.set(key, files.wait); renderChatSend(); return; }
  // Files were put in this agent's sandbox for this conversation: "@Bob" with them stays here.
  var to = files ? null : addressed(text);
  if (to?.ambiguous) { chatComposer.notices.set(key, t("ui.next.agent.choose")); renderChatSend(); return; }
  var agent = to ? to.agent.id : chat.agentId, conversation = to ? "main" : chat.conversation;
  var pick = !to && typeof modelReadiness !== "undefined" && modelReadiness.picks.get(key);
  var said = quote ? messageQuoteBody(quote, to ? to.text : text) : to ? to.text : text;
  if (!said && !files) return;
  var stillHere = function () { return next.view === "chat" && chatTarget() === key; };
  chatComposer.pending.add(key); chatComposer.notices.delete(key); renderChatSend(); if (typeof chatSent === "function") chatSent();
  try {
    if (navigator.onLine !== false && !pick && !await composerCanSend(agent)) {
      if (stillHere() && chatDraft(key) === draft && !watchOnly()) {
        chatComposer.notices.set(key, t(canOperateInstallation() ? "ui.first.model.unsent" : "ui.first.model.askAdmin"));
      }
      return;
    }
    if (!stillHere() || watchOnly() || chatDraft(key) !== draft || (chatComposer.quotes.get(key) || null) !== quote) return;
    // An explicit @recipient is a new message, not a reply to the card in either conversation.
    var replying = need.replying;
    try {
      var reply = !to && sendReply(said, files && files.ids), messageId = newMessageId(); // files go with a reply too
      if (!reply) draftKeep(key, { id: messageId, to: JSON.stringify([agent, conversation]) });
      var body = { agent: agent, conversation: conversation, text: said, messageId: messageId };
      if (pick) body.chatModel = pick;
      if (chatComposer.capture && !reply && !to) body.capture = true;
      if (body.capture) chatComposer.capture = false;
      if (now && chat.live && said && !to && !body.capture) body.sendNow = true;
      if (!reply && !to) journeyQuestion(key, messageId);
      if (files) journeyShare(key);
      var accepted = await (reply || postJson("/api/prompt", files ? Object.assign(body, { attachments: files.ids }) : body));
      if (!reply) noteSent(agent, conversation, messageId, said, files && files.handed, accepted && accepted.at); // shown at once, not when the turn writes it (INV-2367)
      if (files) { journeyShare(key, "success"); attachSent(files.ids); }
    } catch (error) {
      // A lost response is not proof that the server never got the message.
      var refused = error.status >= 400 && error.status < 500 && error.status !== 408;
      var code = error.status === 401 || error.status === 403 ? "auth" : refused ? "invalid" : "network";
      if (chat.journeyReplies.get(key)?.id === messageId) journeyEnd(key, "failure", code);
      if (files) journeyShare(key, "failure", code);
      chatComposer.notices.set(key, t(refused ? "ui.next.chat.sendRefused" : "ui.next.chat.sendUnconfirmed", { error: error.message }));
      if (refused) rereadRole();
      return;
    }
    if (reply && need.replying === replying) need.replying = ""; // one reply per press of Reply
    if (chatDraft(key) === draft && (chatComposer.quotes.get(key) || null) === quote) {
      setChatDraft(key, "");
      if (quote) clearMessageQuote(key);
      if (stillHere() && to) openChat(agent);
    }
    if (typeof clearChatJump === "function") clearChatJump();
    if (!reply && stillHere()) { chat.jump = typeof chatScroll === "undefined" || !chatScroll.left; loadThread(); }
  } finally {
    chatComposer.pending.delete(key); renderChatSend();
  }
}

/** Live events for the open conversation: words as they come, what it is doing, and a re-read when the turn ends. */
function applyChatEvent(event) {
  if (!event || event.agentId !== chat.agentId) return;
  if ((event.conversation || "main") !== chat.conversation) { topicEvent(event); return; }
  if (next.view !== "chat") return;
  if (event.type === "prompt") noteSent(event.agentId, event.conversation, event.messageId, event.text, event.handed, event.at); // from another page of the person's too
  if (event.type === "turn_started") {
    storeStopOver(store, chat.agentId, chat.conversation);
    chat.live = { text: "", doing: "", turnId: event.turnId, executionId: event.executionId };
    render(); if (chat.unread.length) loadThread();
  }
  else if (event.type === "steered") {
    var pending = chat.pendingSendNow.get(chatTarget());
    if (chat.live && chat.live.interrupting && (!pending || !Array.isArray(event.messageIds) || event.messageIds.indexOf(pending.messageId) >= 0)) {
      chat.live.interrupting = false; chat.live.doing = "";
      if (!patchLiveInPlace()) render();
    }
    loadThread();
  }
  else if (event.type === "step_interrupted" && chat.live) {
    chat.live.interrupting = true; chat.live.text = ""; delete chat.live.at;
    if (!patchLiveInPlace()) render();
  }
  else if (event.type === "text" && typeof event.delta === "string") {
    chat.live = chat.live || { text: "", doing: "" };
    if (!chat.live.at && typeof event.at === "string") chat.live.at = event.at;
    chat.live.text += event.delta;
    scheduleLivePatch();
  }
  // What it said as it set to work stays said: the same line a chat receives while the tools run.
  else if (event.type === "interim" && typeof event.text === "string" && ownTurn()) {
    chat.entries = chat.entries.concat([{ kind: "text", role: "assistant", text: event.text, opening: true, messageAt: event.at }]); if (chat.live) { chat.live.text = ""; delete chat.live.at; } render();
  }
  // One thing told mid-turn stays said too, with its files, and the turn goes on below it (INV-1853).
  else if (event.type === "told" && typeof event.text === "string") liveTold(event);
  else if (event.type === "tool_start") {
    chat.live = chat.live || { text: "", doing: "" };
    // What it said before the step stays where it was said (INV-2380): the record already holds it there, as it is drawn (INV-2495).
    var flushedAside = false;
    if (chat.live.text.trim() && ownTurn()) {
      chat.entries = chat.entries.concat([{ kind: "text", role: "assistant", text: chat.live.text.trim(), aside: true, live: true, messageAt: chat.live.at }]);
      flushedAside = true;
    }
    chat.live.text = ""; delete chat.live.at; chat.live.doing = (event.phrase && (event.phrase["{{@locale}}"] || event.phrase.en)) || event.tool || "";
    chat.live.step = true; // a tool's step, said as going on (liveBarText); the host's own lines below are whole sentences
    if (flushedAside || !patchLiveInPlace()) render();
  }
  else if (event.type === "retrying" && chat.live) {
    if (event.discardPartial) { chat.live.text = ""; delete chat.live.at; }
    chat.live.doing = t("ui.next.chat.retrying", { n: event.attempt }); chat.live.step = false;
    if (!patchLiveInPlace()) render();
  }
  else if (event.type === "compacted" && chat.live) { chat.live.doing = t("ui.next.chat.compacted"); chat.live.step = false; if (!patchLiveInPlace()) render(); }
  else if (event.type === "turn_budget_hit" && chat.live) { chat.live.doing = t("ui.next.chat.budget", { n: event.limit }); chat.live.step = false; if (!patchLiveInPlace()) render(); }
  else if (event.type === "turn_interrupted" && chatStopping()) { if (!patchLiveInPlace()) render(); } // stopping: the line stays until it has ended
  else if (event.type === "turn_finished" || event.type === "turn_failed" || event.type === "turn_interrupted") {
    // What it was saying stays where it is until the record holding it is read, which puts the record's copy in its place (INV-2767).
    if (chat.live && chat.live.text.trim() && ownTurn()) chat.entries = chat.entries.concat([{ kind: "text", role: "assistant", text: chat.live.text, messageAt: chat.live.at }]);
    storeStopOver(store, chat.agentId, chat.conversation); chat.live = null; chat.liveSurfaces = {}; render(); loadThread();
  }
  // Kept by the store, by the question's id (page-store.ts): said here too, for whoever tells this function directly.
  else if (event.type === "question_expired") { storeApply(store, event); render(); }
  // What a reply's bubble says changed — it did not reach its chat, or was sent again or given up (INV-2849): the thread is read again,
  // through the same sync as every other read, so the mark comes with the entry it is on and cannot run ahead of a snapshot.
  else if (event.type === "prompt" || event.type === "reset" || event.type === "reply_mark" || event.type === "wait_settled" && event.kind === "question") loadThread();
}

var chatComposing = false, chatCompositionEndedAt = -Infinity;
function chatImeActive(event) {
  return event.isComposing || event.keyCode === 229 || chatComposing || Date.now() - chatCompositionEndedAt < 50;
}
function chatStart() {
  var input = $("composer-text");
  $("composer-form").addEventListener("submit", function (event) { event.preventDefault(); sendMessage(); });
  $("composer-quote-clear").addEventListener("click", function () { clearMessageQuote(); });
  input.addEventListener("compositionstart", function () { chatComposing = true; });
  input.addEventListener("compositionend", function () { chatComposing = false; chatCompositionEndedAt = Date.now(); });
  input.addEventListener("keydown", function (event) {
    if (chatImeActive(event)) return;
    if (event.key === "Enter" && chatComposer.lent) event.preventDefault(); // pressed at the conversation: nothing goes out until the person has been in the box
    else if (event.key === "Enter" && !event.shiftKey && !event.isComposing) { event.preventDefault(); sendMessage(event.metaKey || event.ctrlKey); }
    else if (event.key === "Escape" && composerEscape()) event.preventDefault(); // the skill menu, a reply to a card, then Stop (next-stop-ui.ts)
  });
  input.addEventListener("input", function () { sizeChatComposer(input); renderStopSend(); });
  stopStart();
  // Back is always to the agents: from a conversation, and from the two views that cut across them.
  $("back").addEventListener("click", function () { enterChat(); delete document.body.dataset.open; render(); });
  var asked = new URLSearchParams(location.search).get("agent"), thread = new URLSearchParams(location.search).get("conversation");
  if (asked) { chat.agentId = asked; if (thread && thread !== "main" && !besideOwn(thread)) chat.focus = thread; sideFromAddress(); document.body.dataset.open = "1"; }
  else if (!/[?&](view|task|pane|import)=/.test(location.search)) recallPlace();
}
`;
