/**
 * The two tabs beside a conversation that belong to the agent, not to the session open in the middle (INV-3301): its
 * timed tasks, each with its switch and the runs it made, and the work it sent out (background runs), each saying which
 * conversation sent it. A background run opens here, over the list, with
 * the way back to it (next-beside-ui.ts), as a run of a timed task does over its own.
 * The same two, and the files, are named in a line over the box in the middle, which opens them (renderSideChips, INV-3534).
 *
 * Read from what the page already holds: the schedules list, a task's runs, and the agent's conversations, whose rows
 * carry the background runs sent out of them. The number on a tab is the number of rows under it.
 */
export const NEXT_SIDE_TABS_CSS = `
.side-tab { padding: 8px 0; }
.screen [data-holds="1"]::after { content: ""; display: inline-block; width: 6px; height: 6px; margin-left: 5px; border-radius: 50%; background: var(--accent); vertical-align: 2px; }
.side-chips { flex: none; display: flex; flex-wrap: wrap; gap: 2px 6px; padding: 6px max(24px, calc(50% - 390px)) 0; }
@media (max-width: 720px) { .side-chips { padding-inline: 14px; } }
.side-chip { display: inline-flex; align-items: center; min-width: 0; min-height: 30px; padding: 4px 9px;
  border: 0; border-radius: 7px; background: transparent; color: var(--soft); font: inherit; font-size: 12.5px; cursor: pointer; }
.side-chip:hover, .side-chip:focus-visible { background: var(--rail); color: var(--text); }
.side-chip [data-state="running"] { color: var(--blue); } .side-chip [data-state="waiting"] { color: var(--warn); font-weight: 600; }
.files-which { display: flex; gap: 6px; padding: 8px 12px; }
.side-tab .row, .side-tab .kid { display: flex; align-items: flex-start; gap: 8px; padding: 0 12px; }
.side-tab .note, .side-tab .kid-note { margin: 0; padding: 8px 12px; color: var(--muted); font-size: 13px; }
.side-tab .open { flex: 1; min-width: 0; text-align: left; border: 0; background: none; padding: 8px 0; font: inherit; color: inherit; cursor: pointer; }
.side-tab .kid, .side-tab .kid-note { padding-left: 28px; }
.side-tab [data-here="1"] { background: var(--hover, rgba(0,0,0,.05)); }
.side-tab .title { font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.side-tab .kid .title { font-weight: 500; }
.side-tab .why { color: var(--muted); font-size: 13px; }
.side-tab .when { color: var(--muted); font-size: 12px; white-space: nowrap; padding-top: 10px; }
.side-tab .switch { flex: none; margin-top: 9px; width: 34px; height: 20px; border-radius: 99px; border: 0; padding: 0; position: relative; background: var(--line, #ccc); cursor: pointer; }
.side-tab .switch::after { content: ""; position: absolute; top: 2px; left: 2px; width: 16px; height: 16px; border-radius: 50%; background: #fff; transition: left .15s; }
.side-tab .switch[aria-checked="true"] { background: var(--ok, #3f7d4e); }
.side-tab .switch[aria-checked="true"]::after { left: 16px; }
`;

export const NEXT_SIDE_TABS_JS = `
/** The agent's timed tasks: the ones the scheduler runs as it. */
function sideRoutines(agent) { return (settings.routines || []).filter(function (routine) { return routine.runnerId === agent.id; }); }

/**
 * The agent's conversations with the background runs sent out of each, read for this tab (next-read-ui.ts): being read,
 * failed, or ready. "It has sent no work out" is said only of a read that came back.
 */
function sideOutRead(agent) {
  var held = screen2.sideOut;
  if (!held || held.agentId !== agent.id) held = screen2.sideOut = { agentId: agent.id, read: null };
  if (!held.read) pageRead(held, "read", function () {
    return getJson("/api/conversations?agent=" + encodeURIComponent(agent.id) + "&limit=200").then(function (got) { return got.conversations || []; });
  }, function () { return screen2.sideOut === held; }, function () {
    // What changed while this read was out is not in its answer: it is read once more, over what this one brought.
    if (held.again && held.read.state !== "loading") { held.again = false; held.read.again(); return; }
    renderScreen();
  });
  return held.read;
}
/**
 * A background run of this agent changed, or the tab was come back to: what it holds is read again, over what it shows.
 * A change that arrives while a read is out is not lost: it asks for one more read when that one lands.
 */
function sideOutStale(agentId) {
  var held = screen2.sideOut;
  if (!held || held.agentId !== agentId || !held.read) return;
  if (held.read.state === "loading") held.again = true; else held.read.again();
}

/** The work the agent sent out: every background run under each of its conversations, newest first, with where it came from. */
function sideDispatched(agent) {
  var read = sideOutRead(agent), out = [];
  (pageReadHas(read) ? read.value : []).forEach(function (row) { (row.forks || []).forEach(function (fork) { out.push({ fork: fork, parent: row.id }); }); });
  return out.sort(function (a, b) { return String(b.fork.lastAt || "").localeCompare(String(a.fork.lastAt || "")); });
}

/** What the conversation on screen asked of teammates, when it is this agent's: a request has no page of its own (next-delegate-ui.ts). */
function sideAsked(agent) { return chat.agentId === agent.id && typeof delegationsHere === "function" ? delegationsHere() : []; }
/** Whether the conversation on screen has not been read, so what it asked of teammates is not known: not the same as nothing asked. */
function sideAskedUnread(agent) { return chat.agentId === agent.id && (chat.loadedFor !== agent.id || !!chat.readFailed); }

/** A tab's name with how many rows it lists, once that is known: the same words on the tab and in the line over the box in the middle. */
function sideTabName(agent, tab) {
  var count = tab === "routines" ? settings.routines && sideRoutines(agent).length
    : tab === "out" && sideOutHeld(agent) && !sideAskedUnread(agent) ? sideDispatched(agent).length + sideAsked(agent).length : null;
  var label = t("ui.next.screen." + tab);
  if (typeof count !== "number") return label;
  return label + " " + (tab === "out" ? t("ui.next.screen.outTotal", { n: count }) : count);
}
/** Whether the agent's work sent out has been read. It asks for nothing: only the tabs do that, when they are open. */
function sideOutHeld(agent) { var held = screen2.sideOut; return !!held && held.agentId === agent.id && pageReadHas(held.read) && held.read.state !== "failed"; }
function sideTabCounts(agent) {
  var routines = $("screen-tab-routines"), out = $("screen-tab-out");
  sideOutRead(agent);
  if (routines) routines.textContent = sideTabName(agent, "routines");
  if (out) out.textContent = sideTabName(agent, "out");
}

/**
 * The line over the box in the middle: what the agent has going beside this conversation, each opening its tab where it was
 * left. How many runs are going and how many wait on the person is of the tab's own list once that is read, and until then
 * of the runs this conversation holds; nothing is read for this line. Its buttons are kept, so a redraw takes no press away.
 */
function renderSideChips() {
  var bar = $("side-chips"), agent = next.agents[chat.agentId];
  if (!bar) return;
  bar.hidden = next.view !== "chat" || !agent;
  if (bar.hidden) return;
  if (!bar.firstChild) ["out", "routines", "files"].forEach(function (tab) {
    var chip = el("button", "side-chip"); chip.type = "button"; chip.dataset.chip = tab;
    chip.appendChild(el("span", "")); chip.appendChild(el("span", "")); chip.appendChild(el("span", ""));
    chip.addEventListener("click", function () { if (!screen2.open || screen2.tab !== tab) screenTab(tab); });
    bar.appendChild(chip);
  });
  var forks = sideOutHeld(agent) ? sideDispatched(agent).map(function (item) { return item.fork; }) : chat.forks || [];
  bar.querySelectorAll("[data-chip]").forEach(function (chip) {
    var tab = chip.dataset.chip, parts = chip.children;
    parts[0].textContent = sideTabName(agent, tab);
    ["running", "waiting"].forEach(function (state, index) {
      var n = tab === "out" ? forks.filter(function (fork) { return fork.status === state; }).length : 0, part = parts[index + 1];
      part.dataset.state = state; part.hidden = !n; part.textContent = n ? t(state === "running" ? "ui.next.screen.chip.running" : "ui.next.screen.chip.waiting", { n: n }) : "";
    });
  });
}

/** The schedules, read once per visit of the tab and again when something on the page changed them. */
function sideRoutinesRead(agent) {
  var visit = screen2.sideRead;
  if (visit && visit.agentId === agent.id && visit.read === auto.read) return visit;
  visit = screen2.sideRead = { agentId: agent.id, failed: false, read: ++auto.read };
  getJson("/api/schedules").then(function (got) {
    if (screen2.sideRead !== visit || auto.read !== visit.read) return;
    installAutomations(got); renderScreen();
  }, function () { if (screen2.sideRead === visit) { visit.failed = true; renderScreen(); } });
  return visit;
}

/** One run of a timed task: when, how it ended and what it said. It opens that run over this list. */
function sideRunRow(agent, routine, run) {
  var row = el("div", "kid"), open = el("button", "open"), kind = nextRunKind(run.outcome);
  open.type = "button";
  open.appendChild(el("div", "title", runWhen(run.at)));
  open.appendChild(el("div", "why", [runOutcome(run), clip(run.text || runReason(run) || "", 80)].filter(Boolean).join(" · ")));
  if (runHasPage(run)) row.dataset.opens = besideId(run.agentId, run.conversation, run.run); // marked while it is open (besideMarks)
  // Opened as the timed tasks page opens it (openRun, next-auto-ui.ts): its own page, or its agent's chat for an older run.
  open.addEventListener("click", function () { openRun(routine, run); });
  row.appendChild(open);
  if (kind === "running") row.appendChild(el("span", "chip-run", t("ui.next.auto.outcome.running")));
  return row;
}

function sideRoutineRow(agent, routine) {
  var key = autoKey(routine), opened = screen2.sideOpen === key, box = el("div", "");
  var row = el("div", "row"), open = el("button", "open"), toggle = el("button", "switch");
  var timing = routineTiming(routine);
  var next = timing.chip || routine.mode === "off" ? "" : routine.paused ? t("ui.next.auto.paused") :
    timing.due ? t(routine.mode === "observe" ? "ui.rc.recordNext" : "ui.next.auto.next", { when: runWhen(timing.due) }) : t("ui.next.auto.event");
  open.type = "button"; open.setAttribute("aria-expanded", String(opened));
  open.appendChild(el("div", "title", routine.name || routine.slug));
  var mode = autoModeChip(routine);
  if (mode) open.appendChild(mode);
  open.appendChild(el("div", "why", [routineCadence(routine), next].filter(Boolean).join(" · ")));
  open.addEventListener("click", function () {
    screen2.sideOpen = opened ? "" : key;
    if (!opened) sideRunsRead(routine, key);
    renderScreen();
  });
  toggle.type = "button"; toggle.setAttribute("role", "switch"); toggle.setAttribute("aria-checked", String(!routine.paused));
  toggle.setAttribute("aria-label", t(routine.paused ? "ui.next.screen.routineOn" : "ui.next.screen.routineOff", { name: routine.name || routine.slug }));
  toggle.hidden = timing.closed || (typeof watchOnly === "function" && watchOnly());
  toggle.addEventListener("click", function () {
    toggle.disabled = true;
    routineSwitch(routine, function () { invalidateAuto(); renderScreen(); }, function () { toggle.disabled = false; });
  });
  row.appendChild(open); row.appendChild(toggle); box.appendChild(row);
  if (!opened) return box;
  // Running it now is the task's, said once here; what a person wants of one run they say on that run's page.
  // Offered where the timed tasks page offers it, and done by the same action (routineRunsByHand, routineRunNow in next-auto-ui.ts).
  if (routineRunsByHand(routine) && !(typeof watchOnly === "function" && watchOnly())) {
    var now = el("button", "act", t("ui.next.auto.run")), bar = el("div", "kid");
    now.type = "button";
    now.addEventListener("click", function () { routineRunNow(routine, now, function () { sideRunsRead(routine, key); invalidateAuto(); renderScreen(); }); });
    bar.appendChild(now); box.appendChild(bar);
  }
  var runs = screen2.sideRuns && screen2.sideRuns.key === key ? screen2.sideRuns : null;
  if (!runs) sideRunsRead(routine, key);
  if (!runs || runs.rows === null) box.appendChild(el("p", "kid-note", t(runs && runs.failed ? "ui.next.chat.readFailed" : "ui.next.auto.reading")));
  else if (!runs.rows.length) box.appendChild(el("p", "kid-note", t("ui.next.auto.noRuns")));
  else runs.rows.forEach(function (run) { box.appendChild(sideRunRow(agent, routine, run)); });
  return box;
}

/** A timed task's runs, read when its row is opened; a window it skipped is not a run to open. */
function sideRunsRead(routine, key) {
  var read = screen2.sideRuns = { key: key, rows: null, failed: false };
  getJson(runsPath(routine, 30)).then(function (got) {
    if (screen2.sideRuns !== read) return;
    read.rows = (got.runs || []).filter(function (run) { return run.outcome !== "skipped"; }); renderScreen();
  }, function () { if (screen2.sideRuns === read) { read.failed = true; renderScreen(); } });
}

function routinesTab(agent) {
  var pane = el("div", "side-tab"), visit = sideRoutinesRead(agent), rows = sideRoutines(agent);
  if (visit.failed) {
    var retry = el("button", "act", t("ui.next.system.retry"));
    retry.addEventListener("click", function () { if (screen2.sideRead === visit) screenTab("routines"); });
    pane.appendChild(el("p", "note", t("ui.next.screen.schedulesFailed"))); pane.appendChild(retry);
    return pane;
  }
  if (!settings.routines) { pane.appendChild(el("p", "note", t("ui.next.auto.reading"))); return pane; }
  pollAutoStatus();
  if (!rows.length) pane.appendChild(el("p", "note", t("ui.next.overview.noRoutines")));
  rows.forEach(function (routine) { pane.appendChild(sideRoutineRow(agent, routine)); });
  pane.appendChild(el("p", "note", t("ui.next.screen.routinesHint", { name: agent.name })));
  return pane;
}

function dispatchedTab(agent) {
  var pane = el("div", "side-tab"), read = sideOutRead(agent), rows = sideDispatched(agent), unread = pageReadNote(read), asked = sideAsked(agent);
  if (unread) { var said = el("div", "note"); said.appendChild(unread); pane.appendChild(said); }
  else if (sideAskedUnread(agent)) pane.appendChild(el("p", "note", t(chat.readFailed ? "ui.next.screen.outAskedFailed" : "ui.next.screen.outAskedReading")));
  else if (!rows.length && !asked.length) pane.appendChild(el("p", "note", t("ui.next.screen.outNone")));
  // What this conversation asked of teammates: to whom, whether they have answered, and the way to where they took it up.
  asked.forEach(function (one) {
    var row = el("div", "row"), open = el("button", "open"), state = t(one.asked.reported ? "ui.next.chat.delegateReported" : "ui.next.chat.delegateWaiting", { name: one.asked.to });
    open.type = "button"; open.dataset.delegation = one.asked.toId || "";
    open.appendChild(el("div", "title", clip(one.asked.text || t("ui.next.screen.outAsked", { name: one.asked.to }), 80)));
    open.appendChild(el("div", "why", [state, t("ui.next.screen.outHere")].join(" · ")));
    open.disabled = !one.asked.toId;
    row.dataset.opens = besideAskId(one.asked);
    open.addEventListener("click", function () { openDelegation(one.asked); });
    row.appendChild(open);
    if (one.at) row.appendChild(el("span", "when", agoText(one.at)));
    pane.appendChild(row);
  });
  rows.forEach(function (item) {
    var fork = item.fork, row = el("div", "row"), open = el("button", "open");
    open.type = "button";
    open.appendChild(el("div", "title", clip(fork.title || fork.brief || "", 80)));
    var state = typeof forkStatusLabel === "function" ? forkStatusLabel(fork.status) : fork.status;
    open.appendChild(el("div", "why", [state, t("ui.next.screen.outFrom", { talk: conversationLabel(item.parent) }), clip(fork.waitingFor || fork.reason || "", 80)].filter(Boolean).join(" · ")));
    row.dataset.opens = besideId(agent.id, fork.id);
    open.addEventListener("click", function () { openForkPage(forkFromRow(fork, item.parent, agent.id)); });
    row.appendChild(open);
    if (fork.lastAt) row.appendChild(el("span", "when", agoText(fork.lastAt)));
    pane.appendChild(row);
  });
  return pane;
}
`;
