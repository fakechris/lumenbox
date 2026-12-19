/**
 * What is bound to the open agent, beside its conversation (INV-3243): its timed tasks, its work, its conversations.
 *
 * These were only on the pages at the foot of the sidebar, where every agent's are listed together: a person looking at
 * one agent could not see what it runs by itself or when it last ran. This is the panel's first tab and reads what the page
 * already holds (the Automation page's schedules list, work rows and conversations), refreshing schedules on entry.
 */
export const NEXT_AGENT_OVERVIEW_JS = `
/** The routines the scheduler actually runs as this agent, including defaults for its box. */
function agentRoutines(agent, routines) {
  return (routines || []).filter(function (routine) { return routine.runnerId === agent.id; });
}

function overviewRoutineRow(routine) {
  var row = el("div", "row"), open = el("button", "open"), body = el("span", "body");
  var when = routine.nextRun ? t("ui.next.auto.next", { when: runWhen(routine.nextRun) }) : routine.paused || routine.ended ? "" : t("ui.next.auto.event");
  body.appendChild(el("div", "title", routine.name || routine.slug));
  body.appendChild(el("div", "why", [routine.described || routine.schedule || "", when].filter(Boolean).join(" · ")));
  var last = routine.lastResult, running = routine.running ? t("ui.next.auto.outcome.running") : "";
  if (running || last) {
    var outcome = last && last.result ? runOutcome({ outcome: last.result }) : "";
    body.appendChild(el("div", "why", running || [t("ui.next.auto.previous"), last.at ? runWhen(last.at) : "", outcome, last.text || last.reason].filter(Boolean).join(" · ")));
  }
  open.appendChild(body);
  // Its own row on the routines page, opened on its runs.
  open.addEventListener("click", function () { auto.open = autoKey(routine); auto.kind = routine.kind; auto.review = null; auto.runs = null; navigateView("auto"); });
  row.appendChild(open);
  // Its last run, opened here beside the conversation (next-run-ui.ts): what it did is one press from the agent it belongs to.
  if (last && typeof openRunPanel === "function") {
    var whole = el("button", "act", t("ui.next.run.openLast"));
    whole.addEventListener("click", function () {
      whole.disabled = true;
      getJson(runsPath(routine, 100)).then(function (got) {
        whole.disabled = false;
        // The run the row is about, by its id. Where the row names one and this read does not hold it, that is said: another
        // run is never opened in its place. Only a row from before results named their run opens the newest.
        var runs = (got.runs || []).filter(function (one) { return one.run && one.outcome !== "skipped"; });
        var run = last.run ? runs.filter(function (one) { return one.run === last.run; })[0] : runs[0];
        if (!run && last.run) { toast(t("ui.next.run.lost")); return; }
        if (run) openRunPanel(routine, run); else toast(t("ui.next.auto.noRuns"));
      }, function (error) { whole.disabled = false; failed(error); });
    });
    row.appendChild(whole);
  }
  row.appendChild(el("span", routine.paused ? "chip" : "chip-run", t(routine.paused ? "ui.next.auto.paused" : "ui.next.auto.on")));
  return row;
}

function overviewSection(title, rows, empty) {
  var box = el("section", "overview-part");
  box.appendChild(el("h2", "group", title + (rows.length ? " · " + rows.length : "")));
  if (!rows.length) box.appendChild(el("p", "why", empty));
  rows.forEach(function (row) { box.appendChild(row); });
  return box;
}

function agentOverviewBlock(agent) {
  var pane = el("div", "overview-pane");
  if (!screen2.overview || screen2.overview.agentId !== agent.id || screen2.overview.read !== auto.read) {
    var visit = screen2.overview = { agentId: agent.id, failed: false, read: ++auto.read };
    getJson("/api/schedules").then(function (got) {
      if (screen2.overview !== visit || auto.read !== visit.read) return;
      installAutomations(got);
      renderScreen();
    }, function () { if (screen2.overview === visit) { visit.failed = true; renderScreen(); } });
  }
  if (settings.routines) pane.appendChild(overviewSection(t("ui.next.overview.routines"), agentRoutines(agent, settings.routines).map(overviewRoutineRow), t("ui.next.overview.noRoutines")));
  else pane.appendChild(overviewSection(t("ui.next.overview.routines"), [], t(screen2.overview.failed ? "ui.app.could-not-read-the-automations" : "ui.next.auto.reading")));

  var work = taskRows().filter(function (row) { return row.assigneeId === agent.id && nextGroupOf(nextStateOf(row).key) !== "done"; });
  pane.appendChild(overviewSection(t("ui.next.overview.work"), work.slice(0, 8).map(function (row) { return workRow(row); }), t("ui.next.overview.noWork")));

  var talks = chat.topicsFor === agent.id ? (chat.conversations || []) : [];
  var sessions = talks.slice(0, 8).map(function (talk) {
    var row = el("div", "row"), open = el("button", "open"), body = el("span", "body");
    body.appendChild(el("div", "title", conversationLabel(talk.id)));
    if (talk.lastReply && talk.lastReply.text) body.appendChild(el("div", "why", String(talk.lastReply.text).replace(/\\s+/g, " ").slice(0, 120)));
    open.appendChild(body);
    // A timed task's conversation or a background run is a session of its own (INV-3300); a topic opens in the main conversation.
    open.addEventListener("click", function () { if (/^(routine|fork)\\//.test(talk.id)) openSession(agent.id, talk.id); else showConversation(agent.id, talk.id); });
    row.appendChild(open);
    var at = (talk.lastReply && talk.lastReply.at) || talk.lastAt;
    if (at) row.appendChild(el("span", "when", agoText(at)));
    return row;
  });
  pane.appendChild(overviewSection(t("ui.next.overview.sessions"), sessions, t("ui.next.overview.noSessions")));

  var runs = (chat.forks || []).length;
  if (runs) {
    var more = el("button", "act", t("ui.next.overview.background", { n: runs }));
    more.addEventListener("click", function () { screen2.tab = "worker"; renderScreen(); });
    pane.appendChild(more);
  }
  return pane;
}
`;
