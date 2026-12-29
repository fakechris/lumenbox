/**
 * Stopping a piece of work from its panel (INV-2741, docs/121 §6). Not a primary button: it is in the work's "…" menu,
 * and the composer's Stop, which interrupts one turn, is a different act (next-stop-ui.ts).
 *
 * Pressed, it reads the server's cancellation preview and says what stopping does for this work, in words: what it cuts
 * off ("1 background run, 1 approval waiting for you"), what does not stop or come back, which routines run again where
 * the work holds its conversation, and that it cannot be resumed. When nothing is running and nothing waits, it stops at
 * once and says what ended; when something would be cut off, that list is the confirmation. Everyone who may stop the
 * work gets the same preview and the same cancellation; the server decides who that is (work-control-routes.ts).
 *
 * Stopping one background run from its inspector says what becomes of what it found and of the work it served.
 */
export const NEXT_STOP_WORK_JS = `
// A preview's kinds, grouped as a person counts them; the order is the order they are said in.
var STOP_WORK_GROUPS = { pause: "approval", job: "command", "host-command": "command", orchestrate: "plan", "ext-job": "extension", reminder: "followUp",
  "job-wake": "followUp", "model-route": "access", route: "access" };
var STOP_WORK_ORDER = ["fork", "approval", "question", "message", "command", "delegate", "plan", "task", "extension", "followUp", "secret", "desktop", "access", "other"];
function stopWorkGroup(kind) { return STOP_WORK_GROUPS[kind] || (STOP_WORK_ORDER.indexOf(kind) >= 0 ? kind : "other"); }

/** What stopping cuts off, as words: the running turns by whose they are, then each group counted. The work's own card is not on it. */
function stopWorkCuts(preview, taskId) {
  var counts = {}, said = [];
  (preview.resources || []).forEach(function (row) {
    if (row.kind === "task" && row.id === taskId) return;
    if (row.kind === "turn") {
      var who = (preview.participants || []).filter(function (one) { return one.id === row.agentId; })[0];
      said.push(t("ui.next.stopWork.cut.turn", { name: (who && who.name) || agentName(row.agentId) }));
      return;
    }
    var group = stopWorkGroup(row.kind);
    counts[group] = (counts[group] || 0) + 1;
  });
  STOP_WORK_ORDER.forEach(function (group) {
    if (!counts[group]) return;
    said.push(group === "access" || group === "desktop" ? t("ui.next.stopWork.cut." + group) : tCount("ui.next.stopWork.cut." + group, counts[group]));
  });
  return said;
}

/** What does not stop or come back; and, where the work holds its conversation, the routines that run there again. */
function stopWorkKeeps(preview) {
  var keeps = [t("ui.next.stopWork.keep.sent"), t("ui.next.stopWork.keep.outside"), t("ui.next.stopWork.keep.others")];
  if ((preview.resumes || []).length) keeps.push(t("ui.next.stopWork.keep.resumes", { names: preview.resumes.join(", ") }));
  return keeps;
}

/** Whether this person may stop it: as the server decides — an admin, or who the board lets drop it, never a viewer. */
function mayStopWork(task) {
  if (canOperateInstallation()) return true;
  var me = (settings.me && settings.me.identity) || "web";
  return task.requester !== "host" && canDriveAgents() && (task.requester === me || task.reviewerId === me);
}

/** The work's "…" menu, with Stop in it. */
function stopWorkMenu(task, acts) {
  var split = el("span", "split-act"), more = el("button", "act", "…"), menu = el("div", "split-menu"), item = el("button", "", t("ui.next.stopWork.item"));
  more.type = "button"; item.type = "button";
  more.setAttribute("aria-label", t("ui.next.stopWork.more")); item.setAttribute("role", "menuitem");
  // Whether the menu is open is held in the store: a redraw of the panel while it is open draws it open (04-F5).
  var key = "more:" + task.id;
  wireSplitMenu(more, menu, !!store.ui.forms[key], function (open) { if (open) store.ui.forms[key] = true; else delete store.ui.forms[key]; });
  item.addEventListener("click", function () { menu.hidden = true; delete store.ui.forms[key]; stopWorkStart(task, acts); });
  menu.appendChild(item);
  split.appendChild(more); split.appendChild(menu);
  return split;
}

/** Reads the preview; stops at once when it cuts nothing off, else puts what it cuts off in place of the buttons. */
function stopWorkStart(task, acts) {
  // One preview per press: pressed again while it is on its way, nothing more is asked, so the stop it may lead to is sent once.
  var slot = slotIn(store.ui, "read:stop:" + task.id), path = "/api/work-control/preview?taskId=" + encodeURIComponent(task.id);
  if (readAsking(slot, path)) return;
  readLatest(slot, path, function (preview) {
    var cuts = preview.cancelled ? [] : stopWorkCuts(preview, task.id); // already cancelled: nothing left to cut off
    if (!preview.legacy && !cuts.length) { stopWorkSend(task, preview, cuts); return; }
    store.ui.forms["stopWork:" + task.id] = { preview: preview, cuts: cuts };
    acts.replaceChildren(stopWorkConfirm(task, preview, cuts));
    if (acts.isConnected === false) render(); // the panel was drawn again meanwhile: the confirmation goes where the person is looking
  }, failed);
}
/** The confirmation the person has open for this work, drawn again in place of the buttons. */
function stopWorkHeld(task, acts) {
  var held = store.ui.forms["stopWork:" + task.id];
  if (held) acts.replaceChildren(stopWorkConfirm(task, held.preview, held.cuts));
}

function stopUnlinked(task) {
  var box = el("div", "needbox"), row = el("div", "acts"), back = el("button", "act", t("ui.wc.back"));
  var unassigned = !task.workRoot && nextStateOf(task).key === "unassigned";
  box.appendChild(el("p", "", t(unassigned ? "ui.next.archive.unassigned" : "ui.next.archive.unlinked")));
  function close() { delete store.ui.forms["stopWork:" + task.id]; }
  back.addEventListener("click", function () { close(); renderPanel(); }); row.appendChild(back);
  if (task.requester !== "host") {
    var drop = el("button", "act", t("ui.next.archive.drop"));
    drop.addEventListener("click", function () { close(); updateTask(task.id, { status: "dropped" }, t("ui.next.archive.closed")); });
    row.appendChild(drop);
  }
  box.appendChild(row);
  if (unassigned || !canOperateInstallation()) return box;
  var pause = el("button", "act-danger", t("ui.wc.pauseSelected")), selected = new Set();
  pause.disabled = true;
  box.appendChild(el("p", "why", t("ui.wc.legacy")));
  Object.keys(next.agents).forEach(function (id) {
    var label = el("label", "acts"), check = el("input"); check.type = "checkbox";
    check.addEventListener("change", function () {
      if (check.checked) selected.add(id); else selected.delete(id);
      pause.disabled = !selected.size || selected.size > 100;
    });
    label.appendChild(check); label.appendChild(el("span", "", next.agents[id].name + " (" + id + ")")); box.appendChild(label);
  });
  box.appendChild(el("p", "why", t("ui.wc.queueWarning"))); box.appendChild(pause);
  pause.addEventListener("click", function () {
    if (pause.disabled || !selected.size) return;
    box.querySelectorAll("button,input").forEach(function (control) { control.disabled = true; });
    postJson("/api/work-control/pause-members", { agents: Array.from(selected) }).then(function (got) {
      var problems = (got.failures || []).map(function (f) { return f.agentId; });
      (got.results || []).forEach(function (r) { if ((r.result.errors || []).length) problems.push(r.agentId); });
      (got.nativeStops || []).forEach(function (r) { if (r.state !== "confirmed") problems.push(r.id); });
      close(); toast(t("ui.wc.paused") + got.paused.join(", ") + (problems.length ? " · " + t("ui.wc.unconfirmed") + " " + problems.join(", ") : ""));
      if (panel.task && panel.taskId === task.id) renderPanel();
      refresh();
    }, function (error) { if (panel.task && panel.taskId === task.id) renderPanel(); failed(error); });
  });
  return box;
}

function stopWorkConfirm(task, preview, cuts) {
  if (preview.legacy) return stopUnlinked(task);
  var box = el("div", "needbox"), list = el("ul"), keeps = el("ul"), row = el("div", "acts");
  box.setAttribute("data-stop-work", task.id);
  box.appendChild(el("b", "", t("ui.next.stopWork.ask", { title: task.title })));
  box.appendChild(el("div", "why", t("ui.next.stopWork.ends")));
  cuts.forEach(function (line) { list.appendChild(el("li", "", line)); });
  box.appendChild(list);
  // What becomes of what was waiting: said only for what this work has.
  var after = {};
  (preview.resources || []).forEach(function (row) { var group = stopWorkGroup(row.kind); if ((group === "question" || group === "approval" || group === "task") && row.id !== task.id) after[group] = true; });
  var afterWords = ["question", "approval", "task"].filter(function (group) { return after[group]; }).map(function (group) { return t("ui.next.stopWork.after." + group); });
  if (afterWords.length) box.appendChild(el("div", "why", afterWords.join(" ")));
  box.appendChild(el("div", "why", t("ui.next.stopWork.keepsHead")));
  stopWorkKeeps(preview).forEach(function (line) { keeps.appendChild(el("li", "", line)); });
  box.appendChild(keeps);
  box.appendChild(el("div", "", t("ui.next.stopWork.final")));
  var confirm = el("button", "act-danger", t("ui.next.stopWork.confirm")), keep = el("button", "act", t("ui.next.stopWork.keep"));
  confirm.addEventListener("click", function () { confirm.disabled = true; stopWorkSend(task, preview, cuts); });
  keep.addEventListener("click", function () { delete store.ui.forms["stopWork:" + task.id]; renderPanel(); });
  row.appendChild(confirm); row.appendChild(keep);
  box.appendChild(row);
  return box;
}

/** Stops it and says what ended. A work with no root to cancel (an old record) is dropped on the board; nothing of it is running. */
function stopWorkSend(task, preview, cuts) {
  delete store.ui.forms["stopWork:" + task.id];
  var said = cuts.length ? t("ui.next.stopWork.ended", { title: task.title, what: cuts.join(", ") }) : t("ui.next.stopWork.endedNothing", { title: task.title });
  if ((preview.resumes || []).length) said += " " + t("ui.next.stopWork.resumed", { names: preview.resumes.join(", ") });
  if (!preview.token && task.requester !== "host") { updateTask(task.id, { status: "dropped" }, said); return; }
  postJson("/api/work-control/cancel", { taskId: task.id, token: preview.token || "" }).then(function () { toast(said); loadPanel(); readAgain(["attention", "state"], task.id); }, failed);
}

/** What stopping one background run does: what it found, the work it served, its branch, and that it cannot be resumed. */
function forkStopWords(fork, agentName, workTitle) {
  return [t("ui.next.stopWork.fork.findings", { agent: agentName }),
    workTitle ? t("ui.next.stopWork.fork.work", { work: workTitle }) : t("ui.next.stopWork.fork.chat"),
    fork.worktreeBranch ? t("ui.next.stopWork.fork.branch", { branch: fork.worktreeBranch }) : "",
    t("ui.next.stopWork.fork.final")].filter(Boolean).join(" ");
}
`;
