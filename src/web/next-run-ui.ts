/**
 * One run, opened (INV-3256): a run of a timed task read as a person asks about it, top to bottom. What it is and when;
 * what came of it; what it produced; how it did it; and, at the foot, what can be done about it now.
 *
 * The same four parts in the same order are what a background task and a sub-agent will be drawn with too, so a person
 * learns one shape. It opens in the panel over the page: the list it was opened from, and the conversation, stay where they are.
 */
export const NEXT_RUN_CSS = `
.run-title { margin: 0 0 4px; font-size: 18px; line-height: 1.35; overflow-wrap: anywhere; }
.run-facts { overflow-wrap: anywhere; }
.run-facts { color: var(--muted); font-size: 12.5px; margin: 0 0 14px; }
.run-part { margin: 0 0 18px; }
.run-part > h2 { margin: 0 0 6px; }
.run-words { white-space: pre-wrap; overflow-wrap: anywhere; }
.run-body { margin: 6px 0 0; padding: 8px 10px; border-radius: 8px; background: var(--bg); white-space: pre-wrap; overflow-wrap: anywhere; font: inherit; font-size: 13px; }
.run-brief > summary { cursor: pointer; color: var(--muted); font-size: 12.5px; }
.run-steps { list-style: none; margin: 8px 0 0; padding: 0; border-left: 2px solid var(--border); }
.run-steps li { position: relative; padding: 5px 0 5px 14px; font-size: 13px; overflow-wrap: anywhere; }
.run-steps li::before { content: ""; position: absolute; left: -5px; top: 12px; width: 8px; height: 8px; border-radius: 50%; background: var(--border-strong); }
.run-steps li.said::before { background: var(--accent); }
.run-steps li.bad::before { background: var(--bad); }
.run-steps .detail { display: block; color: var(--muted); font-size: 12px; }
.run-steps .flag { margin-left: 8px; color: var(--bad); font-size: 12px; }
.run-steps time { float: right; margin-left: 10px; color: var(--soft); font-size: 11.5px; }
`;

export const NEXT_RUN_JS = `
/** The steps of a run as one line each, in order: what the agent said, and each call in the reader's words. */
function runProcessList(entries) {
  var list = el("ul", "run-steps");
  (entries || []).forEach(function (entry) {
    var tools = entry.kind === "tools" && Array.isArray(entry.tools) ? entry.tools : null;
    if (tools) tools.forEach(function (tool) {
      var line = el("li", tool.isError ? "bad" : ""), when = clock(tool.at || entry.at);
      if (when) line.appendChild(el("time", "", when));
      line.appendChild(el("span", "", (typeof forkDoingText === "function" && forkDoingText(tool.phrase)) || tool.name || ""));
      if (tool.isError) line.appendChild(el("span", "flag", t("ui.next.step.failed")));
      if (tool.detail) line.appendChild(el("span", "detail", clip(tool.detail, 200)));
      list.appendChild(line);
    });
    else if (entry.role === "assistant" && typeof entry.text === "string" && entry.text.trim()) {
      var said = el("li", "said"), at = clock(entry.messageAt || entry.at);
      if (at) said.appendChild(el("time", "", at));
      said.appendChild(el("span", "run-words", entry.text.trim()));
      list.appendChild(said);
    }
  });
  return list;
}

function runPart(title) { var part = el("section", "run-part"); part.appendChild(el("h2", "group", title)); return part; }

/** A run of a timed task, in the four parts. "got" is the process read; "result" what the results ledger holds of it. */
function routineRunView(routine, run, process, delivered) {
  var got = pageReadHas(process) ? process.value : null, result = pageReadHas(delivered) ? delivered.value : null;
  var box = el("div"), name = routine.name || routine.slug;
  box.appendChild(el("h1", "run-title", t("ui.next.run.of", { name: name })));
  var took = run.ms != null ? t("ui.next.auto.took", { s: Math.round(run.ms / 1000), tokens: (run.tokens || 0).toLocaleString() }) : "";
  var facts = [runWhen(run.at), runStartedBy(run), run.agentName || "", took];
  box.appendChild(el("p", "run-facts", facts.filter(Boolean).join(" · ")));

  var outcome = runPart(t("ui.next.run.result"));
  outcome.appendChild(el("div", "run-words", [runOutcome(run), run.outcome === "unreported" ? "" : run.reason, run.said].filter(Boolean).join(" · ")));
  if (run.check) outcome.appendChild(el("div", "why", t("ui.next.auto.check.run." + run.check, { said: run.checkSaid || "" })));
  box.appendChild(outcome);

  var made = runPart(t("ui.next.run.outputs")), any = false;
  (run.receipts || []).forEach(function (item) {
    any = true;
    made.appendChild(el("div", "why", [t("ui.next.auto.receipt." + item.kind), item.destination, item.action, item.status, item.detail].filter(Boolean).join(" · ")));
  });
  if (result) {
    any = true;
    made.appendChild(el("div", "", runDeliveryWords(result)));
    if (result.text) { var body = el("pre", "run-body", result.text); if (body.dataset) body.dataset.runDelivered = "1"; made.appendChild(body); }
  }
  // "It produced nothing" is said only of a read that came back: while it is read, or when it failed, that is what is said.
  var unread = pageReadNote(delivered);
  if (unread) made.appendChild(unread); else if (!any) made.appendChild(el("div", "why", t("ui.next.run.noOutputs")));
  box.appendChild(made);

  var how = runPart(t("ui.next.run.how"));
  // What an earlier read brought stays on show while it is read again; what is said of a read that has not come back is said
  // beside it. That there is no record, or no step, is said only of a read that did come back.
  var settled = pageReadSettled(process), pending = pageReadNote(process);
  if (pending) how.appendChild(pending);
  if (got && got.elsewhere) how.appendChild(el("div", "why", t("ui.next.run.elsewhere")));
  else if (got && got.coverage === "none") { if (settled) how.appendChild(el("div", "why", t("ui.next.run.none"))); }
  else if (got) {
    if (got.coverage === "partial") how.appendChild(el("div", "why", t("ui.next.run.partial")));
    if (got.inferred) how.appendChild(el("div", "why", t("ui.next.run.inferred")));
    if (got.brief) {
      var brief = el("details", "run-brief");
      brief.appendChild(el("summary", "", t("ui.next.run.brief")));
      brief.appendChild(el("pre", "run-body", got.brief));
      brief.open = !!panel.run.briefOpen;
      brief.addEventListener("toggle", function () { if (panel.run) panel.run.briefOpen = brief.open; });
      how.appendChild(brief);
    }
    var steps = runProcessList(got.entries);
    if (steps.childNodes.length) how.appendChild(steps); else if (settled) how.appendChild(el("div", "why", t("ui.next.run.noSteps")));
  }
  if (panel.run && panel.run.lost) how.appendChild(el("div", "why", t("ui.next.run.lost")));
  box.appendChild(how);

  // What can be done about it now, by how it ended, each with a line saying what it does.
  var ways = routineRunWays(routine, run);
  if (ways.length) {
    var foot = el("div", "foot"), acts = el("div", "acts");
    ways.forEach(function (way) {
      var button = el("button", way.first ? "act-primary" : "act", t("ui.next.run.do." + way.key, { name: run.agentName || "" }));
      button.addEventListener("click", function () { button.disabled = true; way.go(function () { button.disabled = false; }); });
      acts.appendChild(button);
    });
    foot.appendChild(acts);
    ways.forEach(function (way) { foot.appendChild(el("div", "why", t("ui.next.run.does." + way.key, { name: run.agentName || "" }))); });
    box.appendChild(foot);
  }
  return box;
}

/** The actions a run offers now: none to a viewer or while it runs; to run again always; and for a run that went wrong, to ask its agent or to pause the routine. */
function routineRunWays(routine, run) {
  if (!canDriveAgents() || nextRunKind(run.outcome) === "running" || routine.pastOnly) return [];
  var post = function (path, body, said) { return function (undo) {
    postJson(path, body).then(function () { toast(t(said)); closePanel(); auto.runs = null; reloadAuto(); }, function (error) { undo(); failed(error); });
  }; };
  var where = { slug: routine.slug, boxId: routine.boxId }, kind = nextRunKind(run.outcome), wrong = kind === "wrong", ways = [];
  if (kind === "recorded") ways.push({ key: "normal", first: true, go: post("/api/schedules/mode", { slug: routine.slug, boxId: routine.boxId, mode: "auto" }, "ui.next.auto.mode.nowRunning") });
  ways.push({ key: "again", first: wrong, go: post("/api/schedules/run", where, "ui.next.auto.started") });
  if (wrong && run.agentId) ways.push({ key: "ask", go: function (undo) {
    // The person's own question, drafted where they type and sent by them; the run stays open beside the conversation where there is room.
    showConversation(run.agentId, "main", true);
    var key = JSON.stringify([run.agentId, "main"]);
    if (!chatDraft(key)) setChatDraft(key, t("ui.next.run.askDraft", { name: routine.name || routine.slug, when: runWhen(run.at) }));
    setTimeout(function () {
      var input = $("composer-text"); if (chatTarget() === key && input && input.focus) input.focus();
      undo();
    }, 0);
  } });
  if (wrong && !routine.paused) ways.push({ key: "pause", go: post("/api/schedules/pause", where, "ui.next.run.paused") });
  return ways;
}

function renderRunPanel() {
  var open = panel.run;
  if (!open) return;
  $("panel-chip").className = "chip"; $("panel-chip").textContent = runOutcome(open.run);
  $("panel-who").textContent = [open.run.agentName || "", agoText(open.run.at)].filter(Boolean).join(" · ");
  $("panel-inner").replaceChildren(routineRunView(open.routine, open.run, open.process, open.delivered));
}

/** Reads what the open run did and what the results ledger holds of it: each its own read, each said as it stands. */
function readRunPanel(open) {
  var routine = open.routine, still = function () { return panel.run === open; };
  var query = "slug=" + encodeURIComponent(routine.slug) + "&boxId=" + encodeURIComponent(routine.boxId || "") + "&run=" + encodeURIComponent(open.run.run);
  pageRead(open, "process", function () { return getJson("/api/schedules/runs/process?" + query); }, still, renderRunPanel);
  pageRead(open, "delivered", function () { return getJson("/api/schedules/results?" + query + "&limit=1").then(function (got) { return (got.results || [])[0] || null; }); }, still, renderRunPanel);
}

/**
 * A run opened while it was going is followed to its end: its row is read again by its id until it is no longer running,
 * and then what it did and produced are read once more. The panel shows the run as the record has it, not as it was when opened.
 */
function followRunPanel(open) {
  if (nextRunKind(open.run.outcome) !== "running") return;
  setTimeout(function () {
    if (panel.run !== open) return;
    getJson(runsPath(open.routine, 100)).then(function (got) {
      if (panel.run !== open) return;
      var now = (got.runs || []).filter(function (one) { return one.run === open.run.run; })[0];
      // Its row is no longer among the routine's recent runs: said, and not asked for again every three seconds for ever.
      if (!now) { open.lost = true; renderRunPanel(); return; }
      open.run = now;
      if (nextRunKind(now.outcome) !== "running") readRunPanel(open); else followRunPanel(open);
      renderRunPanel();
    }, function () { if (panel.run === open) followRunPanel(open); });
  }, 3000);
}

/** Opens one run of a timed task in the panel. */
function openRunPanel(routine, run) {
  if (panel.taskId) closePanel();
  var open = panel.run = { routine: routine, run: run, process: null, delivered: null, briefOpen: false };
  document.body.dataset.panel = "run";
  $("panel").hidden = false; $("scrim").hidden = false;
  readRunPanel(open); renderRunPanel(); followRunPanel(open);
}
`;
