/**
 * The less common things done to a piece of work, on the rebuilt page (INV-1825): what it waits on
 * and what waits on it, setting its level and what it waits on by hand, keeping what it found as the
 * organisation's knowledge, and — under diagnostics — what the policy gate decided at each step.
 * Detail and diagnostics only: none of it is on a row or a card.
 */
export const NEXT_PANEL_MORE_JS = `
var gate = { forId: "", data: null, error: "" };

/** What it waits on and what waits on it; each opens that work. The list it waits on can be rewritten. */
function dependsBlock(task) {
  var waits = task.blockers || [], held = task.blocks || [];
  // Ending a task clears live waits. Its own last status transition records
  // the links it released. Never revive a wait from an earlier closure.
  var end = !liveDependency(task) && (task.history || []).slice().reverse().find(function (entry) { return entry.status; });
  var prior = end && end.status === task.status && end.cleared && end.cleared.blockedBy || [];
  if (!waits.length && !held.length && !prior.length) return null;
  var box = section(t("ui.next.deps.title")), line = function (label, ids) {
    if (!ids.length) return;
    var row = el("div", "fact"), links = el("span", "acts");
    ids.forEach(function (id) { var open = el("button", "act", id); open.addEventListener("click", function () { openPanel(id); }); links.appendChild(open); });
    row.appendChild(el("span", "why", label)); row.appendChild(links); box.appendChild(row);
  };
  var active = liveDependency(task), waiting = [], released = [];
  waits.forEach(function (row) { (active && liveDependency(row) ? waiting : released).push(row.id); });
  line(t("ui.next.deps.waitsOn"), waiting);
  line(t("ui.next.deps.prior"), released);
  line(t("ui.next.deps.atClose"), prior);
  line(t(active ? "ui.next.deps.heldBy" : "ui.next.deps.following"), held);
  return box;
}

/**
 * The background runs sent out for this work (INV-2676): how each stands, what it is called and what it did last. A run
 * is one execution under a conversation and is gone at a restart; the work is what somebody tracks. One opens where runs
 * are read — the inspector beside the conversation that sent it — and that says which work it belongs to.
 */
function forksBlock(task) {
  var forks = task.forks || [];
  if (!forks.length) return null;
  var box = section(t("ui.next.panel.forks", { n: forks.length })), list = el("div", "fork-strip");
  forks.forEach(function (fork) {
    var last = (fork.steps || [])[(fork.steps || []).length - 1] || {}, step = "ui.next.fork.step." + String(last.event || "").replace("fork.", "");
    var did = [fork.waitingFor || forkDisplay(fork).reason || (MSG[step] ? t(step) : ""), agoText(fork.lastAt)].filter(Boolean).join(" · ");
    list.appendChild(renderForkChip(fork, function () { openTaskFork(fork, task); }, did));
  });
  box.appendChild(list);
  return box;
}

/**
 * How far it may go alone, and what it waits on: set by hand, in the Diagnostics tab. The agent normally moves these, and
 * a status was never a person's word: what a person decides is said by the buttons at the panel's foot (INV-2189).
 */
function adjustBlock(task) {
  var box = section(t("ui.next.adjust.title")), body = el("div", "fold-body"), waits = el("input"), save = el("button", "act", t("ui.next.settings.save"));
  var option = function (select, value, text, chosen) { var node = el("option", "", text); node.value = value; node.selected = chosen; select.appendChild(node); };
  var labelled = function (text, control) { var label = el("label", "", text); label.appendChild(control); return label; };
  var over = task.status === "done" || task.status === "dropped";
  // Finished work has nothing left to adjust; what it found can still be proposed, where there is an organisation to propose it to.
  var knowledge = isOrganisation() && canOperateInstallation();
  if (over && !knowledge) return null;
  box.appendChild(body);
  var level = null;
  if (task.level && !over) {
    level = el("select");
    [1, 2, 3, 4, 5].forEach(function (value) { option(level, String(value), "L" + value, value === task.level); });
    body.appendChild(labelled(t("ui.next.manage.level"), level));
  }
  waits.value = (task.blockedBy || []).join(", "); waits.placeholder = t("ui.next.deps.placeholder");
  if (!over) { body.appendChild(labelled(t("ui.next.deps.prerequisites"), waits)); body.appendChild(el("div", "why", t("ui.next.deps.waitsWhy"))); }
  save.addEventListener("click", function () {
    // What is sent is what differs from what the work holds when the save's turn comes, not from what this form was drawn with:
    // an earlier save may still be on its way, and what it leaves is what this one changes (page-read.ts, third rule; INV-3883).
    var want = { level: level ? Number(level.value) : null, waits: waits.value.trim() }, left = null;
    writeNext(slotIn(panel, "adjustSlot"), function () {
      var held = panel.adjusted && panel.adjusted.id === task.id ? panel.adjusted : { id: task.id, level: task.level, waits: (task.blockedBy || []).join(", ") }, change = {};
      if (want.level !== null && want.level !== held.level) change.level = want.level;
      if (want.waits !== held.waits) change.blockedBy = want.waits;
      if (!Object.keys(change).length) return null;
      left = { id: task.id, level: want.level !== null ? want.level : held.level, waits: want.waits };
      return postJson("/api/tasks/update", Object.assign({ id: task.id }, change));
    }, { whole: function () { panel.adjusted = left; },
      done: function () { toast(t("ui.next.settings.saved2")); loadPanel(); readAgain(["attention", "state"], task.id); }, failed: failed });
  });
  if (!over) body.appendChild(save);
  if (knowledge) {
    var receipts = el("button", "act", t("ui.next.archive.receipts")), records = el("div", "fold-body");
    receipts.addEventListener("click", function () {
      if (records.children.length) { records.hidden = !records.hidden; return; }
      receipts.disabled = true;
      getJson("/api/org-knowledge/receipts?task=" + encodeURIComponent(task.id)).then(function (got) {
        receipts.disabled = false; records.replaceChildren();
        (got.receipts || []).forEach(function (r) {
          records.appendChild(el("p", "guidance", (r.at || "").slice(0, 10) + " · " + r.by + " · " + r.decision + (r.because ? " — " + r.because : "")));
          var propose = el("button", "act", t("ui.next.manage.promote"));
          propose.addEventListener("click", function () {
            var words = el("textarea"), offer = el("button", "act-primary", t("ui.next.manage.promoteSend"));
            words.value = r.decision; words.setAttribute("aria-label", t("ui.next.manage.promoteWhat"));
            offer.addEventListener("click", function () {
              if (!words.value.trim()) { words.focus(); return; }
              offer.disabled = true;
              postJson("/api/org-knowledge/promote", { receipt: r.id, task: task.id, scope: "org", text: words.value.trim() }).then(function () {
                words.remove(); offer.remove(); toast(t("ui.next.manage.promoted"));
              }, function (error) { offer.disabled = false; failed(error); });
            });
            propose.replaceWith(words, offer);
          });
          records.appendChild(propose);
        });
        if (!got.receipts.length) records.appendChild(el("p", "why", t("ui.next.archive.empty")));
      }, function (error) { receipts.disabled = false; failed(error); });
    });
    body.appendChild(receipts); body.appendChild(records);
  }
  if (task.status === "done" && knowledge) {
    // What a finished piece of work found, proposed as something the whole organisation knows; an admin's to do, reviewed before anybody reads it.
    var keep = el("button", "act", t("ui.next.manage.promote")), form = el("div", "fold-body"), key = "promote:" + task.id;
    // The proposal is the person's own sentence, resting on this work and what it delivered: nothing is proposed that they did not read first.
    var say = el("textarea"), send = el("button", "act-primary", t("ui.next.manage.promoteSend")), no = el("button", "act", t("ui.next.auto.cancel")), row = el("div", "acts");
    say.rows = 3; say.placeholder = t("ui.next.manage.promoteHint");
    form.appendChild(el("div", "", t("ui.next.manage.promoteWhat")));
    form.appendChild(say);
    form.appendChild(el("div", "why", t((task.deliverables || []).length ? "ui.next.manage.promoteRestsFiles" : "ui.next.manage.promoteRests", { title: task.title, n: (task.deliverables || []).length })));
    form.appendChild(el("div", "why", t("ui.next.manage.promoteThen")));
    form.hidden = !store.ui.forms[key]; keep.hidden = !form.hidden;
    keep.addEventListener("click", function () { store.ui.forms[key] = true; form.hidden = false; keep.hidden = true; if (say.focus) say.focus(); });
    no.addEventListener("click", function () { delete store.ui.forms[key]; form.hidden = true; keep.hidden = false; });
    send.addEventListener("click", function () {
      if (!say.value.trim()) { if (say.focus) say.focus(); return; }
      send.disabled = true;
      postJson("/api/org-knowledge/promote", { scope: "org", task: task.id, text: say.value.trim() }).then(function () {
        delete store.ui.forms[key]; form.hidden = true; keep.hidden = false; say.value = ""; send.disabled = false; toast(t("ui.next.manage.promoted"));
      }, function (error) { send.disabled = false; failed(error); });
    });
    row.appendChild(send); row.appendChild(no); form.appendChild(row);
    body.appendChild(keep); body.appendChild(form);
  }
  return box;
}

/** What the policy gate decided, step by step: counts first, the steps it stopped or asked about under them. */
function gateBlock(task) {
  var box = section(t("ui.next.gate.title"));
  if (gate.forId !== task.id) {
    gate.forId = task.id; gate.data = null; gate.error = "";
    getJson("/api/tasks/gate?task=" + encodeURIComponent(task.id)).then(function (got) { if (gate.forId === task.id) { gate.data = got; renderPanel(); } }, function (error) {
      if (gate.forId === task.id) { gate.error = error.message; renderPanel(); }
    });
  }
  if (gate.error) { box.appendChild(el("p", "why", gate.error)); return box; }
  if (!gate.data) { box.appendChild(el("p", "why", t("ui.next.auto.reading"))); return box; }
  var counts = gate.data.counts || {};
  box.appendChild(el("div", "ids", t("ui.next.gate.counts", { allowed: counts.allowed || 0, asked: counts.asked || 0, waiting: counts.waiting || 0, refused: counts.refused || 0, unchecked: gate.data.unchecked || 0 })));
  (gate.data.steps || []).filter(function (step) { return step.gate && step.gate.verdict !== "allowed"; }).slice(0, 40).forEach(function (step) {
    var row = el("div", "fact");
    row.appendChild(el("span", "why", (step.at ? clock(step.at) + " · " : "") + step.name + " · " + clip(step.detail, 80)));
    row.appendChild(el("span", step.gate.verdict === "refused" ? "bad" : "", step.gate.verdict + (step.gate.basis ? " · " + step.gate.basis : "")));
    box.appendChild(row);
  });
  if (gate.data.earlier) box.appendChild(el("p", "why", t("ui.next.more", { n: gate.data.earlier })));
  return box;
}
`;
