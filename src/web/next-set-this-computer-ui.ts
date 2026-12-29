/**
 * Settings → 本机 (This computer) on the rebuilt page (INV-2393): the switch that lets agents use this computer, the one
 * list of folders connected for agents, and the note on routines. The machine's use (personal, personal + organisation)
 * stays below it, from the app (next-set-shell-ui.ts `machineUseBlock`).
 *
 * Read with `GET /api/this-computer`, in the app and in a browser alike. Changed only through the app
 * (`window.lumenboxShell.thisComputer`, electron/preload.cjs): connecting opens the system folder picker in the app's
 * main process, so the page names an agent and never a path. In a browser on another device or a phone there is no
 * bridge: the page shows the list, says whether the computer is online and when it last was, and says where connecting
 * is possible; no button changes anything. A settings page with a switch and a list of connected things, each with a
 * Disconnect, is the convention of every desktop app's privacy settings; allowing changes asks once in place, as the
 * folder's own detail does (the approved prototype, A5 and G2).
 */
export const NEXT_SET_THIS_COMPUTER_CSS = `
.tc-head { display: flex; align-items: flex-start; gap: 14px; } .tc-head .tc-text { flex: 1; min-width: 0; } .tc-head .why { white-space: normal; }
.tc-switch { flex: none; width: 40px; height: 24px; border-radius: 999px; border: 0; background: var(--border-strong); position: relative; cursor: pointer; padding: 0; }
.tc-switch::after { content: ""; position: absolute; top: 3px; left: 3px; width: 18px; height: 18px; border-radius: 50%; background: #fff; transition: left .15s; }
.tc-switch[aria-checked="true"] { background: var(--ok); } .tc-switch[aria-checked="true"]::after { left: 19px; } .tc-switch:disabled { opacity: .5; cursor: default; }
.tc-folder { display: flex; align-items: center; gap: 12px; padding: 10px 0; border-bottom: 1px solid var(--border); flex-wrap: wrap; }
.tc-folder .tc-text { flex: 1; min-width: 0; } .tc-folder .tc-path { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; }
.tc-folder .tc-acts { display: flex; gap: 8px; } .tc-folder .needbox { flex-basis: 100%; margin: 4px 0 0 40px; } .tc-folder .needbox .why { white-space: normal; }
.chip.tc-rw { background: var(--warn-soft); color: var(--warn); }
.tc-note { color: var(--muted); font-size: 13px; margin: 10px 0 0; } .tc-say { margin: 10px 0 0; }
.tc-connect { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; margin-top: 12px; }
.tc-sites { display: flex; gap: 6px; flex-wrap: wrap; margin-top: 10px; } .tc-site { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; }
.tc-x { border: 0; background: none; cursor: pointer; color: var(--muted); padding: 0 0 0 4px; font-size: 13px; }
`;

export const NEXT_SET_THIS_COMPUTER_JS = `
var thisComputer = { view: null, reading: false, note: "", asking: "", agent: "" };
/** The app's bridge for this computer, or undefined in a browser: there, nothing here changes anything. */
function tcShell() { return (window.lumenboxShell || {}).thisComputer; }

function loadThisComputer() {
  if (typeof isOrganisation === "function" && isOrganisation()) return;
  if (thisComputer.reading) return;
  thisComputer.reading = true;
  var before = JSON.stringify(thisComputer.view);
  readLatest(slotIn(thisComputer, "slot"), "/api/this-computer", function (got) { thisComputer.view = got; }, function (error) { thisComputer.view = { error: error.message, grants: [] }; })
    .then(function (outcome) {
      if (outcome === "old") return;
      thisComputer.reading = false;
      // The conversation shows the same folders as chips (INV-2394): redrawn there only when something changed.
      if ((next.view === "settings" && (settings.pane === "machine" || settings.pane === "boxes")) || (next.view === "chat" && before !== JSON.stringify(thisComputer.view))) render();
    });
}

/** What the app answered: the new list, or a refusal in the server's words. */
function tcAnswer(got, done) {
  if (got && got.error) { thisComputer.note = t("ui.tc.failed", { why: got.message || got.error }); }
  // The app's answer is newer than a read asked before it (one is asked every few seconds in a conversation): that read is dropped.
  else { if (got && got.grants) { thisComputer.view = got; thisComputer.reading = false; readDrop(slotIn(thisComputer, "slot")); } thisComputer.note = done || ""; }
  thisComputer.asking = "";
  render();
}

function tcName(view) { return view.computerName || t("ui.tc.theMac"); }

function tcSwitchBlock(view, shell) {
  var box = el("section", "setting"), head = el("div", "tc-head"), text = el("div", "tc-text"), name = tcName(view);
  text.appendChild(el("b", "", t("ui.tc.switch")));
  text.appendChild(el("p", "why", view.computerName ? t("ui.tc.switchAboutNamed", { name: view.computerName }) : t("ui.tc.switchAbout")));
  head.appendChild(text);
  if (shell) {
    var flip = el("button", "tc-switch");
    flip.setAttribute("role", "switch"); flip.setAttribute("aria-checked", String(!!view.enabled)); flip.setAttribute("aria-label", t("ui.tc.switch"));
    flip.addEventListener("click", function () { flip.disabled = true; shell.setEnabled(!view.enabled).then(function (got) { tcAnswer(got); }); });
    head.appendChild(flip);
  }
  box.appendChild(head);
  var daemon = view.daemon || { state: "absent" };
  if (shell && view.enabled && daemon.state !== "running" && daemon.state !== "absent" && daemon.state !== "stopped") {
    box.appendChild(el("p", "tc-note", t("ui.tc.state." + daemon.state, { reason: daemon.reason || "" })));
  }
  if (!shell) {
    // Somewhere else: whether that computer is online, when it last was, and where the list is changed.
    var said = !view.enabled ? t("ui.tc.off", { name: name }) : view.online ? t("ui.tc.online", { name: name })
      : view.lastOnlineAt ? t("ui.tc.offline", { name: name, when: agoText(view.lastOnlineAt) }) : t("ui.tc.offlineNever", { name: name });
    box.appendChild(el("p", "tc-say", said));
    box.appendChild(el("p", "tc-note", t("ui.tc.onlyThere", { name: name })));
  }
  return box;
}

function tcFolderRow(grant, shell) {
  var row = el("div", "tc-folder"), text = el("div", "tc-text"), title = el("div", ""), agent = grant.agentName || t("ui.tc.gone");
  row.appendChild(el("span", "who", agent.slice(0, 1).toUpperCase()));
  title.appendChild(el("b", "", grant.name)); title.appendChild(document.createTextNode(" "));
  title.appendChild(el("span", "chip" + (grant.mode === "rw" ? " tc-rw" : ""), t("ui.tc.mode." + grant.mode)));
  text.appendChild(title);
  var where = el("div", "why"), rules = grant.rules || { commands: [] };
  where.appendChild(el("span", "tc-path", grant.display)); where.appendChild(document.createTextNode(" · " + t("ui.tc.for", { agent: agent })));
  // What holds for it (INV-2394): its always-allowed commands, and whether its commands run without asking.
  if (rules.commands.length) where.appendChild(document.createTextNode(" · " + tCount("ui.tc.commands", rules.commands.length)));
  if (rules.withoutAsking) title.appendChild(el("span", "chip tc-rw", t("ui.tc.withoutAsking")));
  text.appendChild(where);
  row.appendChild(text);
  if (!shell) return row;
  var acts = el("div", "tc-acts"), change = el("button", "act", t(grant.mode === "rw" ? "ui.tc.readOnly" : "ui.tc.allow")), cut = el("button", "act-danger", t("ui.tc.disconnect"));
  change.addEventListener("click", function () {
    if (grant.mode === "rw") { shell.setMode(grant.id, "ro").then(function (got) { tcAnswer(got); }); return; }
    thisComputer.asking = grant.id; render();
  });
  cut.addEventListener("click", function () { cut.disabled = true; shell.disconnect(grant.id).then(function (got) { tcAnswer(got, t("ui.tc.disconnected", { name: grant.name })); }); });
  acts.appendChild(change); acts.appendChild(cut); row.appendChild(acts);
  if (thisComputer.asking === grant.id) {
    // Allowing changes is its own step, asked once here; overwriting and deleting still ask every time.
    var ask = el("div", "needbox"), yes = el("button", "act-primary", t("ui.tc.allow")), no = el("button", "act", t("ui.tc.cancel")), row2 = el("div", "acts");
    ask.appendChild(el("p", "why", t("ui.tc.allowAsk", { agent: agent, name: grant.name })));
    yes.addEventListener("click", function () { yes.disabled = true; shell.setMode(grant.id, "rw").then(function (got) { tcAnswer(got); }); });
    no.addEventListener("click", function () { thisComputer.asking = ""; render(); });
    row2.appendChild(yes); row2.appendChild(no); ask.appendChild(row2); row.appendChild(ask);
  }
  return row;
}

function tcFoldersBlock(view, shell) {
  var box = el("section", "setting"), head = el("div", "setting-head"), left = el("div", "setting-head-left"), grants = view.grants || [];
  left.appendChild(el("h2", "group", t("ui.tc.folders")));
  left.appendChild(el("span", "chip", t("ui.next.vault.count", { n: grants.length })));
  head.appendChild(left); box.appendChild(head);
  if (thisComputer.note) box.appendChild(el("p", "tc-note", thisComputer.note));
  if (!grants.length) box.appendChild(el("p", "why", t("ui.tc.none")));
  grants.forEach(function (grant) { box.appendChild(tcFolderRow(grant, shell)); });
  box.appendChild(el("p", "tc-note", t("ui.tc.onePerAgent")));
  box.appendChild(el("p", "tc-note", t("ui.tc.secrets")));
  if (!shell) return box;
  var agents = Object.keys(next.agents).map(function (id) { return [id, next.agents[id].name || id]; });
  if (!agents.length) { box.appendChild(el("p", "tc-note", t("ui.tc.noAgents"))); return box; }
  if (!thisComputer.agent || !next.agents[thisComputer.agent]) thisComputer.agent = agents.length === 1 ? agents[0][0] : "";
  if (!thisComputer.agent) agents.unshift(["", "—"]);
  var line = el("div", "tc-connect"), pick = selectOf(agents, thisComputer.agent), go = el("button", "act", t("ui.tc.connect"));
  go.disabled = !thisComputer.agent;
  pick.addEventListener("change", function () { thisComputer.agent = pick.value; go.disabled = !pick.value; });
  go.addEventListener("click", function () {
    if (!thisComputer.agent || !next.agents[thisComputer.agent]) return;
    var who = next.agents[thisComputer.agent].name || thisComputer.agent;
    go.disabled = true;
    shell.connect(thisComputer.agent, { message: t("ui.tc.pickerMessage", { agent: who }), button: t("ui.tc.pickerButton") }).then(function (got) {
      if (got && got.cancelled) { go.disabled = false; return; }
      var added = got && got.grants ? got.grants[got.grants.length - 1] : null;
      tcAnswer(got, added ? t("ui.tc.connected", { name: added.name }) : "");
    });
  });
  line.appendChild(el("span", "why", t("ui.tc.connectFor"))); line.appendChild(pick); line.appendChild(go);
  box.appendChild(line);
  return box;
}

/** The sites commands on this computer may reach (INV-2391, prototype G2): the relay's one list, edited only in the app. */
function tcSitesBlock(view, shell) {
  var box = el("section", "setting"), hosts = view.hosts || [];
  box.appendChild(el("h2", "group", t("ui.tc.sites")));
  box.appendChild(el("p", "tc-say", hosts.length ? t("ui.tc.sitesAbout") : t("ui.tc.sitesNone")));
  var list = el("div", "tc-sites");
  hosts.forEach(function (host) {
    var chip = el("span", "chip tc-site", host);
    if (shell) {
      var drop = el("button", "tc-x", "×");
      drop.setAttribute("aria-label", t("ui.tc.siteRemove", { host: host }));
      drop.addEventListener("click", function () { shell.setHosts(hosts.filter(function (other) { return other !== host; })).then(function (got) { tcAnswer(got); }); });
      chip.appendChild(drop);
    }
    list.appendChild(chip);
  });
  box.appendChild(list);
  if (!shell) { box.appendChild(el("p", "tc-note", t("ui.tc.onlyThere", { name: tcName(view) }))); return box; }
  var line = el("div", "tc-connect"), input = el("input"), add = el("button", "act", t("ui.tc.siteAdd"));
  input.placeholder = t("ui.tc.sitePlaceholder"); input.setAttribute("aria-label", t("ui.tc.sites"));
  add.addEventListener("click", function () {
    var host = input.value.trim();
    if (!host) { input.focus(); return; }
    shell.setHosts(hosts.concat([host])).then(function (got) { tcAnswer(got); });
  });
  line.appendChild(input); line.appendChild(add); box.appendChild(line);
  return box;
}

function renderMachinePane(view) {
  var shell = tcShell();
  if (!thisComputer.view) { view.appendChild(el("p", "empty", t("ui.next.auto.reading"))); loadThisComputer(); return; }
  if (thisComputer.view.error) { view.appendChild(el("p", "why", thisComputer.view.error)); }
  else {
    view.appendChild(tcSwitchBlock(thisComputer.view, shell));
    view.appendChild(tcFoldersBlock(thisComputer.view, shell));
    view.appendChild(tcSitesBlock(thisComputer.view, shell));
    var routines = el("section", "setting");
    routines.appendChild(el("h2", "group", t("ui.tc.routines")));
    routines.appendChild(el("p", "tc-note", t("ui.tc.routinesNote")));
    view.appendChild(routines);
  }
  if (appShell().machine) machineUseBlock(view);
}
`;
