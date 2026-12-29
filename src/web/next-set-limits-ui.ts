/**
 * The team's settings on the rebuilt page (INV-1825), second half: the ceilings an admin puts on each
 * agent — how many unprompted messages it may send in a day, how much it may spend in a day and in
 * one waking — how many failures in a row pause an automation, and whether what agents want to share
 * as team memory waits for a person first.
 */
export const NEXT_SET_LIMITS_JS = `
var limits = { push: null, spend: null, pauseAfter: null, review: null, hook: null, hookSecret: "", error: "" };

function loadLimits() {
  limits.error = "";
  var also = function (path, keep) {
    readLatest(slotIn(limits, "read:" + path), path, function (got) { keep(got); if (next.view === "settings") render(); }, function (error) {
      limits.error = (error && error.message) || String(error);
      if (next.view === "settings") render();
    });
  };
  also("/api/agents/push-budget", function (got) { limits.push = got.agents || {}; });
  also("/api/agents/spend-limits", function (got) { limits.spend = got; });
  also("/api/schedules/pause-after", function (got) { limits.pauseAfter = got.pauseAfter; });
  also("/api/memory/team-review", function (got) { limits.review = got; });
  also("/api/help-webhook", function (got) { limits.hook = got; });
}

/** A number typed into a limit: empty means "no limit of its own" (null), anything else a number, and nonsense is refused before it is sent. */
function limitValue(text) {
  var trimmed = String(text || "").trim();
  if (trimmed === "") return { ok: true, value: null };
  var number = Number(trimmed);
  return isFinite(number) && number >= 0 ? { ok: true, value: number } : { ok: false };
}

function adminAlertDetail(id) {
  var dialog = el("dialog", "admin-alert"), heading = el("h2", "group", t("ui.next.alerts.title"));
  dialog.setAttribute("aria-label", heading.textContent);
  var close = el("button", "act", t("ui.next.act.close")), refreshAlert = el("button", "act", t("ui.next.alerts.refresh"));
  var body = el("div", "");
  dialog.append(close, refreshAlert, heading, body);
  close.onclick = function () { dialog.close(); };
  dialog.onclose = function () {
    dialog.remove();
    var url = new URL(location.href);
    if (url.searchParams.get("adminAlert") === id) {
      url.searchParams.delete("adminAlert"); history.replaceState(history.state, "", url.href);
    }
  };
  document.body.appendChild(dialog); dialog.showModal();
  function read() {
    refreshAlert.disabled = true;
    body.replaceChildren(el("p", "why", t("ui.next.calls.loading")));
    getJson("/api/agents/spend-limits").then(function (got) {
      if (!dialog.open) return;
      var rows = got.notices && got.notices.recent || [], item = rows.find(function (r) { return r.id === id; });
      if (!item) { body.textContent = t("ui.next.alerts.missing"); return; }
      body.replaceChildren();
      rows.filter(function (r) { return r.id === id || (item.turnId && r.agentId === item.agentId && r.turnId === item.turnId); }).forEach(function (r) {
        body.appendChild(el("strong", "", new Date(r.at).toLocaleString()));
        body.appendChild(el("p", "alert-text", r["{{@locale}}"] || r.en));
        r.deliveries.forEach(function (d) { body.appendChild(el("div", "why", d.person + " · " + d.door + " · " + t("ui.next.alerts." + d.status))); });
      });
      if (item.turnId && item.conversation && item.agentId) {
        var calls = el("button", "act", t("ui.next.calls.open")), panel = el("div", "call-records");
        calls.type = "button"; panel.hidden = true; body.append(calls, panel);
        calls.onclick = function () { showModelCalls(calls, item, item.agentId); };
        calls.click();
      }
    }, function () { body.textContent = t("ui.next.alerts.error"); }).finally(function () { refreshAlert.disabled = false; });
  }
  refreshAlert.onclick = read;
  read();
}

function adminAlertOptions(box, notices) {
  if (!notices) return;
  if (notices.unavailable) { box.appendChild(el("p", "why", t("ui.next.alerts.error"))); return; }
  box.appendChild(el("h3", "group", t("ui.next.alerts.title")));
  box.appendChild(el("p", "why", t("ui.next.alerts.desc")));
  notices.targets.forEach(function (target) {
    var choice = selectOf([["all", t("ui.next.alerts.all")], ["limits", t("ui.next.alerts.limits")], ["off", t("ui.next.alerts.off")]], target.level);
    choice.onchange = function () {
      choice.disabled = true;
      postJson("/api/agents/spend-limits", { notice: { key: target.key, level: choice.value } }, undefined, {keepEdits:true})
        .then(function () { toast(t("ui.next.settings.saved2")); loadLimits(); }, function (error) { failed(error); loadLimits(); });
    };
    box.appendChild(labelled(target.person + " · " + target.door, choice));
  });
  var feed = el("details", "fold");
  feed.appendChild(el("summary", "", t("ui.next.alerts.recent")));
  if (!notices.recent.length) feed.appendChild(el("p", "why", t("ui.next.alerts.empty")));
  notices.recent.forEach(function (r) {
    var link = el("button", "act", new Date(r.at).toLocaleString() + " · " + r.id.slice(0, 8) + " · " + (r["{{@locale}}"] || r.en).split("\\n")[0]);
    link.onclick = function () { adminAlertDetail(r.id); };
    feed.appendChild(link);
  });
  box.appendChild(feed);
}

// A redrawn text field gets its draft back programmatically. The browser no longer
// emits change on blur for that value. Commit on a real departure, never on redraw.
function limitField(input, key, save) {
  input.dataset.editKey = "limit:" + key;
  if (!save) return; // A grouped form commits explicitly, never on blur.
  var restored = false;
  input.afterDraftRestore = function () { restored = true; };
  function commit() {
    if (next.keptView) return; // Chromium can fire change during replaceChildren.
    restored = false;
    save();
  }
  input.addEventListener("change", commit);
  input.addEventListener("blur", function () { if (restored) commit(); });
  input.addEventListener("keydown", function (event) {
    if (restored && event.key === "Enter" && !event.isComposing) { event.preventDefault(); input.blur(); }
  });
}

// One write acknowledges only the submitted value, even while another limit on this agent is edited.
function saveLimit(input, request, reload) {
  var submitted = new Map([].concat(input).map(function (node) { return [node.dataset.editKey, node.value]; }));
  request.then(function () { toast(t("ui.next.settings.saved2")); }, failed).finally(function () {
    document.querySelectorAll("#view [data-edit-key]").forEach(function (current) {
      if (submitted.get(current.dataset.editKey) === current.value) delete current.dataset.edited;
    });
    (reload || loadLimits)();
  });
}

function limitsBlock() {
  if (limits.push === null && limits.spend === null) return null;
  var box = el("section", "setting"), head = el("div", "setting-head"), left = el("div", "setting-head-left"), spend = (limits.spend && limits.spend.agents) || {}, push = limits.push || {};
  left.appendChild(el("h2", "group", t("ui.next.limits.title")));
  head.appendChild(left); box.appendChild(head);
  var server = !!limits.spend;
  if (server) adminAlertOptions(box, limits.spend.notices);
  if (server && isOrganisation()) box.appendChild(el("p", "why", t("ui.next.limits.scopes")));
  box.appendChild(el("p", "why", t(server ? "ui.next.limits.alerts" : "ui.next.limits.note")));
  Object.keys(next.agents).map(function (id) { return next.agents[id]; }).forEach(function (agent) {
    var fold = el("details", "fold"), body = el("div", "fold-body"), mine = spend[agent.id] || {}, sent = push[agent.id] || {}, caps = mine.limits || {};
    var alerts = mine.budgetMode !== "stop";
    var said = t("ui.next.limits.today", { spent: (mine.spent || 0).toFixed(2), sent: sent.sent || 0 }) + (mine.pausedAt ? " · " + t("ui.next.limits.paused") : "");
    fold.appendChild(el("summary", "", agent.name + " · " + said));
    var field2 = function (name, said, value, send) {
      var input = el("input");
      input.value = value === null || value === undefined ? "" : String(value); input.inputMode = "decimal";
      limitField(input, "agent:" + agent.id + ":" + name, function () {
        var read = limitValue(input.value);
        if (!read.ok) { input.focus(); toast(t("ui.next.limits.number")); return; }
        if (send !== sendPush && (read.value === null || read.value <= 0)) { input.value = String(value); toast(t("ui.next.alerts.positive")); return; }
        saveLimit(input, send(read.value));
      });
      body.appendChild(labelled(said, input));
    };
    field2("perDay", t(alerts ? "ui.next.limits.dayAlert" : "ui.next.limits.perDay"), caps.perDay, function (value) { return postJson("/api/agents/spend-limits", { id: agent.id, perDay: value }); });
    field2("perWake", t(alerts ? "ui.next.limits.wakeAlert" : "ui.next.limits.perWake"), caps.perWake, function (value) { return postJson("/api/agents/spend-limits", { id: agent.id, perWake: value }); });
    if (server) {
      field2("perDayTokens", t("ui.next.alerts.day"), caps.perDayTokens, function (value) { return postJson("/api/agents/spend-limits", { id: agent.id, perDayTokens: value }); });
      field2("perWakeTokens", t("ui.next.alerts.wake"), caps.perWakeTokens, function (value) { return postJson("/api/agents/spend-limits", { id: agent.id, perWakeTokens: value }); });
      body.appendChild(el("p", "why", t("ui.next.alerts.equiv")));
      var stops = el("input"), stopLabel = el("label", "tool");
      stops.type = "checkbox"; stops.checked = !alerts;
      stops.addEventListener("change", function () {
        postJson("/api/agents/spend-limits", { id: agent.id, budgetMode: stops.checked ? "stop" : "alert" })
          .then(function () { toast(t("ui.next.settings.saved2")); loadLimits(); }, function (error) { failed(error); loadLimits(); });
      });
      stopLabel.appendChild(stops); stopLabel.appendChild(document.createTextNode(" " + t("ui.next.limits.stops"))); body.appendChild(stopLabel);
    }
    function sendPush(value) { return postJson("/api/agents/push-budget", { id: agent.id, perDay: value }); }
    field2("push", t("ui.next.limits.pushes"), sent.perDay, sendPush);
    if ((mine.unpricedModels || []).length) body.appendChild(el("p", "why", t("ui.next.spend.unpriced", { models: mine.unpricedModels.join(", ") })));
    fold.appendChild(body); box.appendChild(fold);
  });
  // The emergency ceiling (INV-3002): off unless an Admin sets it; the one spend line that stops work on an organisation.
  if (limits.spend) {
    var ceiling = limits.spend.ceiling || {};
    box.appendChild(el("p", "why", t("ui.next.limits.ceilingNote")));
    [["budgetTokens", t("ui.next.limits.ceilingAll")], ["perAgentBudgetTokens", t("ui.next.limits.ceilingAgent")]].forEach(function (pair) {
      var input = el("input");
      input.dataset.ceiling = pair[0];
      input.value = ceiling[pair[0]] === undefined ? "" : String(ceiling[pair[0]]); input.inputMode = "numeric";
      limitField(input, "ceiling:" + pair[0], function () {
        var read = limitValue(input.value), asked = {};
        if (!read.ok) { input.focus(); toast(t("ui.next.limits.number")); return; }
        asked[pair[0]] = read.value;
        saveLimit(input, postJson("/api/agents/spend-limits", { ceiling: asked }, undefined, { keepEdits: true }));
      });
      box.appendChild(labelled(pair[1], input));
    });
  }
  if (limits.pauseAfter !== null) {
    var after = el("input");
    after.value = String(limits.pauseAfter); after.inputMode = "numeric";
    limitField(after, "pauseAfter", function () {
      var read = limitValue(after.value);
      if (!read.ok || read.value === null) { after.focus(); toast(t("ui.next.limits.number")); return; }
      saveLimit(after, postJson("/api/schedules/pause-after", { pauseAfter: read.value }));
    });
    box.appendChild(labelled(t("ui.next.limits.pauseAfter"), after));
  }
  return box;
}

/** What agents want every agent to remember: with the switch on, each line waits here for a person. */
function memoryReviewBlock() {
  if (!limits.review) return null;
  var box = el("section", "setting"), head = el("div", "setting-head"), left = el("div", "setting-head-left"), on = el("input"), label = el("label", "tool"), pending = limits.review.pending || [];
  left.appendChild(el("h2", "group", t("ui.next.limits.review")));
  if (pending.length) {
    var chip = el("span", "chip", t("ui.next.team.pendingCount", { n: pending.length }));
    chip.classList.add("need"); left.appendChild(chip);
  }
  head.appendChild(left); box.appendChild(head);
  on.type = "checkbox"; on.checked = !!limits.review.on;
  on.addEventListener("change", function () { postJson("/api/memory/team-review/setting", { on: on.checked }).then(loadLimits, function (error) { failed(error); loadLimits(); }); });
  label.appendChild(on); label.appendChild(document.createTextNode(" " + t("ui.next.limits.reviewOn"))); box.appendChild(label);
  pending.forEach(function (line) {
    var item = el("div", "fact"), text = el("span", ""), acts = el("span", "acts");
    text.appendChild(el("div", "", line.text)); text.appendChild(el("div", "why", (line.writerName || "") + " · " + new Date(line.at).toLocaleString()));
    [["approved", t("ui.next.act.approve")], ["rejected", t("ui.next.act.deny")]].forEach(function (pair) {
      var go = el("button", "act", pair[1]);
      go.addEventListener("click", function () {
        postJson("/api/memory/team-review/decide", { writer: line.writer, version: line.version, decision: pair[0] }).then(loadLimits, function (error) { failed(error); loadLimits(); });
      });
      acts.appendChild(go);
    });
    item.appendChild(text); item.appendChild(acts); box.appendChild(item);
  });
  return box;
}
`;
