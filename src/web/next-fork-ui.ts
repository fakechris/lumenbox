/**
 * Dual-layer progressive disclosure for implicit background runs (`fork/*`, INV-2604, docs/116).
 *
 * 1. Inline parallel worker pills in the parent conversation stream (showing title, status badge,
 *    and live semantic activity verb).
 * 2. A quiet, non-blocking active background summary bar above the composer whenever the parent
 *    conversation has running/waiting child runs (keeping the composer ready for immediate replies).
 * 3. Its record, read on the right (next-beside-ui.ts), under a collapsible
 *    Handoff Contract header (Forwarded Request, Scope, Do not touch, Done when), live execution
 *    stream, and custody-preserving controls (`Stop run` and `Guide via <agent>`).
 */
export const NEXT_FORK_CSS = `
.fork-strip { display: flex; flex-direction: column; gap: 6px; margin-top: 8px; }
.fork-strip .fork-chip { border: solid var(--border); border-width: 1px 0; border-radius: 0; padding: 12px 6px 12px 2px; background: transparent; color: var(--soft); }
.fork-strip .fork-chip:hover { background: var(--rail); }
.fork-strip .fork-chip-title { font-size: 14px; font-weight: 600; line-height: 22px; color: var(--text); }
.fork-strip .fork-chip[data-status] .fork-chip-badge { background: none; font-size: 13px; font-weight: 400; }
.fork-strip .fork-chip[data-status="done"] .fork-chip-badge::before { content: "✓"; border: 1px solid; border-radius: 50%; display: inline-grid; place-items: center; width: 12px; height: 12px; font-size: 10px; margin-right: 6px; }
.fork-strip .fork-chip[data-status="done"] .fork-chip-dot { width: 11px; height: 9px; margin: 0 5px 4px 0; border: 1px solid; border-radius: 1px; background: none; position: relative; }
.fork-strip .fork-chip[data-status="done"] .fork-chip-dot::after { content: ""; position: absolute; width: 7px; height: 6px; top: 4px; left: 5px; border: 1px solid; background: var(--bg); }
.fork-chip { display: flex; align-items: center; gap: 8px; width: 100%; text-align: left; padding: 7px 11px; border-radius: 10px;
  border: 1px solid var(--border); background: var(--surface); color: var(--text); cursor: pointer; transition: border-color .15s, background .15s; }
.fork-chip:hover { border-color: var(--accent); background: var(--bg); }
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
.fork-pane { display: flex; flex-direction: column; gap: 8px; max-width: var(--thread, 720px); margin: 0 auto 14px; padding: 12px 14px; border: 1px solid var(--border); border-radius: 12px; background: var(--bg); box-sizing: border-box; }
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

function forkVisibleText(value, streaming) {
  var text = typeof value === "string" ? value.trim() : "";
  if (streaming) {
    var start = text.lastIndexOf("\\n") + 1, tail = text.slice(start).trimStart();
    if (tail && ("HANDOFF:".startsWith(tail) || tail.startsWith("HANDOFF:"))) return text.slice(0, start).trimEnd();
  }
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
  if (report.status === "unstated" && fork.returned) return { status: "returned", reason: t("ui.next.fork.returnedHint") };
  if (report.status === "unstated") return { status: "unstated", reason: t("ui.next.fork.noVerdict") };
  if (report.status === "partial") return { status: "partial", reason: report.detail || t("ui.next.fork.partLeft") };
  return { status: report.status === "failed" ? "failed" : "stuck", reason: report.detail || t("ui.next.fork.noReason") };
}

function forkStatusLabel(status) {
  var key = "ui.next.fork." + (status || "running");
  return t(key);
}

/**
 * Of two records of one run, the one that says how it stands now: the later by its last step, and at the same instant one
 * that has ended over one still going. A read that left before an event and lands after it does not bring a run back.
 */
function forkLater(held, came) {
  if (!held || held.light) return came;
  var was = String(held.lastAt || ""), now = String(came.lastAt || "");
  if (was === now && typeof held.stepsCount === "number" && typeof came.stepsCount === "number" && held.stepsCount !== came.stepsCount) {
    return held.stepsCount > came.stepsCount ? held : came;
  }
  if (was > now || (was === now && !forkActive(held) && forkActive(came))) return held;
  return came;
}
/** The runs a read of this page brought (next-chat-sync.ts), each as it stands now: what an event said since is not undone. */
function forksInstalled(list) {
  return list.map(function (came) { return forkLater((chat.forks || []).filter(function (held) { return held.id === came.id; })[0], came); });
}
/** The runs sent out of this conversation. */
function forksSent() { return chat.forks || []; }

function upsertChatFork(fork) {
  if (!fork || !fork.id) return;
  if (!Array.isArray(chat.forks)) chat.forks = [];
  var idx = chat.forks.findIndex(function (item) { return item.id === fork.id; });
  if (idx >= 0) {
    var prev = chat.forks[idx];
    if (forkLater(prev, fork) === prev) return;
    chat.forks[idx] = Object.assign({}, prev, { handoff: undefined, returned: undefined, reason: undefined, waitingFor: undefined, waitingApprovalId: undefined }, fork, fork.doing ? {} : { doing: forkActive(fork) ? prev.doing : "" });
  } else {
    chat.forks = chat.forks.concat([fork]);
  }
}

// Keep the transcript, selection and live paragraph in place on worker progress.
// A new worker or an open inspector still needs the full layout and its controls.
function patchWorkerChip(fork) {
  if (!fork || typeof $ !== "function" || (typeof screen2 !== "undefined" && screen2.drawnKey)) return false;
  var view = $("view"), chips = view && view.querySelectorAll && view.querySelectorAll(".thread .fork-strip [data-fork-id]");
  var chip = chips && Array.prototype.find.call(chips, function (node) { return node.dataset.forkId === fork.id; });
  if (!chip || chip === document.activeElement) return false;
  var follow = chatScroll.mode === "follow", place = follow ? null : captureJumpPlace(view);
  chip.replaceWith(renderForkChip(fork));
  if (follow) scrollToEnd(view); else restoreJumpPlace(view, place);
  renderSideChips();
  return true;
}

function handleForkEvent(event) {
  if (!event || event.agentId !== chat.agentId) return false;
  if (event.type === "fork_update" && event.fork) {
    if (typeof sideOutStale === "function") sideOutStale(event.agentId); // the tab that lists every run sent out (next-side-tabs-ui.ts)
    if ((event.conversation || "main") !== chat.conversation) return false;
    upsertChatFork(event.fork);
    if (next.view === "chat" && !patchWorkerChip(chat.forks.find(function (f) { return f.id === event.fork.id; }))) render();
    return true;
  }
  var conv = event.conversation || "";
  if (conv.indexOf("fork/") !== 0) return false;
  var target = (chat.forks || []).find(function (item) { return item.child === conv; });
  if (!target) return false;
  if (event.type === "tool_start") {
    target.doing = forkDoingText(event.phrase) || event.tool || "";
    if (next.view === "chat" && !patchWorkerChip(target)) render();
  } else if (event.type === "turn_finished" || event.type === "turn_failed" || event.type === "turn_interrupted") {
    target.doing = "";
    if (next.view === "chat") renderSideChips();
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
  btn.dataset.opens = besideId(fork.agentId || chat.agentId, fork.child); // marked while it is open on the right (besideMark)
  btn.appendChild(el("span", "fork-chip-dot"));
  var main = el("span", "fork-chip-main");
  main.appendChild(el("span", "fork-chip-title", fork.title || fork.brief || fork.id));
  var sub = fork.status === "waiting" && fork.waitingFor
    ? fork.waitingFor
    : forkActive(fork) && forkDoingText(fork.doing)
      ? forkDoingText(fork.doing)
      : display.reason || (fork.scope && fork.scope !== fork.title ? fork.scope : "");
  if (lastStep) sub = lastStep;
  if (sub && (display.status !== "done" || lastStep)) main.appendChild(el("span", "fork-chip-sub", clip(sub, 90)));
  btn.appendChild(main);
  btn.appendChild(el("span", "fork-chip-badge", forkStatusLabel(display.status)));
  besideMark(btn);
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
  var forks = forksSent();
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

/** A background run as the conversations list tells of it (a row under the conversation that sent it), in the shape a run's own record has. */
function forkFromRow(row, parent, agentId) {
  return { id: row.forkId, child: row.id, agentId: agentId, parent: parent, title: row.title, brief: row.brief, status: row.status, reason: row.reason, waitingFor: row.waitingFor, lastAt: row.lastAt, light: true };
}

/** Opens a background run on the right (INV-3533): its record is read and drawn as a conversation is. "from" is the session it was opened from inside of, if any. */
function openForkPage(fork, from) {
  if (!fork || !fork.child) return;
  var name = String(fork.title || fork.brief || "").replace(/\\s+/g, " ").trim();
  openSession(fork.agentId || chat.agentId, fork.child, { label: clip(name, 60), parent: fork.parent || "main", fork: fork }, from);
}

/**
 * The run a press elsewhere asked for (its work's panel, an event that waits on it), opened once the page knows it: among
 * this conversation's runs, or among those the agent's conversations list. Asked again on each draw until then.
 */
function forkOpenWanted() {
  if (forkUi.wanted && forkUi.wantedAt && forkUi.wantedAt !== sideSpot()) forkUi.wanted = "";
  if (!forkUi.wanted || next.view !== "chat") return;
  var id = forkUi.wanted, found = (chat.forks || []).filter(function (fork) { return fork.id === id; })[0];
  if (!found && chat.topicsFor === chat.agentId) (chat.conversations || []).forEach(function (row) {
    (row.forks || []).forEach(function (one) { if (one.forkId === id) found = forkFromRow(one, row.id, chat.agentId); });
  });
  if (!found) return;
  forkUi.wanted = "";
  // after this draw: opening it draws again. The reader may have gone elsewhere by then, too.
  setTimeout(function () { if (!forkUi.wantedAt || forkUi.wantedAt === sideSpot()) openForkPage(found); }, 0);
}

/** A run opened from its work's panel (INV-2676): read where the panel stood, with the way back to that work over it (forkHead). */
function openTaskFork(fork, task) {
  forkUi.workTitles[task.id] = task.title;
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
    renderSideChips();
  }, function (error) {
    delete forkUi.stopping[fork.id];
    failed(error);
    render();
  });
}

/**
 * Saying more about a background run is said to the agent that sent it, in the conversation it was sent from (docs/42):
 * the opening words are drafted there, for the person to finish and send. A timed task's conversation is on the right; a
 * run that was itself sent out by a run takes no words, so there it is said to the agent in its main conversation.
 */
function guideForkViaParent(fork, agent) {
  if (watchOnly() || !forkCanGuide(fork)) return;
  var followUp = fork.status === "stuck";
  var prefix = t(followUp ? "ui.next.fork.verify" : "ui.next.fork.guidePrefix", { title: fork.title || fork.brief });
  var parent = fork.parent || "main", begin = function (had) { return had.indexOf(prefix) === 0 ? had : prefix + (followUp && had ? "\\n\\n" : "") + had; };
  if (parent.indexOf("routine/") === 0) {
    var say = besideSay({ agentId: agent.id, conversation: parent });
    say.text = begin(say.text); openSession(agent.id, parent, {}, besideShown());
    var box = $("screen-say").querySelector("textarea"); if (box) box.focus();
    return;
  }
  openChat(agent.id, besideOwn(parent) ? "main" : parent);
  var key = chatTarget(), had = chatDraft(key);
  setChatDraft(key, begin(had));
  render();
  var input = $("composer-text");
  if (input && input.focus) input.focus();
}

/**
 * What stands over a background run's page: what it is and how it stands, which work it was sent out for, what was handed
 * to it, and what can be done about it now, each with a line saying what it does. How it did it is the thread under this.
 *
 * Nothing can be done from a record that is only a row of a list ("light"): it does not say which work the run serves or
 * what was handed to it, and stopping says what becomes of those. The whole record comes with the page's own read.
 */
function forkHead(agent, fork) {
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
  if (fork.light) return pane;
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
