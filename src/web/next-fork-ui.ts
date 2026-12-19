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
var forkUi = { selectedId: "", wanted: "", workTitles: {}, entries: [], live: null, loading: false, request: 0, stopping: {}, asking: "", liveDoing: {}, contractOpen: {}, toolFoldOpen: {} };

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

/** One titled part of a background run's inspector. */
function runPart(title) { var part = el("section", "run-part"); part.appendChild(el("h2", "group", title)); return part; }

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
    if ((event.conversation || "main") !== chat.conversation) return false;
    upsertChatFork(event.fork);
    if (next.view === "chat") { render(); renderBackgroundForkBar(); }
    if (screen2.open && screen2.tab === "worker" && forkUi.selectedId === event.fork.id) {
      loadForkStream(event.fork);
      renderScreen();
    }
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
  if (screen2.open && screen2.tab === "worker" && forkUi.selectedId === target.id) {
    if (event.type === "tool_start" || event.type === "tool_end" || event.type === "turn_finished" || event.type === "text") {
      loadForkStream(target);
    }
    renderScreen();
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
  if (screen2.open && screen2.tab === "worker" && forkUi.selectedId === fork.id) btn.dataset.selected = "true";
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
  btn.addEventListener("click", function () { if (open) open(); else openForkInspector(fork.id); });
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
  bar.onclick = function () { openForkInspector((waiting[0] || active[0]).id); };
}

/**
 * Reads the run being looked at. One read at a time for one run: what happens while it is out asks for one more when it
 * lands, so a run that streams faster than a read returns is drawn from every read instead of from none (INV-2853).
 * A read for another run does not wait, and the earlier run's answer is then not installed.
 */
function loadForkStream(fork) {
  if (!fork || !chat.agentId) return;
  if (forkUi.reading === fork.id) { forkUi.again = true; return; }
  var reqId = ++forkUi.request;
  forkUi.loading = true; forkUi.reading = fork.id; forkUi.again = false; forkUi.failed = null;
  var landed = function () { if (reqId !== forkUi.request) return false; forkUi.reading = ""; forkUi.loading = false; return true; };
  getJson("/api/transcript?sync=1&agent=" + encodeURIComponent(chat.agentId) + "&conversation=" + encodeURIComponent(fork.child)).then(function (snapshot) {
    if (!landed() || forkUi.selectedId !== fork.id) return;
    forkUi.entries = Array.isArray(snapshot) ? snapshot : (snapshot && Array.isArray(snapshot.entries) ? snapshot.entries : []);
    forkUi.live = Array.isArray(snapshot) ? null : snapshot && snapshot.live || null;
    renderScreen();
    if (forkUi.again) loadForkStream(fork);
  }, function (error) {
    if (!landed()) return;
    forkUi.live = null;
    // A read that failed is kept as that, for the run it was of: "it left no conclusion" is not what a failed read found.
    forkUi.failed = { id: fork.id, error: error && error.message ? error.message : String(error) };
    renderScreen();
  });
}

function openForkInspector(forkId) {
  var fork = (chat.forks || []).find(function (item) { return item.id === forkId || item.child === forkId; }) || (chat.forks || [])[0];
  forkUi.selectedId = fork ? fork.id : "";
  forkUi.wanted = "";
  forkUi.entries = [];
  forkUi.live = null;
  screen2.open = true;
  screen2.tab = "worker";
  if (fork) loadForkStream(fork);
  renderScreen();
}

/**
 * A run opened from its work's panel (INV-2676): the conversation that sent it is shown with the inspector on that run.
 * The conversation's own read brings its runs; the inspector takes this one up when it arrives.
 */
function openTaskFork(fork, task) {
  var parent = fork.parent || "main";
  if (fork.agentId !== chat.agentId || parent !== chat.conversation) chat.forks = [];
  forkUi.workTitles[task.id] = task.title;
  forkUi.selectedId = fork.id; forkUi.wanted = fork.id; forkUi.entries = []; forkUi.live = null;
  screen2.open = true; screen2.tab = "worker";
  showConversation(fork.agentId, parent);
}

function stopForkFromInspector(fork) {
  if (!fork || !chat.agentId || watchOnly() || forkUi.stopping[fork.id]) return;
  forkUi.stopping[fork.id] = true;
  renderScreen();
  postJson("/api/forks/cancel", { agent: chat.agentId, forkId: fork.id }).then(function () {
    delete forkUi.stopping[fork.id];
    fork.status = "cancelled";
    fork.doing = "";
    forkUi.live = null;
    toast(t("ui.next.fork.stopped", { title: fork.title || fork.brief }));
    render();
    renderBackgroundForkBar();
    renderScreen();
  }, function (error) {
    delete forkUi.stopping[fork.id];
    failed(error);
    renderScreen();
  });
}

function guideForkViaParent(fork, agent) {
  var input = $("composer-text");
  if (!input || watchOnly() || !forkCanGuide(fork)) return;
  var followUp = fork.status === "stuck";
  var prefix = t(followUp ? "ui.next.fork.verify" : "ui.next.fork.guidePrefix", { title: fork.title || fork.brief });
  if (followUp) { screen2.open = false; renderScreen(); }
  if (input.value.indexOf(prefix) !== 0) {
    setChatDraft(chatTarget(), prefix + (followUp && input.value ? "\\n\\n" : "") + input.value);
  }
  input.focus();
  if (typeof input.setSelectionRange === "function") input.setSelectionRange(input.value.length, input.value.length);
}

/** Right split-pane read-only Worker Session Inspector with collapsible Handoff Contract header. */
function forkInlineCodePaths(toolFold, lines) {
  var list = toolFold.childNodes && toolFold.childNodes[1];
  if (!list || !list.childNodes) return;
  lines.forEach(function (line, index) {
    if (!line.inlineCode) return;
    var item = list.childNodes[index], content = item && item.childNodes && item.childNodes[1];
    if (!item || !content || typeof item.replaceChild !== "function") return;
    item.replaceChild(el("code", "", " " + line.text), content);
  });
}

function forkInspectorBlock(agent) {
  var pane = el("div", "fork-pane");
  var forks = chat.forks || [];
  var fork = forks.find(function (item) { return item.id === forkUi.selectedId; }) || forks[forks.length - 1];
  if (!fork) {
    pane.appendChild(el("p", "empty", t("ui.next.fork.empty")));
    return pane;
  }
  if (forkUi.selectedId !== fork.id) { forkUi.selectedId = fork.id; loadForkStream(fork); }
  else if (forkUi.wanted === fork.id) { forkUi.wanted = ""; loadForkStream(fork); }
  var agentName = (agent && agent.name) || "";
  var head = el("div", "fork-pane-head");
  var top = el("div", "fork-pane-top");
  // A name for it, not the whole of what it was told (INV-3243): the brief is one unfold below, under what was handed over.
  var brief = String(fork.brief || "").replace(/\\s+/g, " ").trim();
  top.appendChild(el("h3", "", fork.title || (brief.length > 60 ? brief.slice(0, 60) + "…" : brief)));
  var display = forkDisplay(fork);
  var badge = el("span", "fork-chip-badge", forkStatusLabel(display.status));
  top.appendChild(badge);
  head.appendChild(top);
  var metaRow = el("div", "fork-pane-meta");
  if (fork.mode) {
    metaRow.appendChild(el("span", "fork-meta-tag", t(fork.mode === "explore" ? "ui.next.fork.modeExplore" : "ui.next.fork.modeExecute")));
  }
  if (fork.model) metaRow.appendChild(el("span", "fork-meta-tag", fork.model));
  if (typeof fork.tokens === "number" && fork.tokens > 0) {
    metaRow.appendChild(el("span", "fork-meta-tag", t("ui.next.fork.tokens", { n: fork.tokens })));
  }
  if (fork.worktreeBranch) {
    metaRow.appendChild(el("span", "fork-meta-tag", t("ui.next.fork.branch", { branch: fork.worktreeBranch })));
  }
  if (fork.lastAt) { var when = el("span", "fork-meta-tag", t("ui.next.fork.lastAt", { when: agoText(fork.lastAt) })); when.title = new Date(fork.lastAt).toLocaleString(); metaRow.appendChild(when); }
  if (metaRow.childNodes.length) head.appendChild(metaRow);
  if (fork.taskId) {
    // Which work it was sent out for, and the way back to it (INV-2676): a run is read here, the work on its panel.
    var ofWork = taskRows().filter(function (row) { return row.id === fork.taskId; })[0];
    var back = el("button", "elsewhere", t("ui.next.fork.ofWork", { work: (ofWork && ofWork.title) || forkUi.workTitles[fork.taskId] || fork.taskId }));
    back.type = "button";
    back.dataset.forkWork = fork.taskId;
    back.addEventListener("click", function () { openPanel(fork.taskId); });
    head.appendChild(back);
  }
  var acts = el("div", "fork-pane-acts"), hints = [];
  if (fork.status === "stuck") {
    var latest = el("button", "act", t("ui.next.fork.latest"));
    latest.type = "button";
    latest.addEventListener("click", function () {
      screen2.open = false;
      renderScreen();
      clearChatJump();
      // An anchored read can end hundreds of entries before the tail.
      if (chat.anchor || chat.anchorRead) {
        chat.anchor = null;
        chat.anchorRead = null;
        chat.tail = 0;
        chat.loadedFor = "";
        chat.jump = true;
        loadThread();
      } else scrollToEnd($("view"));
    });
    acts.appendChild(latest); hints.push(t("ui.next.fork.hint.latest"));
  }
  if (forkActive(fork) && !watchOnly() && forkUi.asking === fork.id) {
    // The first press says what becomes of what it found and of the work it served (INV-2741); the second stops it.
    var work = fork.taskId ? ((ofWork && ofWork.title) || forkUi.workTitles[fork.taskId] || fork.taskId) : "";
    var words = el("p", "why", t("ui.next.stopWork.fork.ask") + " " + forkStopWords(fork, agentName, work));
    words.dataset.forkStopWords = fork.id; head.appendChild(words);
    var sure = el("button", "act-danger", t("ui.next.stopWork.fork.confirm")), keep = el("button", "act", t("ui.next.stopWork.fork.keep"));
    sure.type = "button"; keep.type = "button"; sure.dataset.forkStopConfirm = fork.id; sure.disabled = !!forkUi.stopping[fork.id];
    sure.addEventListener("click", function () { forkUi.asking = ""; stopForkFromInspector(fork); });
    keep.addEventListener("click", function () { forkUi.asking = ""; renderScreen(); });
    acts.appendChild(sure); acts.appendChild(keep);
  } else if (forkActive(fork) && !watchOnly()) {
    var stopBtn = el("button", "act", t("ui.next.fork.stop"));
    stopBtn.type = "button";
    stopBtn.dataset.forkStop = fork.id;
    stopBtn.disabled = !!forkUi.stopping[fork.id];
    stopBtn.addEventListener("click", function () { forkUi.asking = fork.id; renderScreen(); });
    acts.appendChild(stopBtn); hints.push(t("ui.next.fork.hint.stop"));
  }
  if (!watchOnly() && forkCanGuide(fork)) {
    var guideBtn = el("button", "act-primary", fork.status === "stuck" ? t("ui.next.fork.followUp") : t("ui.next.fork.guide", { name: agentName }));
    guideBtn.type = "button";
    guideBtn.dataset.forkGuide = fork.id;
    guideBtn.addEventListener("click", function () { guideForkViaParent(fork, agent); });
    acts.appendChild(guideBtn); hints.push(t(fork.status === "stuck" ? "ui.next.fork.hint.followUp" : "ui.next.fork.hint.guide", { name: agentName }));
  }
  // Who handed what to whom (INV-3256): the agent in this conversation, to a copy of itself that works apart and hands its conclusion back.
  head.appendChild(el("p", "why", t("ui.next.fork.relation", { agent: agentName })));
  pane.appendChild(head);

  // The same four parts, in the same order, as any run (next-run-ui.ts): what it is (above); what came of it; what it produced; how it did it.
  var over = !forkActive(fork), lastSaid = "";
  (forkUi.entries || []).forEach(function (entry) { if (entry.role === "assistant" && typeof entry.text === "string" && forkVisibleText(entry.text)) lastSaid = forkVisibleText(entry.text); });
  var outcome = runPart(t("ui.next.run.result"));
  outcome.dataset.forkResult = fork.id;
  // "It left no conclusion" is said only once its record has been read: while that is still being read, that is what is said.
  var failedRead = forkUi.failed && forkUi.failed.id === fork.id ? forkUi.failed : null;
  var unread = over && !lastSaid && (forkUi.loading || forkUi.reading === fork.id);
  if (over && !lastSaid && !display.reason && failedRead && typeof pageReadNote === "function") {
    outcome.appendChild(pageReadNote({ state: "failed", error: failedRead.error, again: function () { loadForkStream(fork); renderScreen(); } }));
  } else outcome.appendChild(el("div", unread ? "why" : "run-words", display.reason || (unread ? t("ui.next.auto.reading") : over ? lastSaid || t("ui.next.fork.noWords") : fork.waitingFor || t("ui.next.fork.stillGoing"))));
  pane.appendChild(outcome);
  if (fork.worktreeBranch) {
    var made = runPart(t("ui.next.run.outputs"));
    made.appendChild(el("div", "", t("ui.next.fork.madeBranch", { branch: fork.worktreeBranch })));
    pane.appendChild(made);
  }
  pane.appendChild(el("h2", "group", t("ui.next.run.how")));

  // Pinned collapsible Handoff Contract header
  var contract = el("details", "fork-contract");
  contract.open = forkUi.contractOpen[fork.id] !== false;
  contract.dataset.forkContract = fork.id;
  contract.addEventListener("toggle", function () { forkUi.contractOpen[fork.id] = contract.open; });
  contract.appendChild(el("summary", "", t("ui.next.fork.contract")));
  var cBody = el("div", "fork-contract-body");
  if (fork.forwardedRequest) {
    var fSec = el("div", "fork-contract-sec");
    fSec.appendChild(el("span", "fork-contract-label", t("ui.next.fork.forwarded", { name: agentName })));
    fSec.appendChild(el("blockquote", "fork-contract-quote", fork.forwardedRequest));
    cBody.appendChild(fSec);
  }
  if (fork.scope || fork.brief) {
    var sSec = el("div", "fork-contract-sec");
    sSec.appendChild(el("span", "fork-contract-label", t("ui.next.fork.scope")));
    sSec.appendChild(el("div", "", fork.scope || fork.brief));
    cBody.appendChild(sSec);
  }
  if (Array.isArray(fork.doNotTouch) && fork.doNotTouch.length > 0) {
    var dSec = el("div", "fork-contract-sec");
    dSec.appendChild(el("span", "fork-contract-label", t("ui.next.fork.doNotTouch")));
    var list = el("div", "fork-boundary-list");
    fork.doNotTouch.forEach(function (item) { list.appendChild(el("span", "fork-boundary-tag", item)); });
    dSec.appendChild(list);
    cBody.appendChild(dSec);
  }
  if (fork.doneWhen) {
    var wSec = el("div", "fork-contract-sec");
    wSec.appendChild(el("span", "fork-contract-label", t("ui.next.fork.doneWhen")));
    wSec.appendChild(el("div", "", fork.doneWhen));
    cBody.appendChild(wSec);
  }
  contract.appendChild(cBody);
  pane.appendChild(contract);

  // Live execution stream (read-only)
  var stream = el("div", "fork-stream");
  stream.appendChild(el("div", "fork-stream-head", t("ui.next.fork.steps")));
  if (forkUi.loading && forkUi.entries.length === 0) {
    stream.appendChild(el("p", "why", t("ui.next.auto.reading")));
  } else {
    var shown = (forkUi.entries || []).filter(function (entry) { return entry.role === "assistant" || entry.kind === "tools" || entry.kind === "tool" || entry.kind === "steps"; });
    shown.forEach(function (entry) {
      var lines = [];
      if (entry.kind === "tools" && Array.isArray(entry.tools)) {
        lines = entry.tools.map(function (tool, toolIndex) {
          var detail = tool.detail || "";
          var inlineCode = tool.name === "read_file" && typeof detail === "string" && detail.charAt(0) === "/";
          return {
            head: forkDoingText(tool.phrase) || tool.name || t("ui.next.fork.toolFallback"),
            text: inlineCode ? detail : clip(detail, 160),
            bad: !!tool.isError,
            inlineCode: inlineCode,
            key: tool.toolUseId || tool.id || (tool.turnId || "") + ":" + (tool.name || "tool") + ":" + toolIndex,
          };
        });
      } else if (entry.kind === "steps" && Array.isArray(entry.steps)) {
        lines = entry.steps.map(function (step, stepIndex) {
          return {
            head: step.tool || step.name || t("ui.next.fork.stepFallback"),
            text: clip(step.summary || "", 160),
            bad: !!step.isError,
            key: step.toolUseId || step.id || (step.turnId || "") + ":" + (step.tool || step.name || "step") + ":" + stepIndex,
          };
        });
      } else if (entry.kind === "tool") {
        lines = [{ head: entry.tool || t("ui.next.fork.toolFallback"), text: clip(entry.summary || "", 160), bad: !!entry.isError, key: entry.toolUseId || entry.id || entry.tool || "tool" }];
      }
      if (lines.length > 0) {
        var toolFold = fold(tCount("ui.next.chat.steps", lines.length), lines);
        var entryIndex = (forkUi.entries || []).indexOf(entry);
        var foldKey = String(fork.id) + ":" + String(entry.id || entry.at || entryIndex) + ":" + String(entry.turnId || "") + ":" + lines.map(function (line, index) { return line.key || String(index); }).join("|");
        toolFold.dataset.forkToolFold = foldKey;
        toolFold.open = forkUi.toolFoldOpen[foldKey] === true;
        toolFold.addEventListener("toggle", function () { forkUi.toolFoldOpen[foldKey] = toolFold.open; });
        forkInlineCodePaths(toolFold, lines);
        stream.appendChild(toolFold);
        if (agent && agent.boxId && typeof linkifyWorkspacePaths === "function") linkifyWorkspacePaths(toolFold, agent.boxId);
      } else if (typeof entry.text === "string" && forkVisibleText(entry.text)) {
        stream.appendChild(el("div", "fork-stream-item", forkVisibleText(entry.text)));
      }
    });
    var liveText = forkVisibleText(forkUi.live && forkUi.live.text);
    if (liveText) stream.appendChild(el("div", "fork-stream-item", liveText));
    var doing = forkDoingText(forkUi.live && forkUi.live.doing) || forkDoingText(fork.doing);
    if (forkActive(fork) && doing) {
      stream.appendChild(el("div", "fork-stream-tool", "••• " + doing));
    }
  }
  pane.appendChild(stream);
  // What can be done about it now, each with a line saying what it does.
  if (acts.childNodes.length) {
    var foot = el("div", "foot");
    foot.appendChild(acts);
    hints.forEach(function (words) { foot.appendChild(el("div", "why", words)); });
    pane.appendChild(foot);
  }
  pane.appendChild(el("div", "fork-readonly", t("ui.next.fork.readOnly", { name: agentName })));
  return pane;
}
`;
