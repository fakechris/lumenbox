/** Record work through the same task board and target checks as other web clients. */
export const CREATE_WORK_JS = `
function createWorkDialog() {
  if (!canDriveAgents()) return;
  var dialog = el("dialog", "create-work"), form = el("form"), title = el("input"), detail = el("textarea"), agent = el("select");
  var heading = el("h2", "", t("ui.next.work.create")), error = el("p", "setting-error");
  dialog.setAttribute("aria-label", heading.textContent); error.setAttribute("role", "alert");
  title.required = true; title.maxLength = 200; detail.rows = 4;
  var option = el("option", "", t("ui.next.work.unassigned")); option.value = ""; agent.appendChild(option);
  Object.keys(next.agents).forEach(function (id) {
    var row = el("option", "", agentName(id)); row.value = id; agent.appendChild(row);
  });
  var actions = el("div", "acts"), close = el("button", "act", t("ui.next.act.close")), save = el("button", "act", t("ui.next.work.create"));
  close.type = "button"; close.onclick = function () { dialog.close(); };
  save.type = "submit"; actions.append(close, save);
  form.append(heading, labelled(t("ui.next.work.subject"), title), labelled(t("ui.next.work.details"), detail),
    labelled(t("ui.next.work.assignee"), agent), el("p", "why", t("ui.next.work.recordHint")), error, actions);
  form.onsubmit = function (event) {
    event.preventDefault();
    if (save.disabled || !canDriveAgents()) return;
    if (!title.value.trim()) { title.value = ""; title.reportValidity(); return; }
    var body = { title: title.value.trim(), description: detail.value.trim() };
    if (agent.value) body.assigneeId = agent.value;
    save.disabled = close.disabled = title.disabled = detail.disabled = agent.disabled = true;
    error.textContent = "";
    postJson("/api/tasks", body).then(function (got) {
      dialog.close();
      $("work-find").value = ""; next.search = ""; next.found = null;
      // An open panel carries actions for its task. Never leave those beside the new receipt.
      if (panel.taskId) { closePanel(); openPanel(got.task.id); }
      readAgain(["tasks"], got.task.id);
      toast(t("ui.next.work.recorded", { id: got.task.id }));
    }, function (err) {
      save.disabled = close.disabled = title.disabled = detail.disabled = agent.disabled = false;
      error.textContent = err.message || String(err);
    });
  };
  dialog.oncancel = function (event) { if (save.disabled) event.preventDefault(); };
  dialog.onclose = function () { dialog.remove(); };
  dialog.appendChild(form); document.body.appendChild(dialog); dialog.showModal(); title.focus();
}
`;
