/**
 * Automations on the rebuilt page (INV-1825): what starts on its own, made, run and read here.
 *
 * Default: one row per automation — its name, what it does, when it next runs, on or paused.
 * Detail, one press: its recent runs and how each ended. Making one asks four things: a name, what
 * to do, who does it, and what starts it. The routes are the classic page's. An open routine also shows how far it is
 * trusted to act and, for a webhook routine, its address and secret (next-auto-hooks-ui.ts).
 */
import { NEXT_AUTO_HOOKS_JS } from "./next-auto-hooks-ui.ts";

export const ROUTINE_CADENCE_JS = `
// An end replaces the switch state. A missed one-shot can still be started
// by hand under the existing scheduler rules, unlike a terminal limit.
function routineTiming(row) {
  var missed = row.ended && row.ended.code === "missed";
  return {
    chip: row.ended ? (missed ? "ui.next.auto.missed.chip" : "ui.next.auto.end.chip") : "",
    closed: !!row.ended && !missed,
    due: !row.ended && !row.paused && row.mode !== "off" && row.nextRun
  };
}

function routineCadence(row) {
  // The scheduler resolves @at, including a wall time with no explicit offset.
  if (Number.isFinite(row.onceAt)) return t("ui.next.auto.time.once") + " · " + runWhen(row.onceAt);
  var preset = AUTO_TIMES.find(function (pair) { return pair[1] === row.schedule; });
  if (preset) return t("ui.next.auto.time." + preset[0]);
  if (row.schedule === "@hourly") return t("ui.next.auto.time.hourly");
  if (row.describedZh && /^zh(-|$)/i.test(document.documentElement.lang)) return row.describedZh;
  return row.described || row.schedule || "";
}

// minute hour day month weekday, as the scheduler reads it
var AUTO_TIMES = [["hourly", "0 * * * *"], ["daily", "0 9 * * *"], ["weekdays", "0 9 * * 1-5"], ["monday", "0 9 * * 1"]];
`;

export const NEXT_AUTO_JS = `
var auto = { draft: null, saving: false, problem: null, createdSlug: "", open: "", runs: null, trigger: "schedule", read: 0, history: null };
${ROUTINE_CADENCE_JS}
/** A routine's runs: its slug in its box, as two boxes may each have a routine of one slug (INV-2756). */
function autoKey(row) { return row.boxId && row.boxId !== auto.home ? row.slug + "@" + row.boxId : row.slug; }
function autoGroups(routines) {
  var groups = new Map();
  routines.forEach(function (row) {
    var key = row.process ? JSON.stringify([row.boxId || auto.home, row.process.name]) : "";
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  });
  return Array.from(groups.values()).flatMap(function (rows) {
    var first = rows[0];
    if (first.process) {
      var owners = Array.from(new Set(rows.flatMap(function (row) { return row.process.owners; })));
      var place = (auto.places || []).find(function (item) { return item.id === (first.boxId || auto.home); });
      var title = [first.process.name, place ? place.name : first.boxId, owners.join(", ")].filter(Boolean).join(" · ");
      return [{ heading: title }].concat(rows);
    }
    return groups.size > 1 ? [{ heading: t("ui.next.auto.ungrouped") }].concat(rows) : rows;
  });
}
function showNoticeRuns(item, inspect, under) {
  inspect.disabled = true;
  var scope = { slug: item.resolution.subject, boxId: item.routine && item.routine.boxId || item.place && item.place.boxId };
  getJson(runsPath(scope)).then(function (got) {
    inspect.disabled = false;
    var runs = got.runs || [];
    under.replaceChildren(el("p", "why", t(runs.length ? "ui.next.resolve.recent" : "ui.next.auto.noRuns")));
    // The same row as the routine's own history (INV-3240), with the run this notice is about marked.
    var cause = item.routine && item.routine.run;
    runs.forEach(function (run) {
      var line = runLine(run, { slug: scope.slug, boxId: got.boxId || scope.boxId, pastOnly: true });
      line.classList.add("notice-run");
      if (cause && run.run === cause) {
        line.classList.add("run-cause");
        line.insertBefore(el("span", "chip", t("ui.next.auto.cause")), line.firstChild);
      }
      under.appendChild(line);
    });
  }, function (error) { inspect.disabled = false; failed(error); });
}

/**
 * Whether a run has a page of its own: one made in its timed task's own conversation, by an agent, under an id. A run from
 * before timed tasks had a conversation of their own happened in its agent's chat, and is read there.
 */
function runHasPage(run) { return !!(run.run && run.own && run.conversation && run.agentId); }
/** Opens a run where it is read: its own page, or the chat of the agent that made it. The one way in, wherever a run is listed. */
function openRun(routine, run) {
  if (runHasPage(run)) openSession(run.agentId, run.conversation, { routine: routine, run: run });
  else if (run.agentId) { chat.loadedFor = ""; openChat(run.agentId); } // read afresh: the run's turn is newer than a thread already open
}
/** Turns a timed task on or off: the one action behind its switch and its Pause/Turn on button. */
function routineSwitch(routine, then, undo, onError) {
  postJson(routine.paused ? "/api/schedules/resume" : "/api/schedules/pause", { slug: routine.slug, boxId: routine.boxId }).then(then, function (error) { if (undo) undo(); (onError || failed)(error); });
}
/** Whether a timed task can be started by hand: one a schedule starts. A webhook's or a message's needs what starts it. */
function routineRunsByHand(routine) { return !routineTiming(routine).closed && routine.mode !== "observe" && routine.kind !== "webhook" && routine.kind !== "message"; }
/**
 * Runs a timed task now: the one action behind "Run now" wherever it is offered (this page, the tab beside a conversation).
 * One a person turned off says to turn it on first; one the host holds may be run, which is how a person tries it again.
 */
function routineRunNow(routine, button, then) {
  if (routine.paused && !routine.hold) { toast(t("ui.next.auto.runPaused")); return; }
  button.disabled = true;
  postJson("/api/schedules/run", { slug: routine.slug, boxId: routine.boxId }).then(function () { toast(t("ui.next.auto.started")); then(); }, function (error) { button.disabled = false; failed(error); });
}
function runsPath(routine, limit) { return "/api/schedules/runs?slug=" + encodeURIComponent(routine.slug) + "&boxId=" + encodeURIComponent(routine.boxId || "") + "&limit=" + (limit || 10); }
function invalidateAuto() {
  if (auto.chatCards) auto.chatCards.at = 0;
  clearTimeout(auto.statusPoll); auto.statusPoll = null;
  auto.history = null; auto.runs = null;
  auto.read++; auto.snapshot = null; settings.routines = null; autoHooksForget();
}
function reloadAuto() { invalidateAuto(); render(); }
function installAutomations(got) {
  // History is a second read. Retire it when the corresponding run changes,
  // including a run which starts and finishes between two polls.
  var old = settings.routines || [];
  function changed(key) {
    var matches = function (row) { return autoKey(row) === key; };
    var stamp = function (row) { return row && JSON.stringify([row.kind, row.running, row.lastRun, row.lastResult]); };
    return stamp(old.find(matches)) !== stamp((got.schedules || []).find(matches));
  }
  if (auto.open && changed(auto.open)) { auto.history = null; auto.runs = null; }
  if (typeof screen2 !== "undefined" && screen2.sideRuns && changed(screen2.sideRuns.key)) screen2.sideRuns = null;
  auto.snapshot = JSON.stringify(got);
  auto.armed = got.armed; auto.home = got.defaultBox; auto.modelChoices = got.modelChoices || {};
  auto.places = got.boxes;
  auto.targets = got.routineTargets;
  settings.routines = got.schedules || []; auto.unread = got.unread || [];
  settings.runnerAgents = got.runnerAgents || [];
}

function autoComputerNotice(lost) {
  var notice = el("section", lost ? "" : "setting");
  if (lost) { notice.setAttribute("role", "alert"); notice.style.marginTop = "12px"; }
  notice.appendChild(el("h2", "group", t(lost ? "ui.auto.computerLost" : "ui.auto.needsComputer")));
  notice.appendChild(el("p", "note", t(lost ? "ui.auto.computerRetry" : "ui.auto.computerHelp")));
  var computers = el("button", "act", t("ui.auto.openComputers"));
  computers.addEventListener("click", function () { navigateView("boxes"); });
  notice.appendChild(computers);
  return notice;
}

function autoForm() {
  var draft = auto.draft;
  var form = el("section", "setting"), name = field(t("ui.next.auto.name"), draft.name), what = field(t("ui.next.auto.what"), draft.body, true);
  var flow = field(t("ui.next.auto.process"), draft.process || ""), owners = field(t("ui.next.auto.owners"), draft.owners || ""), role = field(t("ui.next.auto.role"), draft.role || "");
  var who = el("select"), kind = el("select"), when = el("select");
  var custom = field(t("ui.next.auto.cron"), draft.cron), match = field(t("ui.next.auto.match"), draft.match);
  var pick = function (labelText, select) { var label = el("label", "", labelText); label.appendChild(select); return label; };
  var option = function (select, value, text) { var node = el("option", "", text); node.value = value; select.appendChild(node); };
  var anyone = !auto.targets || (boxes.state?.connected && auto.places?.some(function (box) { return box.id === auto.home; }));
  var stale = draft.agent && auto.targets && !auto.targets.some(function (agent) { return agent.id === draft.agent; });
  option(who, "", t(anyone && !stale ? "ui.next.auto.anyone" : "ui.next.auto.choose"));
  if (auto.targets) auto.targets.forEach(function (agent) {
    var place = (auto.places || []).find(function (box) { return box.id === agent.boxId; });
    option(who, agent.id, place ? agent.name + " · " + place.name : agent.name);
  });
  else (settings.runnerAgents || []).forEach(function (name) { option(who, name, name); });
  who.value = stale ? "" : draft.agent;
  if (!draft.agent && !anyone && auto.targets?.length) {
    var personal = auto.targets.find(function (agent) { return agent.id === settings.me?.homeAgentId; });
    who.value = personal?.id || (auto.targets.length === 1 ? auto.targets[0].id : "");
  }
  ["schedule", "webhook", "message"].forEach(function (value) { option(kind, value, t("ui.next.auto.kind." + value)); });
  AUTO_TIMES.forEach(function (pair) { option(when, pair[1], t("ui.next.auto.time." + pair[0])); });
  option(when, "once", t("ui.next.auto.time.once"));
  var instant = field(t("ui.next.auto.onceAt"), draft.instant);
  instant.input.type = "datetime-local";
  option(when, "", t("ui.next.auto.time.custom"));
  when.value = draft.when;
  kind.value = auto.trigger;
  var destination = el("select");
  option(destination, "", t("ui.next.auto.delivery.ledger"));
  option(destination, "main", t("ui.next.auto.delivery.main"));
  destination.value = draft.deliver || "";
  var destinationLabel = pick(t("ui.next.auto.delivery.target"), destination);
  var whenLabel = pick(t("ui.next.auto.when"), when), show = function () {
    destinationLabel.hidden = kind.value === "message";
    instant.label.hidden = kind.value !== "schedule" || when.value !== "once";
    whenLabel.hidden = kind.value !== "schedule"; custom.label.hidden = kind.value !== "schedule" || when.value !== ""; match.label.hidden = kind.value !== "message";
  };
  var remember = function () {
    Object.assign(draft, { deliver: destination.value, process: flow.input.value, owners: owners.input.value, role: role.input.value,
      name: name.input.value, body: what.input.value, agent: who.value, instant: instant.input.value, when: when.value, cron: custom.input.value, match: match.input.value });
    auto.trigger = kind.value; show();
  };
  form.addEventListener("input", remember);
  form.addEventListener("change", remember);
  var save = el("button", "act-primary", t("ui.next.member.create")), cancel = el("button", "act", t("ui.next.auto.cancel")), acts = el("div", "acts");
  save.disabled = cancel.disabled = auto.saving;
  save.addEventListener("click", function () {
    if (!who.value && (!anyone || stale)) { toast(t("ui.next.auto.choose")); return; }
    var body = { name: name.input.value.trim(), body: what.input.value.trim(), triggerType: kind.value };
    if (kind.value === "schedule") {
      if (when.value === "once") {
        var due = new Date(instant.input.value);
        if (!(due.getTime() > Date.now())) { toast(t("ui.next.auto.future")); instant.input.focus(); return; }
        body.schedule = "@at " + due.toISOString();
      } else body.schedule = when.value || custom.input.value.trim();
      try { body.timezone = Intl.DateTimeFormat().resolvedOptions().timeZone; } catch (error) {}
    }
    if (kind.value === "message") body.match = match.input.value.trim();
    else if (destination.value) body.deliver = destination.value;
    if (who.value) body[auto.targets ? "agentId" : "agent"] = who.value;
    if (flow.input.value.trim()) Object.assign(body, { process: flow.input.value.trim(), process_owners: owners.input.value, process_role: role.input.value });
    auto.saving = save.disabled = cancel.disabled = true;
    postJson("/api/automations", body).then(function (result) {
      auto.saving = false; auto.draft = auto.problem = null; auto.createdSlug = autoKey(result);
      if (body.triggerType === "webhook") { auto.open = auto.createdSlug; auto.kind = "webhook"; auto.runs = null; } // its address is what a person needs next
      reloadAuto();
    }, function (error) { auto.saving = false; auto.problem = error; if (next.view === "auto") render(); });
  });
  cancel.addEventListener("click", function () { auto.draft = auto.problem = null; render(); });
  [name.label, what.label, pick(t("ui.next.auto.who"), who), el("p", "note", t("ui.next.auto.runnerHint")),
    pick(t("ui.next.auto.starts"), kind), whenLabel, instant.label, custom.label, match.label, destinationLabel,
    flow.label, owners.label, role.label].forEach(function (node) { form.appendChild(node); });
  acts.appendChild(save); acts.appendChild(cancel); form.appendChild(acts);
  if (auto.problem) {
    if (auto.problem.data && auto.problem.data.code === "no-box") form.appendChild(autoComputerNotice(true));
    else {
      var problem = el("p", "note bad", auto.problem.message);
      problem.setAttribute("role", "alert"); form.appendChild(problem);
    }
  }
  show();
  return form;
}

function routineRoutePanel(box, routine) {
  var panel = el("section", "setting"), open = el("button", "act", t("ui.next.review.routes"));
  var scope = { slug: routine.slug, boxId: routine.boxId || auto.home };
  panel.appendChild(open); box.appendChild(panel);
  open.addEventListener("click", function () {
    open.disabled = true;
    postJson("/api/schedules/review", Object.assign({ action: "routes" }, scope)).then(function (data) {
      panel.replaceChildren(el("p", "why", t("ui.next.review.routeScope") + " · " + data.agent + " · " + data.contentHash.slice(0, 12)));
      if (data.binding && !data.routes.length) {
        var release = el("button", "act", t("ui.next.review.releaseRoutes"));
        panel.replaceChildren(el("p", "why", t("ui.next.review.releaseScope") + " · " + data.agent + " · " + data.contentHash.slice(0, 12)), release);
        release.addEventListener("click", function () {
          release.disabled = true;
          postJson("/api/schedules/review", Object.assign({ action: "releaseRoutes", agent: data.agent, contentHash: data.contentHash,
            binding: data.binding }, scope)).then(function () {
            panel.replaceChildren(el("p", "why", t("ui.next.review.routesReleased")));
          }, function (error) { release.disabled = false; failed(error); });
        });
        return;
      }
      data.routes.forEach(function (route) {
        var grant = el("button", "act", [t("ui.next.review.grantRoute"), route.action, route.channel, route.target].join(" · "));
        grant.addEventListener("click", function () {
          grant.disabled = true;
          postJson("/api/schedules/review", Object.assign({ action: "grantRoute", agent: data.agent, contentHash: data.contentHash,
            operation: route.action, channel: route.channel, target: route.target }, scope)).then(function () {
            grant.textContent = t("ui.next.review.routeGranted"); toast(grant.textContent);
          }, function (error) { grant.disabled = false; failed(error); });
        });
        panel.appendChild(grant);
      });
    }, function (error) { open.disabled = false; failed(error); });
  });
}

function routineReviewPanel(box, routine) {
  var key = autoKey(routine), state = auto.review && auto.review.key === key ? auto.review : null;
  var panel = el("section", "setting");
  box.appendChild(panel);
  function label(name) { return t("ui.next.review." + name); }
  function button(action, data) {
    var btn = el("button", "act", label(action));
    btn.disabled = !!(state && state.busy);
    btn.addEventListener("click", function () {
      if (state && state.busy) return;
      var request = auto.review = { key: key, busy: true, data: state && state.data };
      render();
      postJson("/api/schedules/review", Object.assign({ action: action, slug: routine.slug, boxId: routine.boxId || auto.home }, data || {})).then(function (reply) {
        if (auto.review !== request) return;
        if (action === "approve" || action === "rollback") {
          auto.review = null; auto.runs = null; toast(label("changed")); reloadAuto(); return;
        }
        request.busy = false; request.data = reply; render();
      }, function (error) { if (auto.review === request) { request.busy = false; failed(error); render(); } });
    });
    panel.appendChild(btn);
  }
  function line(text) { panel.appendChild(el("p", "why", text)); }
  function evidence(row) {
    line([label("observed"), row.at, row.run, row.result, row.reason, row.answer].filter(Boolean).join(" · "));
    line(label("help") + " " + String(row.requestedHelp) + " · " + label("receipts") + " " + row.sends.join(", "));
    if (row.gaps.length) line(label("gaps") + " " + row.gaps.join(", "));
    if (row.input) {
      var trigger = el("details");
      trigger.appendChild(el("summary", "", t("ui.next.auto.input") + " · " + row.message));
      trigger.appendChild(el("pre", "said", row.input));
      panel.appendChild(trigger);
    }
    if (row.tools.length) {
      var detail = el("details");
      detail.appendChild(el("summary", "", label("tools")));
      row.tools.forEach(function (tool) { detail.appendChild(el("p", "why", [tool.name, tool.status, tool.replayed === false && label("withheld"), tool.output].filter(Boolean).join(" · "))); });
      panel.appendChild(detail);
    }
  }
  button("inspect");
  if (state && state.busy) line(label("waiting"));
  var data = state && state.data;
  if (!data) return;
  if (data.previewOnly) line(label("previewOnly"));
  else line(label("current") + " " + (data.current || label("none")));
  data.history.forEach(function (row) { line([row.at, row.by, row.id.slice(0, 12), row.restored && label("rollback"), row.text].filter(Boolean).join(" · ")); });
  if (data.inactive) line(label("inactive"));
  if (data.previous && !data.previewOnly) {
    line(label("revoke"));
    button("rollback", { version: data.version, restore: data.previous });
  }
  if (!data.comparisons) {
    if (data.failure) evidence(data.failure);
    if (!data.failed || !data.control) { line(label("insufficient")); return; }
    line(label("cost"));
    button("compare", { version: data.version, failed: data.failed, control: data.control });
    return;
  }
  panel.appendChild(el("h3", "", label("proposal")));
  panel.appendChild(el("pre", "said", data.proposal));
  line(label("simulation"));
  data.comparisons.forEach(function (pair, i) {
    panel.appendChild(el("h3", "", label(i ? "control" : "failure")));
    var changes = pair.changes || {};
    if (changes.baselineMismatch) line(label("mismatch"));
    if (changes.result) line(label("changedResult"));
    if (changes.human) line(label(pair.after.human ? "addHelp" : "dropHelp"));
    if (changes.actions) line(label("actionsChanged"));
    evidence(pair.actual);
    ["before", "after"].forEach(function (name) {
      var decision = pair[name];
      line([label(name), decision.result, decision.answer, label("help") + " " + String(decision.human), label("actions") + " " + decision.actions.join(", ")].join(" · "));
    });
  });
  if (data.previewOnly) return;
  line(label("revoke"));
  line(label("authority"));
  button("approve", { version: data.version, ticket: data.ticket });
}

/** How its recent runs ended, newest first. */
/** When a run started, in the page's language: the browser's own locale wrote US dates on a Chinese page. */
function runWhen(at) {
  var lang = typeof document !== "undefined" && document.documentElement ? document.documentElement.lang : "";
  return new Date(at).toLocaleString(lang || undefined, { dateStyle: "medium", timeStyle: "short" });
}

/** A run's outcome in words a person reads; a result with no words of its own is shown as recorded. */
function runReason(run) {
  if (run.outcome === "unreported") return "";
  if (run.outcome === "observed") return run.agentName ? t("ui.next.auto.observedAs", { name: run.agentName }) : t("ui.next.auto.mode.chip.observe");
  if (run.outcome === "failed" && /^(Could not resolve authentication method[.]|No credential for )/.test(run.reason || "")) return t("ui.next.auto.modelCredentials");
  return run.reason;
}
function runOutcome(run) {
  var key = "ui.next.auto.outcome." + run.outcome;
  return MSG[key] ? t(key) : run.outcome;
}

/** What started a run: a person, a retry, its schedule, or an event from outside. Empty where the record does not say. */
function runStartedBy(run) {
  if (run.manual) return t("ui.next.auto.byHand");
  if (run.retry) return t("ui.next.auto.trigger.retry");
  if (run.trigger === "window") return t("ui.next.auto.trigger.window");
  if (run.trigger === "event") return t("ui.next.auto.trigger.event");
  return "";
}

/** How a result's delivery stands, in words: sent, failed, waiting, withheld, or kept here and sent nowhere. */
function runDeliveryWords(result) {
  if (result.ownerStatus) return t(result.delivered ? "ui.next.auto.notice.saved" : "ui.next.auto.notice.unconfirmed");
  if (result.silent) return t("ui.next.auto.sent.silent", { reason: result.silent.reason || "" });
  if (!result.deliver) return t("ui.next.auto.sent.nowhere");
  if (result.verdict === "silent") {
    if (result.result === "noop") return t("ui.next.auto.sent.noChange");
    var reason = result.reason || "";
    if (reason === "the turn produced no text") return t("ui.next.auto.sent.noReport");
    if (reason.startsWith("the same result as the previous run (")) return t("ui.next.auto.sent.same");
    if (reason.startsWith("business delivery suppressed: routine run ended ") && result.result && MSG["ui.next.auto.outcome." + result.result]) {
      reason = t("ui.next.auto.outcome." + result.result);
    }
    return t("ui.next.auto.sent.silent", { reason: reason });
  }
  if (result.delivered === true) return t("ui.next.auto.sent.delivered", { to: result.deliver });
  if (result.deliveryError) return t("ui.next.auto.sent.failed", { to: result.deliver, why: result.deliveryError || "" });
  return t(result.queued ? "ui.next.auto.sent.queued" : "ui.next.auto.sent.pending", { to: result.deliver });
}

/**
 * What a run sent (INV-3244). A send through the host has a receipt, shown above, and a text on the results ledger, read
 * on a press. A run that finished with no receipt says so: what a command sent from the sandbox is not recorded here, and
 * the run's own words are all there is. Never "delivered" without a receipt.
 */
function runSends(line, run, routine, receipts) {
  var sent = false;
  receipts.forEach(function (item) { if (item.kind === "send" || item.kind === "notification") sent = true; });
  if (run.outcome === "done" && !sent && run.lastDeliveryMs == null) line.appendChild(el("span", "why", t("ui.next.auto.sent.noReceipt")));
  if (!routine || !routine.slug || run.outcome === "running" || run.outcome === "skipped" || run.outcome === "unchanged") return;
  // One way in (INV-3264): the run opened as a session in the middle of the page (INV-3302), with what it produced over how it
  // did it. A run from before timed tasks had a conversation of their own is read in its agent's chat, by the button beside this.
  if (runHasPage(run)) {
    var whole = el("button", "act", t("ui.next.run.open"));
    whole.setAttribute("data-run-open", run.run);
    whole.addEventListener("click", function () { openRun(routine, run); });
    line.appendChild(whole);
  }
}

/** One run as a row, wherever runs are listed: the routine's history and a notice's "check runs" (INV-3240). */
function runLine(run, routine) {
  var line = el("div", "fact"); if (line.classList) line.classList.add("run-row");
  var when = el("span", "why", [runWhen(run.at), runStartedBy(run)].filter(Boolean).join(" · "));
  if (when.classList) when.classList.add("run-when");
  line.appendChild(when);
  // A routine that needed a command on this computer (INV-2394, prototype I1): said in words, with a way to run it now (I2).
  var needs = run.code === "needs-this-computer" && run.reason;
  // What it reported is on the row (INV-2641): the run is in the routine's own conversation, which no chat on this page shows.
  // The outcome in the page's words; a run that reported nothing says only that, not the host's note about which call was missing.
  var said = [runOutcome(run), runReason(run), run.said].filter(Boolean).join(" · ");
  // What its check answered before the run (INV-2653): a run started although the check failed says so on its row.
  if (run.check) said += " · " + t("ui.next.auto.check.run." + run.check, { said: run.checkSaid || "" });
  line.appendChild(el("span", "run-summary", needs ? t("ui.local.run.needs", { command: run.reason }) : said));
  if (run.process) {
    var receipt = [run.process.name, run.process.role, run.agentName || run.agent, t("ui.next.auto.version") + " " + run.process.revision.slice(0, 12)];
    if (run.process.guidanceInactive) receipt.push(t("ui.next.review.inactive"));
    if (run.process.amendment) receipt.push(t("ui.next.review.revision") + " " + run.process.amendment.slice(0, 12));
    if (run.source) receipt.push(t("ui.next.auto.input") + " " + run.source.messageId);
    line.appendChild(el("span", "why", receipt.filter(Boolean).join(" · ")));
  }
  if (run.alertIds) line.appendChild(el("span", "why", t("ui.next.auto.alerts") + " · " + run.alertIds.join(", ")));
  // What it sent and whether that arrived, whether or not the run named alerts (INV-3244).
  var receipts = new Map();
  (run.receipts || []).forEach(function (item) { receipts.set(item.kind + "/" + item.id, item); });
  receipts.forEach(function (item) {
    line.appendChild(el("span", "why", [t("ui.next.auto.receipt." + item.kind), item.destination, item.action, item.id,
      item.status === "left-unknown" ? t("ui.next.auto.leftUnknown") : item.status, item.detail, item.by].filter(Boolean).join(" · ")));
  });
  runSends(line, run, routine, receipts);
  // What the run cost and where it is (INV-2036): a run that did nothing shows it, not just "Done".
  if (run.lastDeliveryMs != null) line.appendChild(el("span", "why", t("ui.next.auto.receiptTime", { s: Math.round(run.lastDeliveryMs / 1000) })));
  if (run.ms != null) { var cost = el("span", "why", t("ui.next.auto.took", { s: Math.round(run.ms / 1000), tokens: (run.tokens || 0).toLocaleString() })); if (cost.classList) cost.classList.add("run-cost"); line.appendChild(cost); }
  if (run.agentId && !run.own && (run.outcome === "running" || run.tokens > 0)) { // a run that never started has no chat to open, nor has one in the routine's own conversation
    var go = el("button", "act", t("ui.next.auto.openRun", { name: run.agentName || "" }));
    go.addEventListener("click", function () { openRun(routine, run); });
    line.appendChild(go);
  }
  if (needs && run.agentId && !routine.pastOnly) {
    var now = el("button", "act", t("ui.local.run.now", { name: run.agentName || "" }));
    // The person's own message, in their conversation: an explicit button that writes what they would have typed.
    now.addEventListener("click", function () {
      now.disabled = true;
      postJson("/api/prompt", { agent: run.agentId, text: t("ui.local.run.nowText", { command: run.reason }) }).then(function () { chat.loadedFor = ""; openChat(run.agentId); }, failed);
    });
    line.appendChild(now);
  }
  return line;
}

function routineModelPicker(routine) {
  var choices = (auto.modelChoices || {})[routine.runnerId] || [];
  if (routine.selectedModel === undefined || !choices.length && !routine.selectedModel) return null;
  var rows = [["", t("ui.next.session.useDefault")]];
  choices.forEach(function (row) { rows.push([row.id, row.model]); });
  if (routine.selectedModel && !choices.some(function (row) { return row.id === routine.selectedModel; })) {
    rows.push([routine.selectedModel, t("ui.next.session.unavailable")]);
  }
  var picker = selectOf(rows, routine.selectedModel);
  picker.style.maxWidth = "100%";
  picker.addEventListener("change", function () {
    picker.disabled = true;
    postJson("/api/schedules/model", { slug: routine.slug, boxId: routine.boxId || auto.home, runnerId: routine.runnerId, model: picker.value })
      .then(function () { toast(t("ui.next.settings.saved2")); reloadAuto(); }, function (error) {
        picker.value = routine.selectedModel; picker.disabled = false; failed(error);
      });
  });
  return labelled(t("ui.next.auto.modelChoice"), picker);
}
// One outstanding read or deadline per open history. A redraw cannot
// postpone the poll and a response from a retired read cannot replace it.
function followRuns(routine) {
  var key = autoKey(routine), held = auto.history;
  if (held && held.key === key && held.runs === auto.runs) return;
  var owner = auto.history = { key: key, runs: auto.runs };
  function current() { return auto.history === owner && auto.open === key && next.view === "auto"; }
  function read() {
    if (!current() || auto.draft) { if (auto.history === owner) auto.history = null; return; }
    getJson(runsPath(routine)).then(function (got) {
      if (!current()) return;
      auto.history = null; auto.runs = got;
      if (!auto.draft) render();
    }, function (error) {
      if (!current()) return;
      if (!auto.runs) failed(error);
      owner.timer = setTimeout(read, 3000);
    });
  }
  if (!auto.runs) { read(); return; }
  var busy = (auto.runs.runs || []).some(function (run) { return run.outcome === "running"; });
  owner.timer = setTimeout(read, busy ? 3000 : 15000);
}

function leaveEffectsButton(routine, ids) {
  var snapshot = ids.slice(), count = { n: snapshot.length, name: routine.name || routine.slug };
  var leave = el("button", "act", t("ui.next.auto.leave", count));
  leave.addEventListener("click", async function () {
    if (leave.disabled || !window.confirm(t("ui.next.auto.leaveConfirm", count))) return;
    leave.disabled = true;
    try {
      await postJson("/api/schedules/receipt", { slug: routine.slug, boxId: routine.boxId, leaveUnknown: snapshot });
    } catch (error) { leave.disabled = false; failed(error); }
    finally {
      if (next.view === "auto") { auto.runs = null; reloadAuto(); }
      readAgain(["attention", "state"]);
    }
  });
  return leave;
}
function autoRuns(routine) {
  // Read in the order a person asks (INV-3264): what it is and how it stands; what waits on them; its last run; the earlier ones;
  // and, folded after those, the address and permissions that are set once.
  var box = el("div", "runs"), more = autoSettingsFold(routine);
  if (!routine.pastOnly && routine.runnerId && (routine.kind === "schedule" || routine.kind === "once") && settings.me?.role !== "viewer") {
    var edit = el("button", "act", t("ui.rc.edit"));
    edit.addEventListener("click", function () { routineDialog(Object.assign({}, routine, { boxId: routine.boxId || auto.home })); });
    box.appendChild(edit);
  }
  if (!routine.pastOnly) autoDetailHead(box, routine);
  var picker = routineModelPicker(routine); if (picker) box.appendChild(picker);
  if (routine.historyUnavailable) box.appendChild(el("p", "warn", t("ui.next.review.unavailable")));
  followRuns(routine);
  if (!auto.runs) {
    box.appendChild(el("p", "why", t("ui.next.auto.reading")));
    if (more) box.appendChild(more);
    return box;
  }
  if (auto.runs.isolationRun && canDriveAgents()) {
    var cutRun = auto.runs.isolationRun, verify = el("button", "act", t("ui.next.auto.stoppedVerified"));
    box.appendChild(el("p", "why", t("ui.next.auto.isolationCheck") + " " + cutRun));
    verify.addEventListener("click", function () {
      if (!window.confirm(t("ui.next.auto.isolationCheck"))) return;
      verify.disabled = true;
      postJson("/api/schedules/receipt", { slug: routine.slug, boxId: routine.boxId, run: cutRun, verifiedStopped: true }).then(function () {
        auto.runs = null; reloadAuto();
      }, function (error) { verify.disabled = false; failed(error); });
    });
    box.appendChild(verify);
  }
  var pending = auto.runs.waiting || [], effects = pending.filter(function (run) { return run.receipt.kind === "effect"; });
  var details = el("details", "effect-checks");
  if (details.dataset) details.dataset.foldKey = "effect-checks:" + autoKey(routine);
  if (effects.length) {
    var count = { n: effects.length, name: routine.name || routine.slug };
    details.appendChild(el("summary", "group", t("ui.next.auto.effects", count)));
    box.appendChild(details);
    if (canDriveAgents()) box.appendChild(leaveEffectsButton(routine, effects.map(function (row) { return row.receipt.id; })));
  }
  pending.forEach(function (run) {
    var item = run.receipt, line = el("div", "fact"), effect = item.kind === "effect";
    line.appendChild(el("span", "why", [run.ids.join(", "), item.destination, effect ? [item.action, item.detail, run.run].filter(Boolean).join(" · ") : item.action].filter(Boolean).join(" · ")));
    (effect ? details : box).appendChild(line);
    if (!canDriveAgents()) return;
    line.appendChild(el("span", "why", t(effect ? "ui.next.auto.verifyEffect" : run.operational ? "ui.next.auto.verifyOperator" : "ui.next.auto.verifyDelivery")));
    [true, false].forEach(function (delivered) {
      var confirm = el("button", "act", t(effect ? (delivered ? "ui.next.auto.effectDone" : "ui.next.auto.effectAbsent") : delivered ? "ui.next.auto.sent" : "ui.next.auto.unsent"));
      confirm.addEventListener("click", function () {
        confirm.disabled = true;
        postJson("/api/schedules/receipt", { slug: routine.slug, boxId: routine.boxId, run: run.run, id: item.id, delivered: delivered }).then(function () {
          auto.runs = null; reloadAuto(); readAgain(["attention", "state"]);
        }, function (error) { confirm.disabled = false; failed(error); });
      });
      line.appendChild(confirm);
    });
  });
  if (auto.runs.hold) box.appendChild(el("p", "why", auto.runs.hold.code === "idle_owner" ? t("ui.next.auto.heldIdle") : t("ui.next.auto.held", { reason: auto.runs.hold.reason || "" })));
  var runs = auto.runs.runs || [];
  if (!runs.length) box.appendChild(el("p", "why", t("ui.next.auto.noRuns")));
  runs.forEach(function (run, index) {
    if (index < 2 && runs.length > 1) box.appendChild(el("h2", "group", t(index ? "ui.next.auto.earlier" : "ui.next.auto.latest")));
    box.appendChild(runLine(run, routine));
  });
  if (more) box.appendChild(more);
  return box;
}

/** What is set once and rarely looked at: the address something calls, what it may send where, and its reviewed versions. Open once a person opened it. */
function autoSettingsFold(routine) {
  var body = el("div"), fold = el("details", "fold"), key = autoKey(routine);
  var hook = routine.pastOnly ? null : autoHookBlock(routine);
  var routes = routine.hostOutbound && !routine.historyUnavailable && canDriveAgents();
  var hasRuns = routine.lastRun || (auto.runs && auto.runs.runs && auto.runs.runs.length);
  var reviewed = !routine.historyUnavailable && (routine.process || hasRuns) && canDriveAgents();
  if (!hook && !routes && !reviewed) return null;
  if (hook) body.appendChild(hook);
  if (routes) routineRoutePanel(body, routine);
  if (reviewed) routineReviewPanel(body, routine);
  fold.appendChild(el("summary", "", t("ui.next.auto.settingsFold")));
  fold.appendChild(body);
  // A review being read keeps it open: the panel redraws while its answer comes.
  fold.open = auto.moreOpen === key || !!(auto.review && auto.review.key === key);
  fold.addEventListener("toggle", function () { auto.moreOpen = fold.open ? key : auto.moreOpen === key ? "" : auto.moreOpen; });
  return fold;
}

// Both views consume the same permission-filtered snapshot. An empty list
// can acquire its first entry, and any field (including who may run it) can
// change without a run. Never patch a subset of the old rows in place.
function pollAutoStatus() {
  function visible() {
    if (next.view === "auto") return !auto.draft;
    return next.view === "chat" && screen2.open && screen2.tab === "routines" && screen2.sideRead && !screen2.sideRead.failed;
  }
  if (auto.statusPoll || !settings.routines || !visible()) return;
  var busy = settings.routines.some(function (row) { return row.running; });
  var timer = auto.statusPoll = setTimeout(function () {
    if (timer !== auto.statusPoll) return;
    var rows = settings.routines, read = auto.read;
    function active() { return timer === auto.statusPoll && visible() && rows && rows === settings.routines && read === auto.read; }
    function again() { if (timer !== auto.statusPoll) return; auto.statusPoll = null; pollAutoStatus(); }
    if (!active()) { again(); return; }
    getJson("/api/schedules").then(function (got) {
      if (!active() || auto.snapshot === JSON.stringify(got)) return;
      installAutomations(got);
      if (next.view === "auto") render(); else renderScreen();
    }, function () {}).then(again, again);
  }, busy ? 3000 : 17000);
}

function renderAuto(view) {
  if (!settings.routines) {
    view.appendChild(el("p", "why", t("ui.next.auto.reading")));
    if (auto.loading === auto.read) return;
    var read = auto.loading = ++auto.read;
    getJson("/api/schedules").then(function (got) {
      if (read !== auto.read) return;
      auto.loading = null; installAutomations(got);
      if (next.view === "auto") render();
    }, function (error) { if (read === auto.read) { auto.loading = null; failed(error); } });
    return;
  }
  pollAutoStatus();
  if (auto.targetBox) {
    auto.open = autoKey({ slug: auto.open, boxId: auto.targetBox });
    auto.targetBox = "";
  }
  if (auto.draft) view.appendChild(autoForm());
  else if (!boxes.state && !auto.targets?.length) view.appendChild(el("p", "why", t("ui.next.auto.checkingComputer")));
  else if (!boxes.state?.connected && !auto.targets?.length) view.appendChild(autoComputerNotice(false));
  else {
    var add = el("button", "act", t("ui.next.auto.new"));
    add.addEventListener("click", function () {
      auto.draft = { name: "", body: "", agent: "", when: AUTO_TIMES[0][1], cron: "", match: "" };
      render();
    });
    view.appendChild(add);
  }
  // A removed definition can still have a pending receipt. Show its records,
  // without fabricating a runnable routine or exposing its launch controls.
  var pending = (next.mine || []).concat(next.unread || []).find(function (row) {
    return row.receiptCheck && row.place && autoKey({ slug: row.place.routine, boxId: row.place.boxId }) === auto.open;
  });
  if (pending && !settings.routines.some(function (entry) { return autoKey(entry) === auto.open; })) {
    view.appendChild(el("h2", "group", pending.place.routine));
    view.appendChild(autoRuns({ slug: pending.place.routine, boxId: pending.place.boxId || auto.home, pastOnly: true }));
  }
  var unread = auto.unread || [];
  if (unread.length) view.appendChild(unreadNotice(unread, "auto", reloadAuto));
  if (settings.routines.length === 0) { if (!pending && !unread.length) view.appendChild(el("p", "empty", t("ui.next.auto.empty"))); return; }
  var list = el("div", "list");
  var created = settings.routines.find(function (routine) { return autoKey(routine) === auto.createdSlug; });
  var routines = created ? [created].concat(settings.routines.filter(function (routine) { return routine !== created; })) : settings.routines;
  // One agent's routines at a time, when more than one agent has any (INV-3243). The open routine is always kept in the list.
  function ownerKey(routine) { return routine.runnerId || routine.agent || ""; }
  function ownerName(id) { return (next.agents && next.agents[id] || {}).name || id; }
  var owners = settings.routines.map(ownerKey).filter(function (name, index, all) { return name && all.indexOf(name) === index; });
  if (owners.length > 1) {
    var who = el("select", "auto-owner"), any = el("option", "", t("ui.next.team.all"));
    any.value = ""; who.appendChild(any);
    owners.forEach(function (id) {
      var name = ownerName(id), duplicate = owners.some(function (other) { return other !== id && ownerName(other) === name; });
      var option = el("option", "", duplicate ? name + " · " + id : name);
      option.value = id; who.appendChild(option);
    });
    who.value = owners.indexOf(auto.agent) >= 0 ? auto.agent : "";
    who.setAttribute("aria-label", t("ui.next.auto.who"));
    who.addEventListener("change", function () { auto.agent = who.value; render(); });
    view.appendChild(who);
    if (who.value) routines = routines.filter(function (routine) { return ownerKey(routine) === who.value || autoKey(routine) === auto.open; });
  }
  var expanded = false;
  autoGroups(routines).forEach(function (routine) {
    if (routine.heading) { list.appendChild(el("h2", "group", routine.heading)); return; }
    var row = el("div", "row"), open = el("button", "open"), body = el("span", "body"), acts = el("span", "acts");
    var toggle = el("button", "act", t(routine.paused ? "ui.app.turn-on" : "ui.next.auto.pause")), run = el("button", "act", t("ui.next.auto.run"));
    var timing = routineTiming(routine);
    var when = timing.due ? t(routine.mode === "observe" ? "ui.rc.recordNext" : "ui.next.auto.next", { when: runWhen(timing.due) }) :
      routine.paused || timing.chip || routine.mode === "off" ? "" : t("ui.next.auto.event");
    body.appendChild(el("div", "title", routine.name || routine.slug));
    if (routine.bufferedWindows) body.appendChild(el("div", "why", t("ui.next.auto.buffered", { n: routine.bufferedWindows })));
    if (routine.windowTiming && routine.windowTiming.over) body.appendChild(el("div", "why", t("ui.next.auto.windowTiming", routine.windowTiming)));
    if (routine.pendingPushes) body.appendChild(el("div", "why", t("ui.next.auto.pendingPushes", { n: routine.pendingPushes, age: routine.oldestPushMs == null ? "—" : Math.floor(routine.oldestPushMs / 1000) })));
    var cadence = routineCadence(routine);
    body.appendChild(el("div", "why", [cadence, when].filter(Boolean).join(" · ")));
    if (routine.process) body.appendChild(el("div", "why", [routine.process.role, routine.runnerId ? ownerName(routine.runnerId) : t("ui.next.auto.unconfirmedRunner")].filter(Boolean).join(" · ")));
    if (routine.process || routine.lastResult || routine.running || routine.hold) {
      var last = routine.lastResult, phase = routine.running ? t("ui.next.auto.outcome.running") : routine.hold ? routine.hold.reason : "";
      if (phase) body.appendChild(el("div", "why", phase));
      if (last) {
        var outcome = last.result && MSG["ui.next.auto.outcome." + last.result] ? t("ui.next.auto.outcome." + last.result) : last.result;
        if (last.executionResult && last.delivery && MSG["ui.next.auto.outcome." + last.executionResult])
          outcome = t("ui.next.auto.execution", { result: t("ui.next.auto.outcome." + last.executionResult) });
        var target = last.ownerStatus ? t("ui.next.auto.notice." + last.ownerStatus) : last.reportTarget ? t("ui.next.auto.report." + last.reportTarget) : "";
        var delivery = last.delivery ? t("ui.next.auto.delivery." + last.delivery) : "";
        var detail = (last.ownerStatus || routine.process) && !delivery ? last.text || last.reason : "";
        body.appendChild(el("div", "why", [t("ui.next.auto.previous"), outcome, target, delivery, detail].filter(Boolean).join(" · ")));
      }
    }
    if (routine.outstandingReports) body.appendChild(el("div", "why", t("ui.next.auto.outstandingReports", {
      count: routine.outstandingReports.count, when: runWhen(routine.outstandingReports.at)
    })));
    if (routine === created && routine.paused && !routine.hold) body.appendChild(el("div", "why", t("ui.next.auto.createdPaused")));
    open.appendChild(el("span", "who", initial(routine.runnerId ? ownerName(routine.runnerId) : routine.name)));
    open.appendChild(body);
    open.addEventListener("click", function () { auto.open = auto.open === autoKey(routine) && auto.kind === routine.kind ? "" : autoKey(routine);
      auto.kind = routine.kind; auto.review = null; auto.history = null; auto.runs = null; autoHooksHide(); render(); });
    row.appendChild(open);
    var modeChip = autoModeChip(routine);
    if (modeChip) row.appendChild(modeChip);
    if (!timing.chip) row.appendChild(el("span", routine.paused ? "chip" : "chip-run", t(routine.paused ? "ui.next.auto.paused" : "ui.next.auto.on")));
    toggle.addEventListener("click", function () { routineSwitch(routine, function () { if (routine === created) auto.createdSlug = ""; reloadAuto(); }); });
    run.addEventListener("click", function () { routineRunNow(routine, run, function () { auto.runs = null; reloadAuto(); }); });
    if (routineRunsByHand(routine)) acts.appendChild(run);
    if (!timing.closed) acts.appendChild(toggle);
    row.appendChild(acts);
    list.appendChild(row);
    if (!expanded && auto.open === autoKey(routine) && (!auto.kind || auto.kind === routine.kind)) { expanded = true; auto.kind = routine.kind; list.appendChild(autoRuns(routine)); }
  });
  view.appendChild(list);
}
${NEXT_AUTO_HOOKS_JS}`;
