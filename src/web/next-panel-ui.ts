/**
 * The work panel, overview level (INV-1825, docs/99 §6): what is asked of the person, the result,
 * how far it is, and what happened — in that order, because that is the order a person needs them.
 *
 * The record itself is the diagnostics tab (next-diagnostics-ui.ts), one explicit click away.
 */
export const NEXT_PANEL_JS = `
var panel = { asked: 0, taskId: "", task: null, steps: [], total: 0, lastAt: "", processOpen: false, snapshot: "", coverage: "" };

function section(title) { var box = el("section"); box.appendChild(el("h2", "group", title)); return box; }
function duration(ms) {
  var minutes = Math.round(ms / 60000);
  return minutes >= 60 ? t("ui.next.panel.hours", { n: Math.round(minutes / 6) / 10 }) : t("ui.next.panel.minutes", { n: minutes });
}
function bytes(size) { return size >= 1048576 ? (size / 1048576).toFixed(1) + " MB" : size >= 1024 ? Math.round(size / 1024) + " KB" : size + " B"; }
function clock(iso) { var at = new Date(iso || ""); return isNaN(at.getTime()) ? "" : at.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }); }

/** Changes one piece of work, named by the caller: the work a button was drawn for, not whichever the panel shows when the request goes out (INV-2840). */
function updateTask(taskId, change, done) {
  postJson("/api/tasks/update", Object.assign({ id: taskId }, change)).then(function () { toast(done); loadPanel(); readAgain(["attention", "state"], taskId); }, function (error) {
    if (change.status === "done") { toast(t("ui.next.panel.markDoneFailed")); loadPanel(); }
    else failed(error);
  });
}

function modelAuthBlock(task) {
  if (task.reading?.blocker?.kind !== "model_auth_rejected" || nextStateOf(task).key !== "stuck") return null;
  var admin = canOperateInstallation(), box = el("div", "needbox");
  box.appendChild(el("b", "", t("ui.wr.blocker.model_auth_rejected")));
  box.appendChild(el("div", "", t(admin ? "ui.next.panel.modelAuthAdmin" : "ui.next.panel.modelAuthMember")));
  if (admin) {
    var acts = el("div", "acts"), button = el("button", "act-primary", t("ui.next.composer.modelSettings"));
    button.addEventListener("click", function () { if (canOperateInstallation()) { closePanel(); openSettingsPane("model"); } });
    acts.appendChild(button); box.appendChild(acts);
  }
  return box;
}

/**
 * The button that picks a paused request up again, for the row of the work's other decisions (the foot): one place to
 * decide, not two. Whether this person can is the server's answer (reading.resumable, INV-2853): the page keeps no rule of its own for it.
 */
function resumeGoalButton(task) {
  if (!task.reading?.resumable) return null;
  var button = el("button", "act-primary", t("ui.next.act.resumeTask"));
  button.addEventListener("click", function () {
    button.disabled = true;
    postJson("/api/tasks/resume-answer", { taskId: task.id }).then(function () {
      closePanel(); showConversation(task.assigneeId, task.conversation || "main"); readAgain(["attention", "state"], task.id);
    }, function (error) { button.disabled = false; failed(error); });
  });
  return button;
}

/** What the person is asked on this work, with the buttons that answer it. */
function needBlock(task) {
  var stage = task.stage || "", box = el("div", "needbox"), acts = el("div", "acts"), last = (task.history || [])[task.history.length - 1] || {};
  (task.needsApprovals || []).forEach(function (approval) {
    var line = el("div", "", approval.description), row = el("div", "acts");
    var approve = el("button", "act-primary", t("ui.next.act.approve")), deny = el("button", "act", t("ui.next.act.deny"));
    approve.addEventListener("click", function () {
      postJson("/api/approve", { id: approval.id, scope: "once" }).then(function () { toast(t("ui.next.done.approved")); loadPanel(); readAgain(["cards", "attention", "state"], task.id); }, failed);
    });
    deny.addEventListener("click", function () { postJson("/api/deny", { id: approval.id }).then(function () { toast(t("ui.next.done.denied")); loadPanel(); readAgain(["cards", "attention", "state"], task.id); }, failed); });
    row.appendChild(approve); row.appendChild(deny); box.appendChild(line); box.appendChild(row);
  });
  if (task.reading && task.reading.phase === "proposal") {
    box.appendChild(el("div", "", t("ui.next.panel.proposal", { name: agentName(task.proposedBy || task.requester) })));
    var commit = el("button", "act-primary", t("ui.next.act.commit")), dismiss = el("button", "act", t("ui.next.act.dismiss"));
    commit.addEventListener("click", function () { postJson("/api/tasks/commit", { id: task.id }).then(function () { toast(t("ui.next.done.committed")); loadPanel(); readAgain(["attention", "state"], task.id); }, failed); });
    dismiss.addEventListener("click", function () { updateTask(task.id, { status: "dropped", note: t("ui.next.note.dismissed") }, t("ui.next.done.dismissed")); });
    acts.appendChild(commit); acts.appendChild(dismiss);
  } else if (stage === "person/review") {
    box.appendChild(el("div", "", task.ask ? task.ask.title : t("ui.next.panel.review")));
    if (task.ask && (task.ask.said || []).length) box.appendChild(askBlock(task.ask));
    signOffLines(task).forEach(function (line) { box.appendChild(line); });
    box.appendChild(el("div", "why", t("ui.next.chat.reviewHint", { name: agentName(task.assigneeId) })));
    var accept = el("button", "act-primary", t("ui.next.act.accept")), changes = el("button", "act", t("ui.next.act.changes"));
    accept.addEventListener("click", function () { updateTask(task.id, { status: "done" }, t("ui.next.done.accepted")); });
    // Asking for changes opens a box for them; that it is open is held in the store, so a redraw keeps it and what is typed (04-F5).
    var changesForm = function () {
      var input = el("textarea"), send = el("button", "act-primary", t("ui.next.act.send"));
      store.ui.forms["changes:" + task.id] = true;
      input.placeholder = t("ui.next.panel.changesPlaceholder"); input.dataset.editKey = "panel:" + task.id + ":changes";
      send.addEventListener("click", function () {
        if (!input.value.trim()) return;
        delete store.ui.forms["changes:" + task.id];
        updateTask(task.id, { status: "doing", note: input.value.trim() }, t("ui.next.done.sent", { name: agentName(task.assigneeId) }));
      });
      acts.replaceChildren(send); box.insertBefore(input, acts);
      return input;
    };
    changes.addEventListener("click", function () { changesForm().focus(); });
    if (task.mayAccept !== false) acts.appendChild(accept); // only for whom the press would be taken (INV-2941)
    acts.appendChild(changes);
    if (store.ui.forms["changes:" + task.id]) { if (acts.childNodes.length) box.appendChild(acts); changesForm(); return box; }
  } else if (task.reading?.blocker?.kind === "handoff" && (!task.reading.pausedReason || task.reading.pausedReason === "needs_person") && !nextNeedOf(task)) {
    box.appendChild(el("div", "", t("ui.wr.blocker.handoff")));
    if (task.assigneeId) {
      var back = el("button", "act-primary", t("ui.next.act.openChat"));
      back.addEventListener("click", function () { showConversation(task.assigneeId, task.conversation || "main", true); });
      acts.appendChild(back);
    }
  } else if (nextNeedOf(task)) {
    // The agent's request and its buttons, drawn by the same code as the card in the conversation (next-need-ui.ts).
    if (task.ask) box.appendChild(el("b", "", task.ask.title));
    needInto(box, task, true);
  } else if (typeof goalPauseOf === "function" && goalPauseOf(task) && MSG["ui.tf.pause." + goalPauseOf(task)]) {
    // Why it stopped, in the page's words, and how it goes on (INV-3242): the note the host keeps reads "paused: continuations".
    box.appendChild(el("div", "", t("ui.tf.pause." + goalPauseOf(task))));
    box.appendChild(el("div", "why", t(task.reading?.resumable ? "ui.next.panel.pausedResume" : "ui.next.panel.pausedHow")));
  } else if ((stage === "person/answer" || stage === "person/blocked") && last.note) {
    // Why the work is held, from what the host says of its authority (held, mandate.ts), not from how its newest note begins.
    var note = last.note;
    if (task.held) {
      note = t("ui.next.panel.mandateStale") + " " + task.held.map(function (reason) {
        var key = "ui.next.panel.mandateStale." + reason;
        return MSG[key] ? t(key) : "";
      }).filter(Boolean).join(" ");
    }
    box.appendChild(el("div", "", note));
  }
  if (acts.childNodes.length) box.appendChild(acts);
  return box.childNodes.length ? box : null;
}

/** Who writes a note to keep the books rather than to say what was done (task-board-record.ts lastReport). */
var HOST_NOTES = { aging: 1, "audit-guard": 1, "review-guard": 1, restart: 1, host: 1, channel: 1 };
/** Read the original request with its recorded answer. These controls never become live again. */
function decisionRecord(task) {
  var wait = task.wait, answer = wait && wait.answer;
  if (!answer || wait.for !== "blocked") return null;
  var box = el("details", "needbox");
  box.appendChild(el("summary", "", t("ui.next.plan.record")));
  box.appendChild(el("div", "why", agoText(wait.at)));
  box.appendChild(el("p", "", wait.note || task.title));
  if (wait.options && wait.options.length) box.appendChild(el("p", "why", wait.options.join(" / ")));
  box.appendChild(el("div", "why", agoText(answer.at)));
  box.appendChild(el("p", "", answer.text || t("ui.next.receipt." + answer.what, { title: task.title })));
  return box;
}

function resultBlock(task) {
  // One entry per file, opened in place; an evidence line about one of them is under it, any other is text (INV-2740).
  var box = section(t("ui.next.panel.result")), shown = deliveredInto(box, task, task.reading && task.reading.evidence, "panel"), files = shown.files, evidence = shown.evidence;
  // What the agents said about the work, in the order they said it: for work with no file this is the result (INV-2379). A
  // person's words are theirs, in the conversation and on the answered line above, not "asked" here; the request on show
  // above is not said again under it as the note it was written in.
  var asked = task.ask && task.ask.title, said = (task.history || []).filter(function (change, index) {
    if (!change.note || HOST_NOTES[change.by] || (index === 0 && change.at === task.createdAt) || agentName(change.by) === change.by) return false;
    return !(asked && change.by === task.assigneeId && change.note.indexOf(asked) >= 0);
  }).slice(-3);
  var drawn = 0;
  said.forEach(function (change) {
    // The newest report comes read into its parts when it was written as a delivery; here every part is shown.
    var report = task.report && task.report.at === change.at && task.report.by === change.by ? task.report : { note: change.note };
    if (!report.parts && !report.note) return; // all of it was the request to the person, which stands above
    box.appendChild(el("div", "why", agentName(change.by) + " · " + agoText(change.at)));
    box.appendChild(reportBlock(report, REPORT_ORDER)); drawn++;
  });
  if (files.length === 0 && evidence.length === 0 && drawn === 0) {
    if (task.ask) return null; // all that was said is the request above: a heading over nothing read as a missing result
    box.appendChild(el("p", "why", t("ui.next.panel.noResult")));
  }
  return box;
}

var SOURCE_KEY = { "agent-reported": "agent", "host-observed": "host", "independent-verifier": "verifier" };

function progressBlock(task) {
  var sources = ((task.progress && task.progress.sources) || []).filter(function (row) { return !row.stale; });
  var pursuit = task.pursuit;
  if (sources.length === 0 && !pursuit) return null;
  var box = section(t("ui.next.panel.progress")), counts = el("div", "tallies");
  function count(value, label, source) {
    if (typeof value !== "number") return;
    var cell = el("div", "tally");
    cell.appendChild(el("b", "", value)); cell.appendChild(el("span", "", t("ui.next.count." + label)));
    cell.appendChild(el("small", "", t("ui.next.source." + (SOURCE_KEY[source] || "agent"))));
    counts.appendChild(cell);
  }
  var main = sources.filter(function (row) { return row.source !== "independent-verifier"; })[0];
  if (main) {
    var stage = processText(main.stage), unit = processText(main.unit);
    var tally = typeof main.total === "number" ? main.processed + " / " + main.total + (unit ? " " + unit : "") : "";
    box.appendChild(el("div", "why", [stage, tally].filter(Boolean).join(" · ")));
    count(main.processed, "processed", main.source); count(main.succeeded, "succeeded", main.source);
    if (main.failed) count(main.failed, "failed", main.source);
    if (main.unknown) count(main.unknown, "unknown", main.source);
  }
  var verifier = sources.filter(function (row) { return row.source === "independent-verifier"; })[0];
  if (verifier) count(verifier.verified, "verified", verifier.source);
  if (counts.childNodes.length) box.appendChild(counts);
  if (pursuit) {
    var budget = el("div", "budget");
    // Past its limit the pair of numbers contradicts itself ("slice 3572 of at most 31"): the limit is what there is to say (INV-3242).
    var slice = pursuit.spent.continuations + 1, most = pursuit.limits.continuations + 1;
    budget.appendChild(el("span", "", slice > most ? t("ui.next.panel.sliceOver", { max: most }) : t("ui.next.panel.slice", { n: slice, max: most })));
    budget.appendChild(el("span", "", t("ui.next.panel.active", { used: duration(pursuit.spent.activeMs), max: duration(pursuit.limits.activeMs) })));
    box.appendChild(budget);
  }
  return box;
}

function processText(value) {
  return typeof value === "string" && value !== "[object Object]" ? value : "";
}

/** One step in words (INV-2742, docs/121 §7): the phrase for what it did; the raw command is the diagnostics tab's. */
function stepWords(step, intact) {
  if (step.metadataUpdate && (step.outcome === "failed" || step.outcome === "refused"))
    return t("ui.next.step.metadataFailed") + " " + t(intact ? "ui.next.step.metadataDeliveryIntact" : "ui.next.step.metadataRetry");
  return processText(step.phrase && (step.phrase["{{@locale}}"] || step.phrase.en)) || processText(step.name);
}

/** Steps that read the same in a row are one line with a count; what the agent said before a step starts a line and is its text. */
function processLines(steps, intact) {
  var lines = [];
  steps.forEach(function (step) {
    var words = stepWords(step, intact), said = processText(step.said), last = lines[lines.length - 1];
    if (last && !said && last.words === words && last.agentId === step.agentId) { last.steps.push(step); return; }
    lines.push({ words: words, said: said, agentId: step.agentId, steps: [step] });
  });
  return lines;
}

/** Collapsed to "12 steps · 4 min"; opened, what was done in words. Stays open across redraws once the person opens it. */
function processBlock(task) {
  if (panel.steps.length === 0) return null; // nothing ran on record: no heading over an empty space
  var box = section(t("ui.next.panel.process")), list = el("ul", "steps"), fold = el("details", "process");
  var hasFiles = (task.deliverables || []).length > 0, submitted = task.delivery && task.delivery.submitted;
  if (hasFiles || submitted) box.appendChild(el("p", "why", t(hasFiles ? "ui.next.step.filesDelivered" : "ui.next.step.resultSubmitted")));
  var total = Math.max(panel.total, panel.steps.length), took = Date.parse(panel.lastAt || "") - Date.parse(panel.steps[0].startedAt || "");
  var summary = t(total === 1 ? "ui.next.panel.processOne" : "ui.next.panel.processSteps", { n: total });
  fold.appendChild(el("summary", "", took >= 60000 ? summary + " · " + duration(took) : summary));
  var lines = processLines(panel.steps, hasFiles || submitted), shown = lines.slice(-12), hidden = total;
  shown.forEach(function (group) {
    var line = el("li"), step = group.steps[group.steps.length - 1];
    var odd = group.steps.filter(function (s) { return s.outcome === "failed" || s.outcome === "refused"; })[0] || step;
    hidden -= group.steps.length;
    line.title = group.words;
    line.appendChild(el("b", "", agentName(group.agentId)));
    line.appendChild(el("span", "what", (group.said || group.words).split(DELIVERED_WORK + "/").join(""))); // paths as the files are shown
    if (group.steps.length > 1) line.appendChild(el("span", "flag", t("ui.next.step.times", { n: group.steps.length })));
    if (odd.outcome !== "succeeded" && MSG["ui.next.step." + odd.outcome] && !odd.metadataUpdate)
      line.appendChild(el("span", "flag" + (odd.outcome === "failed" || odd.outcome === "refused" ? " bad" : ""), t("ui.next.step." + odd.outcome)));
    line.appendChild(el("time", "", clock(step.endedAt || step.startedAt)));
    list.appendChild(line);
  });
  fold.appendChild(list);
  if (hidden > 0) fold.appendChild(el("p", "why", t("ui.next.more", { n: hidden })));
  fold.open = panel.processOpen;
  fold.addEventListener("toggle", function () { panel.processOpen = fold.open; });
  box.appendChild(fold);
  return box;
}

/**
 * The panel's foot: what a person can decide about the work, as buttons that say what they lead to, and a line saying it;
 * then the links. Stopping is in the "…" menu and says first what it cuts off. Counting it as done
 * is the person's word that it is finished (INV-2189): it replaced a status picker nobody knew why they would use.
 */
function stopBlock(task) {
  var foot = el("div", "foot"), acts = el("div", "acts"), links = el("div", "foot-links");
  if (task.assigneeId && (!task.conversation || task.conversation === "main")) { // another conversation is linked from the line that says where it was asked
    var chat = el("a", "", t("ui.next.act.openChat"));
    chat.href = "/?agent=" + encodeURIComponent(task.assigneeId);
    // In place, not a new page: the conversation is shown and, where the panel stands beside it, the panel stays.
    chat.addEventListener("click", function (event) { if (event && event.preventDefault) event.preventDefault(); showConversation(task.assigneeId, task.conversation || "main", true); });
    links.appendChild(chat);
  }
  if (task.status === "done" || task.status === "dropped") { foot.appendChild(links); return foot; }
  var needsRequester = next.unread.some(function (item) { return item.ref === task.id && item.requesterSignInRequired; });
  var resume = resumeGoalButton(task);
  if (resume) acts.appendChild(resume);
  // Work being done right now is not counted as done over its agent's head (INV-3282): what it delivers ends it as the
  // turn ends, and what a person can decide meanwhile is to stop it.
  var working = task.stage === "working";
  if (!needsRequester) {
    if (task.status !== "review" && !working) { // a delivered result is confirmed on its own card
      var done = el("button", "act", t("ui.next.act.markDone"));
      done.addEventListener("click", function () { updateTask(task.id, { status: "done" }, t("ui.next.done.markedDone")); });
      acts.appendChild(done);
    }
    // Put off: nobody is reminded of it until then. Said back with the day, and undone from the same place. Where the
    // request above already offers it, once is enough.
    var later = Date.parse(task.snoozeUntil || "") > Date.now(), asked = !later && !!nextNeedOf(task);
    var snooze = el("button", "act", later ? t("ui.next.act.unsnooze", { when: new Date(task.snoozeUntil).toLocaleDateString() }) : t("ui.next.act.snooze"));
    // The days to put it off to open in place of the button; held in the store, so a redraw keeps them open (04-F5).
    var laterPick = function () {
      var pick = el("span", "acts");
      store.ui.forms["later:" + task.id] = true;
      nextLaterTimes(new Date()).forEach(function (time) {
        var day = el("button", "act", t("ui.next.later." + time.key));
        day.addEventListener("click", function () { delete store.ui.forms["later:" + task.id]; updateTask(task.id, { snoozeUntil: time.at }, t("ui.next.done.snoozed", { when: new Date(time.at).toLocaleDateString() })); });
        pick.appendChild(day);
      });
      return pick;
    };
    snooze.addEventListener("click", function () {
      if (later) { updateTask(task.id, { snoozeUntil: "" }, t("ui.next.done.unsnoozed")); return; }
      snooze.replaceWith(laterPick());
    });
    if (!asked) acts.appendChild(!later && store.ui.forms["later:" + task.id] ? laterPick() : snooze);
  } else {
    foot.appendChild(el("div", "why", t("ui.next.inbox.requesterSignIn")));
  }
  // The host's own record is stopped by an admin and nobody else (the server refuses the rest): say who, not a dead button.
  if (task.requester === "host" && !canOperateInstallation()) {
    [acts, el("div", "why", t("ui.next.panel.stopAdminOnly")), links].forEach(function (part) { foot.appendChild(part); });
    return foot;
  }
  // Stop is in the "…" menu, and says what it cuts off before it does (next-stop-work-ui.ts, INV-2741).
  var mayStop = mayStopWork(task);
  if (mayStop) acts.appendChild(stopWorkMenu(task, acts));
  if (mayStop) stopWorkHeld(task, acts); // a confirmation the person has open is drawn again, not closed (04-F5)
  foot.appendChild(acts);
  if (resume) foot.appendChild(el("div", "why", t("ui.next.panel.resumeTask")));
  if (!needsRequester) foot.appendChild(el("div", "why", t(working ? "ui.next.panel.footHintWorking" : "ui.next.panel.footHint", { name: agentName(task.assigneeId) })));
  if (!mayStop && canDriveAgents()) foot.appendChild(el("div", "why", t("ui.next.stopWork.notYours")));
  foot.appendChild(links);
  return foot;
}

/** Who handed this work to whom, where that is more than "a person asked an agent": one agent to another, or somebody named to accept it. */
function handoffLine(task) {
  var parts = [];
  if (task.requester && next.agents[task.requester] && task.assigneeId && task.requester !== task.assigneeId)
    parts.push(t("ui.next.panel.handoff", { from: agentName(task.requester), to: agentName(task.assigneeId) }));
  if (task.reviewerId && task.reviewerId !== task.assigneeId)
    parts.push(t("ui.next.panel.handoffReview", { to: agentName(task.assigneeId), reviewer: next.agents[task.reviewerId] ? agentName(task.reviewerId) : t("ui.next.panel.handoffPerson") }));
  return parts.join(" ");
}

/**
 * Every step with what it was given and what it answered, the usage, the identifiers, the export, and the two settings a
 * person rarely moves: under the work itself, one unfold away, where a separate tab was (INV-3256).
 */
function technicalBlock(task) {
  var fold = el("details", "fold"), body = el("div");
  fold.appendChild(el("summary", "", t("ui.next.panel.technical")));
  renderDiagnostics(body, task);
  var adjust = adjustBlock(task);
  if (adjust) body.appendChild(adjust);
  body.appendChild(gateBlock(task));
  fold.appendChild(body);
  return fold;
}

/** The panel drawn after a press in it is over, unless that press closed it. */
function redrawPanel() { if (panel.task) renderPanel(); }
function renderPanel() {
  var task = panel.task, inner = $("panel-inner"), state = nextStateOf(task);
  if (inner.dataset.task === task.id && typeof pressHolds === "function" && pressHolds(redrawPanel, inner)) return;
  $("panel-chip").className = "chip " + state.tone; $("panel-chip").textContent = t("ui.next.state." + state.key);
  // The agent's name with the time of its own last move: the newest change may be the person's, and was read as the agent's (INV-2379).
  var moved = (task.history || []).filter(function (change) { return change.by === task.assigneeId; }).pop();
  $("panel-who").textContent = agentName(task.assigneeId) + " · " + agoText(moved ? moved.at : task.updatedAt);
  // What the person typed in this work's panel, and which folds were open, are kept across the redraw (04-F5); never carried to another work's panel.
  var kept = inner.dataset.task === task.id ? keepEdits(inner) : null;
  inner.dataset.task = task.id;
  inner.replaceChildren();
  inner.appendChild(el("h3", "", task.title));
  var from = el("p", "why", originOf(task));
  if (task.assigneeId && task.conversation && task.conversation !== "main") {
    var there = el("button", "elsewhere", t("ui.next.panel.where", { where: conversationLabel(task.conversation) }));
    there.addEventListener("click", function () { showConversation(task.assigneeId, task.conversation); });
    nameConversation(task.assigneeId, task.conversation, function () { there.textContent = t("ui.next.panel.where", { where: conversationLabel(task.conversation) }); }); // the label alone: a redraw would drop a note being typed
    from.appendChild(document.createTextNode(" · ")); from.appendChild(there);
  }
  inner.appendChild(from);
  var handed = handoffLine(task);
  if (handed) inner.appendChild(el("p", "why", handed));
  if (task.description && task.description !== task.title) {
    // The request as it was written, links and lists intact; a long one is folded so the result is not pushed off the screen.
    var asked = panelRequest(task.description, task.title);
    if (task.description.length > 600) { var fold = el("details", "fold"); fold.appendChild(el("summary", "", t("ui.next.panel.askedFold"))); fold.appendChild(asked); inner.appendChild(fold); }
    else inner.appendChild(asked);
  }
  [modelAuthBlock(task), needBlock(task), decisionRecord(task), resultBlock(task), progressBlock(task), forksBlock(task), processBlock(task),
    dependsBlock(task), technicalBlock(task), stopBlock(task)].forEach(function (block) { if (block) inner.appendChild(block); });
  restoreEdits(inner, kept);
}

/**
 * Reads the work the panel shows. An answer is installed only if it is the newest read asked for that work (INV-2853):
 * an older read of the same work, answered last, would put it back as it was before the person acted on it.
 */
function loadPanel() {
  var id = panel.taskId;
  if (!id) return;
  var asked = ++panel.asked, current = function () { return panel.taskId === id && panel.asked === asked; };
  return getJson("/api/tasks/item?task=" + encodeURIComponent(id)).then(function (got) {
    if (!current()) return;
    panel.task = got.task;
    if (!panel.adjustSlot || !panel.adjustSlot.waiting.length) panel.adjusted = null; // read with no save on its way: the work is as read
    renderPanel();
    var preview = panel.pendingPreview;
    panel.pendingPreview = null;
    if (preview && preview.isConnected) {
      var inner = $("panel-inner");
      inner.tabIndex = -1;
      inner.focus({ preventScroll: true });
      preview.scrollIntoView({ block: "start" });
    }
    // The process is a second read: the panel is already useful without it, and a viewer may not have it.
    return getJson("/api/tasks/execution?task=" + encodeURIComponent(id) + "&limit=200").then(function (page) {
      if (!current()) return;
      panel.steps = (page.steps || []).filter(function (step) { return step.kind === "tool"; });
      var latest = (page.activity && page.activity.latest) || panel.steps[panel.steps.length - 1] || {};
      panel.total = (page.total || 0) - (page.steps || []).length + panel.steps.length; // tool steps: upkeep rows are not steps
      panel.lastAt = latest.endedAt || latest.startedAt || ""; panel.snapshot = page.snapshot || ""; panel.coverage = page.coverage || "";
      renderPanel();
    }, function () {});
  }, failed);
}

function openPanel(taskId, preview) {
  if (typeof orgEditor !== "undefined" && orgEditor) return leaveForApp({ task: taskId });
  if (typeof closeFocusNeed === "function" && typeof need !== "undefined" && need.focusOpen) closeFocusNeed();
  panel.snapshot = ""; panel.coverage = "";
  panel.refresh = null; panel.taskId = taskId; panel.task = null; panel.steps = []; panel.total = 0; panel.lastAt = ""; panel.processOpen = false; diag.open = ""; diag.detail = null;
  $("panel-inner").replaceChildren(); $("panel-chip").textContent = ""; $("panel-who").textContent = "";
  $("member").inert = true;
  $("panel").inert = false;
  $("panel").hidden = false; $("scrim").hidden = false;
  panel.pendingPreview = preview;
  loadPanel();
}
/** The panel is closed: the forms the person had open in it close with it. */
function closePanel() {
  var id = panel.taskId;
  Object.keys(store.ui.forms).forEach(function (key) { if (key.slice(key.indexOf(":") + 1) === id) delete store.ui.forms[key]; });
  panel.refresh = null; panel.taskId = ""; $("panel").hidden = true;
  $("member").inert = false;
  $("scrim").hidden = $("member").hidden;
}

// Keep the first deadline. While the detail and execution reads are out,
// coalesce further events into one follow-up for the same open task.
function panelChanged(taskId) {
  if (!taskId || panel.taskId !== taskId) return;
  var held = panel.refresh;
  if (held && held.id === taskId) { if (held.loading) held.again = true; return; }
  var pending = panel.refresh = { id: taskId };
  setTimeout(function () {
    if (panel.refresh !== pending) return;
    if (panel.taskId !== taskId) { panel.refresh = null; return; }
    pending.loading = true;
    loadPanel().finally(function () {
      if (panel.refresh !== pending) return;
      panel.refresh = null;
      if (pending.again) panelChanged(taskId);
    });
  }, 500);
}
function panelStart() {
  $("panel-close").addEventListener("click", closePanel);
  $("scrim").addEventListener("click", function (event) {
    if ($("panel").hidden || $("panel").inert) return;
    event.stopImmediatePropagation();
    closePanel();
  });
  document.addEventListener("keydown", function (event) { if (event.key === "Escape" && panel.taskId) closePanel(); });
}
`;
