/**
 * What is bound to the open agent, beside its conversation (INV-3243): its timed tasks, its work, its conversations.
 *
 * These were only on the pages at the foot of the sidebar, where every agent's are listed together: a person looking at
 * one agent could not see what it runs by itself or when it last ran. This is the panel's first tab and reads what the page
 * already holds (the schedules list the Automation page reads, the work rows, the open agent's conversations), so it asks
 * the server for nothing of its own beyond that list.
 */
export const NEXT_AGENT_OVERVIEW_JS = `
/** The routines an agent runs: named by its name in the routine's file, or by its id. */
function agentRoutines(agent, routines) {
  return (routines || []).filter(function (routine) { return !!routine.agent && (routine.agent === agent.name || routine.agent === agent.id); });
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
      getJson(runsPath(routine)).then(function (got) {
        whole.disabled = false;
        var run = (got.runs || []).filter(function (one) { return one.run && one.outcome !== "skipped"; })[0];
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
  if (!settings.routines && !screen2.routinesAsked) {
    // The same list, kept where the routines page keeps it, so opening that page afterwards reads nothing again.
    screen2.routinesAsked = true;
    getJson("/api/schedules").then(function (got) {
      screen2.routinesAsked = false;
      auto.home = got.defaultBox; auto.places = got.boxes; settings.routines = got.schedules || []; settings.runnerAgents = got.runnerAgents || [];
      renderScreen();
    }, function () { screen2.routinesAsked = false; screen2.routinesFailed = true; renderScreen(); });
  }
  if (settings.routines) pane.appendChild(overviewSection(t("ui.next.overview.routines"), agentRoutines(agent, settings.routines).map(overviewRoutineRow), t("ui.next.overview.noRoutines")));
  else pane.appendChild(overviewSection(t("ui.next.overview.routines"), [], t(screen2.routinesFailed ? "ui.app.could-not-read-the-automations" : "ui.next.auto.reading")));

  var work = taskRows().filter(function (row) { return row.assigneeId === agent.id && nextGroupOf(nextStateOf(row).key) !== "done"; });
  pane.appendChild(overviewSection(t("ui.next.overview.work"), work.slice(0, 8).map(function (row) { return workRow(row); }), t("ui.next.overview.noWork")));

  var talks = chat.topicsFor === agent.id ? (chat.conversations || []) : [];
  var sessions = talks.slice(0, 8).map(function (talk) {
    var row = el("div", "row"), open = el("button", "open"), body = el("span", "body");
    body.appendChild(el("div", "title", conversationLabel(talk.id)));
    if (talk.lastReply && talk.lastReply.text) body.appendChild(el("div", "why", String(talk.lastReply.text).replace(/\\s+/g, " ").slice(0, 120)));
    open.appendChild(body);
    open.addEventListener("click", function () { showConversation(agent.id, talk.id); });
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
