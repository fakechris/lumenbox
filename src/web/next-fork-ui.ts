/**
 * Dual-layer progressive disclosure for implicit background runs (`fork/*`, INV-2604, docs/116).
 *
 * 1. Inline parallel worker pills in the parent conversation stream (showing title, status badge,
 *    and live semantic activity verb).
 * 2. A quiet, non-blocking active background summary bar above the composer whenever the parent
 *    conversation has running/waiting child runs (keeping the composer ready for immediate replies).
 * 3. A read-only right split-pane inspector (`screen2.tab === "worker"`) with a collapsible
 *    Handoff Contract header (Forwarded Request, Scope, Do not touch, Done when), live execution
 *    stream, and custody-preserving controls (`Stop run` and `Guide via <agent>`).
 */
export const NEXT_FORK_CSS = `
.fork-strip { display: flex; flex-direction: column; gap: 6px; margin-top: 8px; }
.fork-chip { display: flex; align-items: center; gap: 8px; width: 100%; text-align: left; padding: 7px 11px; border-radius: 10px;
  border: 1px solid var(--border); background: var(--surface); color: var(--text); cursor: pointer; transition: border-color .15s, background .15s; }
.fork-chip:hover { border-color: var(--accent); background: var(--bg); }
.fork-chip[data-selected="true"] { border-color: var(--accent); box-shadow: 0 0 0 1px var(--accent); }
.fork-chip[data-status="waiting"] { border-color: var(--warn); background: var(--warn-soft); }
.fork-chip-dot { width: 8px; height: 8px; border-radius: 50%; flex: none; background: var(--muted); }
.fork-chip[data-status="running"] .fork-chip-dot { background: var(--blue); animation: fork-pulse 1.5s infinite; }
.fork-chip[data-status="waiting"] .fork-chip-dot { background: var(--warn); }
.fork-chip[data-status="done"] .fork-chip-dot { background: var(--ok); }
.fork-chip[data-status="failed"] .fork-chip-dot, .fork-chip[data-status="stuck"] .fork-chip-dot, .fork-chip[data-status="fenced"] .fork-chip-dot { background: var(--bad); }
.fork-chip-main { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.fork-chip-title { font-size: 13px; font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.fork-chip-sub { font-size: 12px; color: var(--muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.fork-chip-badge { flex: none; font-size: 11px; font-weight: 600; padding: 2px 7px; border-radius: 999px; background: var(--rail); color: var(--soft); }
.fork-chip[data-status="running"] .fork-chip-badge { background: var(--blue-soft); color: var(--blue); }
.fork-chip[data-status="waiting"] .fork-chip-badge { background: var(--warn-soft); color: var(--warn); }
.fork-chip[data-status="done"] .fork-chip-badge { background: var(--ok-soft); color: var(--ok); }
.fork-chip[data-status="failed"] .fork-chip-badge, .fork-chip[data-status="stuck"] .fork-chip-badge, .fork-chip[data-status="fenced"] .fork-chip-badge { background: var(--bad-soft); color: var(--bad); }
.bg-work-bar { flex: none; border-top: 1px solid var(--border); background: var(--surface); padding: 7px 24px; display: flex; align-items: center; gap: 10px; font-size: 12.5px; color: var(--soft); cursor: pointer; }
.bg-work-bar:hover { background: var(--bg); }
.bg-work-dots { display: inline-flex; gap: 3px; flex: none; }
.bg-work-dots span { width: 5px; height: 5px; border-radius: 50%; background: var(--blue); animation: fork-pulse 1.4s infinite; }
.bg-work-dots span:nth-child(2) { animation-delay: .2s; }
.bg-work-dots span:nth-child(3) { animation-delay: .4s; }
.bg-work-text { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.bg-work-wait { flex: none; font-size: 11.5px; font-weight: 600; padding: 1px 8px; border-radius: 999px; background: var(--warn-soft); color: var(--warn); }
.bg-work-hint { flex: none; font-size: 11.5px; color: var(--muted); }
.fork-pane { display: flex; flex-direction: column; gap: 12px; padding: 12px; overflow: auto; height: 100%; box-sizing: border-box; }
@media (max-width: 720px) {
  .screen:not([hidden]):has(.fork-pane) { z-index: 4; }
}
.fork-pane-head { flex: none; display: flex; flex-direction: column; gap: 8px; border-bottom: 1px solid var(--border); padding-bottom: 10px; }
.fork-pane-top { display: flex; align-items: center; gap: 8px; }
.fork-pane-top h3 { margin: 0; font-size: 15px; font-weight: 600; flex: 1; min-width: 0; overflow-wrap: anywhere; }
.fork-pane-meta { display: flex; flex-wrap: wrap; gap: 6px; font-size: 11.5px; color: var(--muted); }
.fork-meta-tag { padding: 1px 7px; border-radius: 999px; background: var(--surface); border: 1px solid var(--border); font-family: "IBM Plex Mono", ui-monospace, monospace; font-size: 11px; }
.fork-pane-acts { display: flex; flex-wrap: wrap; gap: 6px; }
.fork-contract { flex: none; border: 1px solid var(--border); border-radius: 10px; background: var(--bg); padding: 8px 10px; }
.fork-contract summary { cursor: pointer; font-size: 12.5px; font-weight: 600; color: var(--soft); }
.fork-contract-body { display: flex; flex-direction: column; gap: 8px; margin-top: 8px; font-size: 12.5px; }
.fork-contract-sec { display: flex; flex-direction: column; gap: 3px; }
.fork-contract-label { font-size: 11px; font-weight: 600; color: var(--muted); text-transform: uppercase; letter-spacing: .04em; }
.fork-contract-quote { margin: 0; padding: 6px 8px; border-left: 2px solid var(--border-strong); background: var(--surface); border-radius: 4px; white-space: pre-wrap; overflow-wrap: anywhere; color: var(--soft); }
.fork-boundary-list { display: flex; flex-wrap: wrap; gap: 4px; }
.fork-boundary-tag { font-size: 11.5px; padding: 2px 7px; border-radius: 6px; background: var(--warn-soft); color: var(--warn); border: 1px solid var(--border); }
.fork-stream { display: flex; flex-direction: column; gap: 8px; flex: 1 0 auto; }
.fork-stream-head { font-size: 11.5px; font-weight: 600; color: var(--muted); text-transform: uppercase; letter-spacing: .04em; }
.fork-stream-item { padding: 8px 10px; border-radius: 8px; border: 1px solid var(--border); background: var(--surface); font-size: 13px; white-space: pre-wrap; overflow-wrap: anywhere; }
.fork-stream-tool { font-size: 12px; color: var(--muted); font-family: "IBM Plex Mono", ui-monospace, monospace; padding: 4px 8px; border-radius: 6px; background: var(--bg); }
.fork-readonly { flex: none; font-size: 11.5px; color: var(--muted); border-top: 1px solid var(--border); padding-top: 8px; }
@keyframes fork-pulse { 0%, 100% { opacity: .45; } 50% { opacity: 1; } }
`;

export const NEXT_FORK_JS = `
var forkUi = { wanted: "", workTitles: {}, stopping: {}, asking: "", contractOpen: {} };

function forkDoingText(value) {
  if (!value) return "";
  if (typeof value === "object") return value["{{@locale}}"] || value.en || "";
  return String(value);
}

function forkActive(fork) {
  return !!fork && (fork.status === "running" || fork.status === "waiting");
}

function forkCanGuide(fork) {
  return !!fork && fork.status !== "done" && fork.status !== "cancelled" && fork.status !== "dropped";
}

function forkVisibleText(value) {
  var text = typeof value === "string" ? value.trim() : "";
  var marker = /(?:^|\\n)HANDOFF: (\\{[^\\r\\n]*\\})[ \\t]*$/.exec(text);
  if (!marker) return text;
  try {
    var handoff = JSON.parse(marker[1]);
    if (!handoff || typeof handoff !== "object" || Array.isArray(handoff) ||
        (handoff.status !== "done" && handoff.status !== "partial" && handoff.status !== "blocked")) return text;
  } catch (_) {
    return text;
  }
  return text.slice(0, marker.index).trimEnd();
}

// Keep the wire lifecycle for steering. A missing verdict is not a request for help.
function forkDisplay(fork) {
  var report = fork.status === "stuck" && fork.handoff;
  if (!report) return { status: fork.status, reason: fork.reason };
  if (report.status === "unstated") return { status: "unstated", reason: t("ui.next.fork.noVerdict") };
  if (report.status === "partial") return { status: "partial", reason: report.detail || t("ui.next.fork.partLeft") };
  return { status: report.status === "failed" ? "failed" : "stuck", reason: report.detail || t("ui.next.fork.noReason") };
}

function forkStatusLabel(status) {
  var key = "ui.next.fork." + (status || "running");
  return t(key);
}

function upsertChatFork(fork) {
  if (!fork || !fork.id) return;
  if (!Array.isArray(chat.forks)) chat.forks = [];
  var idx = chat.forks.findIndex(function (item) { return item.id === fork.id; });
  if (idx >= 0) {
    var prev = chat.forks[idx];
    chat.forks[idx] = Object.assign({}, prev, { handoff: undefined, reason: undefined, waitingFor: undefined, waitingApprovalId: undefined }, fork, fork.doing ? {} : { doing: forkActive(fork) ? prev.doing : "" });
  } else {
    chat.forks = chat.forks.concat([fork]);
  }
}

function handleForkEvent(event) {
  if (!event || event.agentId !== chat.agentId) return false;
  if (event.type === "fork_update" && event.fork) {
    if (typeof sideOutStale === "function") sideOutStale(event.agentId); // the tab that lists every run sent out (next-side-tabs-ui.ts)
    // The run whose own page is open is told of its change too, wherever it was sent from.
    var shown = chat.session && chat.session.fork && chat.session.fork.id === event.fork.id ? chat.session.fork : null;
    if (shown) { Object.assign(shown, { handoff: undefined, reason: undefined, waitingFor: undefined, waitingApprovalId: undefined }, event.fork, { light: false }); if (next.view === "chat") render(); }
    if ((event.conversation || "main") !== chat.conversation) return !!shown;
    upsertChatFork(event.fork);
    if (next.view === "chat") { render(); renderBackgroundForkBar(); }
    return true;
  }
  var conv = event.conversation || "";
  if (conv.indexOf("fork/") !== 0) return false;
  var target = (chat.forks || []).find(function (item) { return item.child === conv; });
  if (!target) return false;
  if (event.type === "tool_start") {
    target.doing = forkDoingText(event.phrase) || event.tool || "";
    if (next.view === "chat") { render(); renderBackgroundForkBar(); }
  } else if (event.type === "turn_finished" || event.type === "turn_failed" || event.type === "turn_interrupted") {
    target.doing = "";
    if (next.view === "chat") renderBackgroundForkBar();
  }
  return true;
}

function renderForkChip(fork, open, lastStep) {
  var display = forkDisplay(fork);
  var btn = el("button", "fork-chip");
  btn.type = "button";
  btn.dataset.forkId = fork.id;
  btn.dataset.forkChild = fork.child;
  btn.dataset.status = display.status || "running";
  if (chat.conversation === fork.child) btn.dataset.selected = "true";
  btn.appendChild(el("span", "fork-chip-dot"));
  var main = el("span", "fork-chip-main");
  main.appendChild(el("span", "fork-chip-title", fork.title || fork.brief || fork.id));
  var sub = fork.status === "waiting" && fork.waitingFor
    ? fork.waitingFor
    : forkActive(fork) && forkDoingText(fork.doing)
      ? forkDoingText(fork.doing)
      : display.reason || (fork.scope && fork.scope !== fork.title ? fork.scope : "");
  if (lastStep) sub = lastStep;
  if (sub) main.appendChild(el("span", "fork-chip-sub", clip(sub, 90)));
  btn.appendChild(main);
  btn.appendChild(el("span", "fork-chip-badge", forkStatusLabel(display.status)));
  btn.addEventListener("click", function () { if (open) open(); else openForkPage(fork); });
  return btn;
}

function forkSpawnResultContains(result, forkId) {
  if (typeof result !== "string" || !/^Started \\d+ forks? in the background\\./.test(result)) return false;
  var ids = /Fork IDs \\(for steer\\/cancel\\): ([\\s\\S]*?) Each reports here as a message when it lands\\./.exec(result);
  if (!ids) return false;
  var token = String(forkId) + " (", index = ids[1].indexOf(token);
  return index === 0 || (index > 0 && ids[1].slice(0, index).trimEnd().endsWith(","));
}

function forkSpawnReply(thread, fork) {
  var entries = Array.isArray(chat.entries) ? chat.entries : [];
  var spawned = -1, spawnTurn;
  for (var i = 0; i < entries.length; i += 1) {
    var entry = entries[i];
    if (entry.kind !== "tools" || !Array.isArray(entry.tools)) continue;
    var spawnTool = entry.tools.find(function (tool) {
      return tool && tool.name === "Fork" && forkSpawnResultContains(tool.result, fork.id);
    });
    if (spawnTool) { spawned = i; spawnTurn = spawnTool.turnId; break; }
  }
  if (spawned < 0) return null;
  var crossedUser = false;
  var children = Array.prototype.slice.call(thread.childNodes || []);
  for (var j = spawned + 1; j < entries.length; j += 1) {
    var candidate = entries[j];
    if (candidate.kind !== "text") continue;
    if (candidate.role === "user") { crossedUser = true; continue; }
    if (candidate.role !== "assistant") continue;
    var sameTurn = typeof spawnTurn === "string" && typeof candidate.turnId === "string" && candidate.turnId === spawnTurn;
    if (typeof spawnTurn === "string" && typeof candidate.turnId === "string" && candidate.turnId !== spawnTurn) break;
    if (crossedUser && !sameTurn) break;
    var key = entryKey(candidate), reply = children.find(function (node) { return node.dataset && node.dataset.entryKey === key; });
    if (reply) return reply;
  }
  return null;
}

function forkFallbackAnchor(thread) {
  var children = Array.prototype.slice.call(thread.childNodes || []);
  return children.find(function (node) { return node.dataset && node.dataset.entryKey !== undefined; }) || children[0] || null;
}

/** Renders inline parallel worker chips for forks belonging to the current conversation. */
function renderConversationForkStrip(thread) {
  var forks = chat.forks || [];
  if (forks.length === 0) return;
  var groups = new Map();
  forks.forEach(function (fork) {
    var reply = forkSpawnReply(thread, fork);
    var group = groups.get(reply) || [];
    group.push(fork);
    groups.set(reply, group);
  });
  groups.forEach(function (group, reply) {
    var strip = el("div", "fork-strip");
    strip.setAttribute("role", "list");
    strip.dataset.forkStrip = "1";
    group.forEach(function (fork) { strip.appendChild(renderForkChip(fork)); });
    if (!reply) { thread.insertBefore(strip, forkFallbackAnchor(thread)); return; }
    var children = Array.prototype.slice.call(thread.childNodes || []);
    var index = children.indexOf(reply);
    thread.insertBefore(strip, index >= 0 ? children[index + 1] || null : null);
  });
}

/** Quiet, non-blocking background activity bar above the composer when active forks exist. */
function renderBackgroundForkBar() {
  var bar = $("bg-work-bar");
  forkOpenWanted();
  if (!bar) return;
  var active = (chat.forks || []).filter(forkActive);
  if (next.view !== "chat" || !chat.agentId || active.length === 0 || chat.live) {
    bar.hidden = true;
    bar.replaceChildren();
    return;
  }
  bar.hidden = false;
  bar.replaceChildren();
  var dots = el("span", "bg-work-dots");
  dots.appendChild(el("span")); dots.appendChild(el("span")); dots.appendChild(el("span"));
  bar.appendChild(dots);
  var titles = active.slice(0, 3).map(function (f) { return f.title || f.brief; }).join("、");
  bar.appendChild(el("span", "bg-work-text", tCount("ui.next.fork.bgSummary", active.length, { titles: titles })));
  var waiting = active.filter(function (f) { return f.status === "waiting"; });
  if (waiting.length > 0) bar.appendChild(el("span", "bg-work-wait", t("ui.next.fork.bgWaiting", { n: waiting.length })));
  bar.appendChild(el("span", "bg-work-hint", t("ui.next.fork.bgHint")));
  bar.onclick = function () { openForkPage(waiting[0] || active[0]); };
}

/** A background run as the conversations list tells of it (a row under the conversation that sent it), in the shape a run's own record has. */
function forkFromRow(row, parent, agentId) {
  return { id: row.forkId, child: row.id, agentId: agentId, parent: parent, title: row.title, brief: row.brief, status: row.status, reason: row.reason, waitingFor: row.waitingFor, lastAt: row.lastAt, light: true };
}

/** Opens a background run on its own page in the middle (INV-3302): its record is read and drawn as a conversation is. */
function openForkPage(fork) {
  if (!fork || !fork.child) return;
  var name = String(fork.title || fork.brief || "").replace(/\\s+/g, " ").trim();
  openSession(fork.agentId || chat.agentId, fork.child, { label: clip(name, 60), parent: fork.parent || "main", fork: fork });
}

/**
 * The run a press elsewhere asked for (its work's panel, an event that waits on it), opened once the page knows it: among
 * this conversation's runs, or among those the agent's conversations list. Asked again on each draw until then.
 */
function forkOpenWanted() {
  if (!forkUi.wanted || next.view !== "chat") return;
  var id = forkUi.wanted, found = (chat.forks || []).filter(function (fork) { return fork.id === id; })[0];
  if (!found && chat.topicsFor === chat.agentId) (chat.conversations || []).forEach(function (row) {
    (row.forks || []).forEach(function (one) { if (one.forkId === id) found = forkFromRow(one, row.id, chat.agentId); });
  });
  if (!found) return;
  forkUi.wanted = "";
  setTimeout(function () { openForkPage(found); }, 0); // after this draw: opening it draws again
}

/** A run opened from its work's panel (INV-2676): its own page, with the panel left beside it where there is room. */
function openTaskFork(fork, task) {
  forkUi.workTitles[task.id] = task.title;
  if (typeof closePanel === "function" && !(typeof panelDocked === "function" && panelDocked())) closePanel();
  openForkPage(fork);
}

function stopForkFromPage(fork) {
  var agentId = fork.agentId || chat.agentId;
  if (!fork || !agentId || watchOnly() || forkUi.stopping[fork.id]) return;
  forkUi.stopping[fork.id] = true;
  render();
  postJson("/api/forks/cancel", { agent: agentId, forkId: fork.id }).then(function () {
    delete forkUi.stopping[fork.id];
    fork.status = "cancelled";
    fork.doing = "";
    toast(t("ui.next.fork.stopped", { title: fork.title || fork.brief }));
    render();
    renderBackgroundForkBar();
  }, function (error) {
    delete forkUi.stopping[fork.id];
    failed(error);
    render();
  });
}

/**
 * Saying more about a background run is said to the agent that sent it, in the conversation it was sent from (docs/42):
 * that conversation is opened with the opening words drafted, for the person to finish and send.
 */
function guideForkViaParent(fork, agent) {
  if (watchOnly() || !forkCanGuide(fork)) return;
  var followUp = fork.status === "stuck";
  var prefix = t(followUp ? "ui.next.fork.verify" : "ui.next.fork.guidePrefix", { title: fork.title || fork.brief });
  openChat(agent.id, fork.parent || "main");
  var key = chatTarget(), had = chatDraft(key);
  if (had.indexOf(prefix) !== 0) setChatDraft(key, prefix + (followUp && had ? "\\n\\n" : "") + had);
  render();
  var input = $("composer-text");
  if (input && input.focus) input.focus();
}

/** The fuller record of a run known only by its row: read once from the conversation that sent it. */
function forkFill(fork) {
  if (!fork.light || fork.asked) return;
  fork.asked = true;
  getJson("/api/transcript?sync=1&tail=1&agent=" + encodeURIComponent(fork.agentId || chat.agentId) + "&conversation=" + encodeURIComponent(fork.parent || "main")).then(function (snapshot) {
    var full = ((snapshot && snapshot.forks) || []).filter(function (one) { return one.id === fork.id; })[0];
    if (!full) return;
    Object.assign(fork, full, { light: false });
    if (next.view === "chat") render();
  }, function () {});
}

/**
 * What stands over a background run's page: what it is and how it stands, which work it was sent out for, what was handed
 * to it, and what can be done about it now, each with a line saying what it does. How it did it is the thread under this.
 */
function forkHead(agent, fork) {
  forkFill(fork);
  var pane = el("section", "fork-pane"), agentName = (agent && agent.name) || "";
  var top = el("div", "fork-pane-top"), brief = String(fork.brief || "").replace(/\\s+/g, " ").trim(), display = forkDisplay(fork);
  // A name for it, not the whole of what it was told (INV-3243): the brief is one unfold below, under what was handed over.
  top.appendChild(el("h3", "", fork.title || (brief.length > 60 ? brief.slice(0, 60) + "…" : brief)));
  top.appendChild(el("span", "fork-chip-badge", forkStatusLabel(display.status)));
  pane.appendChild(top);
  var metaRow = el("div", "fork-pane-meta");
  if (fork.mode) metaRow.appendChild(el("span", "fork-meta-tag", t(fork.mode === "explore" ? "ui.next.fork.modeExplore" : "ui.next.fork.modeExecute")));
  if (fork.model) metaRow.appendChild(el("span", "fork-meta-tag", fork.model));
  if (typeof fork.tokens === "number" && fork.tokens > 0) metaRow.appendChild(el("span", "fork-meta-tag", t("ui.next.fork.tokens", { n: fork.tokens })));
  if (fork.worktreeBranch) metaRow.appendChild(el("span", "fork-meta-tag", t("ui.next.fork.branch", { branch: fork.worktreeBranch })));
  if (fork.lastAt) { var when = el("span", "fork-meta-tag", t("ui.next.fork.lastAt", { when: agoText(fork.lastAt) })); when.title = new Date(fork.lastAt).toLocaleString(); metaRow.appendChild(when); }
  if (metaRow.childNodes.length) pane.appendChild(metaRow);
  var ofWork = fork.taskId ? taskRows().filter(function (row) { return row.id === fork.taskId; })[0] : null;
  if (fork.taskId) {
    // Which work it was sent out for, and the way back to it (INV-2676): a run is read here, the work on its panel.
    var back = el("button", "elsewhere", t("ui.next.fork.ofWork", { work: (ofWork && ofWork.title) || forkUi.workTitles[fork.taskId] || fork.taskId }));
    back.type = "button";
    back.dataset.forkWork = fork.taskId;
    back.addEventListener("click", function () { openPanel(fork.taskId); });
    pane.appendChild(back);
  }
  // Who handed what to whom (INV-3256): the agent, to a copy of itself that works apart and hands its conclusion back.
  pane.appendChild(el("p", "why", t("ui.next.fork.relation", { agent: agentName })));
  // How it stands in words, where there are any: why it stopped, or what it waits on. What it concluded is the thread's last words.
  var standing = display.reason || (forkActive(fork) ? fork.waitingFor || t("ui.next.fork.stillGoing") : "");
  if (standing) { var said = el("div", "run-words", standing); said.dataset.forkResult = fork.id; pane.appendChild(said); }
  if (fork.worktreeBranch) pane.appendChild(el("div", "why", t("ui.next.fork.madeBranch", { branch: fork.worktreeBranch })));

  // What was handed over, folded: the request as forwarded, what it is to do, what it must leave alone, and when it is done.
  var contract = el("details", "fork-contract");
  contract.open = forkUi.contractOpen[fork.id] === true;
  contract.dataset.forkContract = fork.id;
  contract.addEventListener("toggle", function () { forkUi.contractOpen[fork.id] = contract.open; });
  contract.appendChild(el("summary", "", t("ui.next.fork.contract")));
  var cBody = el("div", "fork-contract-body");
  var part = function (label, body) { var sec = el("div", "fork-contract-sec"); sec.appendChild(el("span", "fork-contract-label", label)); sec.appendChild(body); cBody.appendChild(sec); };
  if (fork.forwardedRequest) part(t("ui.next.fork.forwarded", { name: agentName }), el("blockquote", "fork-contract-quote", fork.forwardedRequest));
  if (fork.scope || fork.brief) part(t("ui.next.fork.scope"), el("div", "", fork.scope || fork.brief));
  if (Array.isArray(fork.doNotTouch) && fork.doNotTouch.length > 0) {
    var list = el("div", "fork-boundary-list");
    fork.doNotTouch.forEach(function (item) { list.appendChild(el("span", "fork-boundary-tag", item)); });
    part(t("ui.next.fork.doNotTouch"), list);
  }
  if (fork.doneWhen) part(t("ui.next.fork.doneWhen"), el("div", "", fork.doneWhen));
  contract.appendChild(cBody);
  pane.appendChild(contract);

  var acts = el("div", "fork-pane-acts"), hints = [];
  if (forkActive(fork) && !watchOnly() && forkUi.asking === fork.id) {
    // The first press says what becomes of what it found and of the work it served (INV-2741); the second stops it.
    var work = fork.taskId ? ((ofWork && ofWork.title) || forkUi.workTitles[fork.taskId] || fork.taskId) : "";
    var words = el("p", "why", t("ui.next.stopWork.fork.ask") + " " + forkStopWords(fork, agentName, work));
    words.dataset.forkStopWords = fork.id; pane.appendChild(words);
    var sure = el("button", "act-danger", t("ui.next.stopWork.fork.confirm")), keep = el("button", "act", t("ui.next.stopWork.fork.keep"));
    sure.type = "button"; keep.type = "button"; sure.dataset.forkStopConfirm = fork.id; sure.disabled = !!forkUi.stopping[fork.id];
    sure.addEventListener("click", function () { forkUi.asking = ""; stopForkFromPage(fork); });
    keep.addEventListener("click", function () { forkUi.asking = ""; render(); });
    acts.appendChild(sure); acts.appendChild(keep);
  } else if (forkActive(fork) && !watchOnly()) {
    var stopBtn = el("button", "act", t("ui.next.fork.stop"));
    stopBtn.type = "button";
    stopBtn.dataset.forkStop = fork.id;
    stopBtn.disabled = !!forkUi.stopping[fork.id];
    stopBtn.addEventListener("click", function () { forkUi.asking = fork.id; render(); });
    acts.appendChild(stopBtn); hints.push(t("ui.next.fork.hint.stop"));
  }
  if (!watchOnly() && forkCanGuide(fork) && agent) {
    var guideBtn = el("button", "act-primary", fork.status === "stuck" ? t("ui.next.fork.followUp") : t("ui.next.fork.guide", { name: agentName }));
    guideBtn.type = "button";
    guideBtn.dataset.forkGuide = fork.id;
    guideBtn.addEventListener("click", function () { guideForkViaParent(fork, agent); });
    acts.appendChild(guideBtn); hints.push(t(fork.status === "stuck" ? "ui.next.fork.hint.followUp" : "ui.next.fork.hint.guide", { name: agentName }));
  }
  if (acts.childNodes.length) {
    var foot = el("div", "foot");
    foot.appendChild(acts);
    hints.forEach(function (line) { foot.appendChild(el("div", "why", line)); });
    pane.appendChild(foot);
  }
  return pane;
}
`;
