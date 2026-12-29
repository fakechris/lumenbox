/**
 * An agent's own page in the rebuilt view (INV-1825): who it is, what it may use, and the few things
 * a person does to an agent — rename it, change what it is for, pause it, let it go. Also how a new
 * one is made. Opened from the agent's name; never part of the default surface.
 */
export const NEXT_MEMBER_JS = `
var member = { id: "", creating: false, way: "", boxId: "", allTools: [], open: "" };

function field(labelText, value, multiline) {
  var label = el("label", "", labelText), input = el(multiline ? "textarea" : "input");
  // What the field started with is its default too: the Esc check compares against it, so a prefilled field is not a draft (INV-2822).
  input.defaultValue = value || "";
  input.value = value || "";
  label.appendChild(input);
  return { label: label, input: input };
}

function toolPicker(selected) {
  var box = el("div", "toolgrid"), boxes = [];
  member.allTools.forEach(function (name) {
    var label = el("label", "tool"), check = el("input");
    check.type = "checkbox"; check.value = name; check.checked = selected === null || selected === undefined || selected.indexOf(name) >= 0;
    label.appendChild(check); label.appendChild(document.createTextNode(" " + name));
    boxes.push(check); box.appendChild(label);
  });
  return { node: box, value: function () { return boxes.filter(function (check) { return check.checked; }).map(function (check) { return check.value; }); } };
}

/** The sandboxes a new agent may go in, as the sidebar has them, each with why it cannot take one now (agent-target.ts, INV-2420). */
function targetChoices() {
  return mySandboxes(boxesKnown()).filter(function (box) { return box.id; }).map(function (box) {
    var row = { id: box.id, title: sandboxTitle(box), state: box.state, yours: box.yours, connected: box.state === "ready", box: box };
    row.refused = targetRefusalOf(row, boxes.own);
    return row;
  });
}

/**
 * Where the new agent goes, on one line under the panel's title (INV-2420): the person's own sandbox, whatever agent is
 * open, unless they choose another. More than one sandbox that can take it: a plain select, with the ones that cannot
 * shown greyed with why. One: the line alone. The chosen one not running: said, with the button that starts it, and
 * nothing is made until it runs (memberTargetReady).
 */
function memberTarget() {
  var choices = targetChoices(), line = el("div", "member-target"), usable = choices.filter(function (row) { return !row.refused; });
  var find = function () { return choices.filter(function (row) { return row.id === member.boxId && !row.refused; })[0]; }, chosen = find();
  if (!chosen) { member.boxId = defaultTargetOf(choices, boxes.own); chosen = find(); }
  line.dataset.key = JSON.stringify([member.boxId, boxes.starting, choices.map(function (row) { return row.id + row.state; })]);
  if (!chosen) return line;
  if (usable.length > 1) {
    var label = el("label", "", t("ui.next.new.where")), pick = el("select");
    choices.forEach(function (row) {
      var option = el("option", "", row.refused ? t("ui.next.new.whereNot", { box: row.title, state: t("ui.first.state." + row.state) }) : row.title);
      option.value = row.id; option.disabled = !!row.refused; pick.appendChild(option);
    });
    pick.value = member.boxId;
    pick.addEventListener("change", function () { member.boxId = pick.value; memberTargetRedraw(true); });
    label.appendChild(pick); line.appendChild(label);
  } else line.appendChild(el("span", "", chosen.yours ? t("ui.next.new.inYours") : t("ui.next.new.in", { box: chosen.title })));
  if (chosen.state !== "ready") {
    var act = chosen.state === "preparing" ? undefined : sandboxActOf(chosen.box), why = el("div", "needbox", t("ui.next.new.notReady", { box: chosen.title, state: t("ui.first.state." + chosen.state) }));
    if (act) {
      var press = el("button", "act", t(act.words, act.vars));
      press.disabled = !!boxes.starting; press.addEventListener("click", function () { goTo(act.to); });
      why.appendChild(press);
    }
    line.appendChild(why);
  }
  return line;
}
/** Whether the chosen sandbox can take a new agent now: every create button in the panel waits for it. */
function memberTargetReady() { return targetChoices().some(function (row) { return row.id === member.boxId && !row.refused && row.state === "ready"; }); }
/** The target line drawn again when what it says changed (a sandbox started, another chosen), and the create buttons with it; the form is kept. */
function memberTargetRedraw(force) {
  var old = document.querySelector("#member-inner .member-target");
  if (!old || $("member").hidden || !member.creating) return;
  var fresh = memberTarget();
  if (force || fresh.dataset.key !== old.dataset.key) old.replaceWith(fresh);
  document.querySelectorAll("#member-inner [data-creates]").forEach(function (button) { button.disabled = !memberTargetReady(); });
}

// An edit belongs to the profile that populated this form. Only fields changed
// here may overwrite it. Tools and their approval settings form one selection.
function memberPatch(agent, values, permissions) {
  var expected = {}, patch = { id: agent.id };
  Object.keys(values).forEach(function (key) {
    var old = agent[key];
    if (key === "tools") old = old || null;
    else if (key === "toolPermissions") old = permissions;
    else {
      if (old == null) old = key === "tags" || key === "fallbackProviders" ? [] : "";
      var shown = key === "description" ? old.replace(/\\r\\n?/g, "\\n") : key === "title" || key === "name" ? old.trim() : old;
      if (JSON.stringify(shown) === JSON.stringify(values[key])) return;
    }
    expected[key] = old; patch[key] = values[key];
  });
  if (!Object.keys(expected).length) return null;
  if ("provider" in patch || "model" in patch || "fallbackProviders" in patch) {
    expected.provider = agent.provider || ""; expected.model = agent.model || ""; expected.fallbackProviders = agent.fallbackProviders || [];
  }
  patch.expected = expected;
  return patch;
}

function renderMember() {
  member.syncPause = null;
  var inner = $("member-inner"), agent = member.creating ? { name: "", title: "", description: "", tools: null } : next.agents[member.id];
  inner.replaceChildren();
  if (!agent) { closeMember(); return; }
  $("member-title").textContent = member.creating ? t("ui.next.member.new") : agent.name;
  // A new agent starts with how it is made (INV-2370): blank, from a template, or a template file. Each way is its own page.
  if (member.creating && shelf.made) { inner.appendChild(madeNotice()); return; } // what a create left waiting for a connector (INV-2397)
  if (member.creating) inner.appendChild(memberTarget()); // where it goes, whichever way it is made (INV-2420)
  if (member.creating && member.way === "") { inner.appendChild(newAgentChoices()); return; }
  if (member.creating) inner.appendChild(newAgentBack());
  if (member.creating && member.way !== "blank") { inner.appendChild(member.way === "import" ? importBlock() : templateList()); return; }
  if (!member.creating && typeof renderAgentDrawerHeader === "function") {
    var approvals = typeof agentDrawerApprovals === "function" ? agentDrawerApprovals(agent.id) : [];
    renderAgentDrawerHeader(inner, agent, approvals.length);
    if (agentDrawer.tab === "identity") { renderAgentDrawerIdentity(inner, agent); return; }
    if (agentDrawer.tab === "activity") { renderAgentDrawerActivity(inner, agent); return; }
    if (agentDrawer.tab === "approvals") { renderAgentDrawerApprovals(inner, agent); return; }
  }
  var form = el("div", "setting"), name = field(t("ui.next.member.name"), agent.name), title = field(t("ui.next.member.role"), agent.title), persona = field(t("ui.next.member.persona"), agent.description, true);
  var tools = toolChoices(agent, member.creating), save = el("button", "act-primary", t(member.creating ? "ui.next.member.create" : "ui.next.settings.save"));
  agentConfigFor(member.creating ? "" : member.id, member.visit);
  var extra = modelFields(agent), moreBox = el("details", "fold");
  if (member.creating) { save.dataset.creates = "1"; save.disabled = !memberTargetReady(); }
  [name, title, persona].forEach(function (row) { form.appendChild(row.label); });
  if (canOperateInstallation()) {
    form.appendChild(el("h2", "group", t("ui.next.config.agentModel")));
    extra.models.forEach(function (node) { form.appendChild(node); });
  }
  moreBox.appendChild(el("summary", "", t("ui.next.config.teamScope")));
  extra.teams.forEach(function (node) { moreBox.appendChild(node); });
  form.appendChild(moreBox);
  var toolsBox = el("details", "fold");
  toolsBox.appendChild(el("summary", "", t("ui.next.team.profileSettings")));
  form.appendChild(extra.scopeHint);
  toolsBox.appendChild(tools.node);
  form.appendChild(toolsBox);
  save.addEventListener("click", function () {
    var body = Object.assign({ name: name.input.value.trim(), title: title.input.value.trim(), description: persona.input.value }, tools.value(), extra.value());
    if (!canOperateInstallation()) { delete body.provider; delete body.model; delete body.fallbackProviders; }
    if (!body.name) { name.input.focus(); return; }
    var creating = member.creating, visit = member.visit;
    var patch = creating ? Object.assign({ boxId: member.boxId }, body) : memberPatch(agent, body, tools.permissions());
    if (!patch) { closeMember(); return; }
    save.disabled = true;
    postJson(creating ? "/api/agents" : "/api/agents/update", patch, undefined, { keepEdits: true }).then(function (got) {
      if (member.visit !== visit || $("member").hidden || !save.isConnected) { refresh(); return; }
      toast(t(creating ? "ui.next.member.created" : "ui.next.settings.saved2"));
      var opened = creating ? got && got.id : agent.id;
      closeMember();
      refresh().then(function () { if (opened && member.visit === visit) openChat(opened); });
    }, function (error) { save.disabled = false; failed(error); });
  });
  form.appendChild(save);
  inner.appendChild(form);
  if (member.creating) return;
  var kept = el("div", "setting");
  kept.appendChild(standingFold(agent)); kept.appendChild(historyFold(agent)); kept.appendChild(templateFold(agent));
  inner.appendChild(kept);
  var acts = el("div", "foot-links"), pause = el("button"), note = el("div", "needbox");
  // Refresh just the status controls. Rebuilding the form would discard unsaved edits.
  member.syncPause = function () {
    var current = next.agents[agent.id], held = current && current.pause;
    pause.hidden = !current || !canOperateInstallation();
    pause.textContent = t(held ? "ui.next.member.resume" : "ui.next.member.pause");
    note.hidden = !held;
    note.textContent = held ? t("ui.next.member.pausedNote", { reason: held.reason || "" }) : "";
  };
  member.syncPause();
  pause.addEventListener("click", function () {
    var current = next.agents[agent.id];
    if (!current) return;
    pause.disabled = true;
    postJson(current.pause ? "/api/agents/resume" : "/api/agents/pause", { id: agent.id }, undefined, { keepEdits: true })
      .then(function () { readAgain(["state"]); }, failed).finally(function () { pause.disabled = false; });
  });
  var remove = el("button", "", t("ui.next.member.delete"));
  remove.addEventListener("click", function () {
    var confirm = el("button", "act-danger", t("ui.next.member.deleteConfirm"));
    confirm.addEventListener("click", function () {
      postJson("/api/agents/delete", { id: member.id }).then(function () { toast(t("ui.next.member.deleted")); setChatTarget(""); closeMember(); refresh(); }, failed);
    });
    acts.replaceChildren(el("span", "", t("ui.next.member.deleteNote")), confirm);
  });
  // Which agent answers this person's direct messages in a chat channel, and the press that makes it this one (INV-2221).
  var isHome = settings.me && settings.me.homeAgentId === member.id, home = el("button", "", t("ui.next.member.makeHome"));
  home.addEventListener("click", function () {
    home.disabled = true; // one choice at a time; what is shown is then read back from the server
    // The choice answers with the agent now chosen; two choices on their way at once are read back instead (page-read.ts).
    var slot = slotIn(settings, "homeSlot"), shown = function (got) { settings.me.homeAgentId = got.homeAgentId; renderMember(); renderSide(); };
    writeLatest(slot, postJson("/api/me/home-agent", { agentId: member.id }), { whole: shown, again: function () { readLatest(slot, "/api/me", shown, function (error) { home.disabled = false; failed(error); }); },
      done: function () { toast(t("ui.next.member.homeSet")); }, failed: function (error) { home.disabled = false; failed(error); } });
  });
  if (isHome) inner.appendChild(el("div", "note", t("ui.next.member.isHome")));
  else if (settings.me && agent.canChooseHome === false) inner.appendChild(el("div", "why", t("ui.next.member.homeUnavailable")));
  else if (settings.me) acts.appendChild(home);
  acts.appendChild(pause); acts.appendChild(remove);
  inner.appendChild(note);
  inner.appendChild(acts);
}

function openMember(agentId) {
  if (!canDriveAgents()) return;
  member.visit = {}; member.id = agentId || ""; member.creating = !agentId; member.open = ""; shelf.made = null;
  if (typeof agentDrawer !== "undefined" && agentId) agentDrawer.tab = "identity";
  member.way = shelf.shared ? "import" : ""; // a shared link arrives at Import, already read
  member.boxId = ""; // the person's own sandbox, not the open agent's (memberTarget, INV-2420)
  $("panel").inert = true;
  $("member").inert = false;
  $("member").hidden = false; $("scrim").hidden = false;
  if (typeof syncSideCollapseForContext === "function") syncSideCollapseForContext();
  renderMember();
}
function closeMember() {
  member.syncPause = null;
  $("member").hidden = true;
  $("panel").inert = false;
  if ($("panel").hidden) $("scrim").hidden = true;
  if (typeof syncSideCollapseForContext === "function") syncSideCollapseForContext();
}

function memberStart() {
  $("member-close").addEventListener("click", closeMember);
  $("scrim").addEventListener("click", closeMember);
  $("agent-new").addEventListener("click", function () { openMember(""); });
  $("view-title").addEventListener("click", function () { if (next.view === "chat" && chat.agentId) openMember(chat.agentId); });
  var avatar = $("chat-agent-avatar");
  if (avatar) avatar.addEventListener("click", function () { if (next.view === "chat" && chat.agentId) openMember(chat.agentId); });
  // Captured: the drawer is the top layer, so its Esc runs before the panel's, the dock's and the composer's, which
  // listen on the way back up, and stopping it here keeps one press from closing two layers (INV-2822).
  document.addEventListener("keydown", function (event) {
    if (event.key !== "Escape" || $("member").hidden || $("member").inert) return;
    if (typeof event.stopImmediatePropagation === "function") event.stopImmediatePropagation();
    var active = document.activeElement;
    if (active && (active.tagName === "INPUT" || active.tagName === "TEXTAREA" || active.tagName === "SELECT")) {
      if (typeof active.blur === "function") active.blur();
      return;
    }
    var fields = $("member").querySelectorAll ? $("member").querySelectorAll("input, textarea") : [];
    var hasDraft = Array.prototype.some.call(fields, function (field) {
      if (field.type === "checkbox" || field.type === "radio" || field.type === "hidden" || field.disabled) return false;
      var val = String(field.value || "");
      return val.trim() !== "" && val !== String(field.defaultValue || "");
    });
    if (hasDraft) return;
    closeMember();
  }, true);
}
`;
