import { requestControlNames } from "../host/request-controls.ts";
/**
 * An agent's folders on this computer, in its conversation (INV-2394; the approved prototype, A–G, I, J).
 *
 * Conventions followed, each as a mainstream chat or agent product does it:
 *   - the folders connected for this agent are chips above the conversation, like the attachments and
 *     connectors a chat shows on a thread; a chip opens its detail in place (a popover), where it is
 *     changed or disconnected (C12 in the study: "Revoke access" / "Disconnect folder" beside the thing);
 *   - "+" beside the message box opens a menu with "Connect a folder on this computer…", as the attach
 *     menu of every chat product does; connecting opens the system folder picker in the app, never a
 *     typed path (C1);
 *   - what waits for the person is a card in the one entry above the message box (INV-2383), answered
 *     only by its buttons; after the answer the card goes and the conversation keeps one line (INV-2385);
 *   - a command card shows the command verbatim and where it runs (C5), with the scopes the existing
 *     cards already use, "always" opening its two kinds (exact text, or the host's pattern) to choose.
 *     Folded (INV-2422) a card keeps its title, the command or the target (two lines, all of it in "Show more")
 *     and its buttons; "always" opens the entry to show its two kinds.
 *
 * At the Mac (the app's bridge, `tcShell()`) every control works; elsewhere the same things are shown
 * and say where they can be changed. Nothing here names a path to the server: the picker does.
 */
export const NEXT_LOCAL_CSS = `
.localband { display: flex; gap: 6px; align-items: center; padding: 8px max(24px, calc((100% - 780px) / 2)); border-bottom: 1px solid var(--border); position: relative; flex-wrap: wrap; }
.localband[hidden] { display: none; }
.fchip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3px 10px;
  border: 1px solid var(--border-strong);
  border-radius: 999px;
  background: var(--surface);
  font-size: 12.5px;
  color: var(--text);
  cursor: pointer;
  max-width: 260px;
}
.fchip .lv { color: var(--muted); } .fchip-rw .lv, .fchip-free .lv { color: var(--warn); } .fchip-free { border-color: var(--warn); background: var(--warn-soft); }
.fchip-off { border-style: dashed; color: var(--muted); background: transparent; } .fchip[aria-expanded="true"] { outline: 2px solid var(--text); outline-offset: 1px; }
.fchip .nm { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ico { width: 14px; height: 14px; fill: none; stroke: currentColor; stroke-width: 1.4; flex: none; }
.lpop {
  position: absolute;
  top: calc(100% - 4px);
  left: max(24px, calc((100% - 780px) / 2));
  z-index: 30;
  width: 380px;
  max-width: calc(100% - 48px);
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 12px;
  box-shadow: 0 10px 30px rgba(0,0,0,.12);
  padding: 14px;
  display: grid;
  gap: 10px;
}
.lpop h3 { margin: 0; font-size: 14px; display: flex; gap: 6px; align-items: center; } .lpop .path { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; color: var(--muted); word-break: break-all; }
.lpop .row2 { display: flex; align-items: center; justify-content: space-between; gap: 8px; font-size: 13px; } .lpop .k { font-size: 12px; color: var(--muted); }
.lpop .cmd { display: flex; align-items: center; justify-content: space-between; gap: 8px; font-size: 12.5px; } .lpop .cmd code { word-break: break-all; }
.lpop .note { font-size: 12.5px; color: var(--muted); white-space: normal; } .lpop .offnote { font-size: 12.5px; color: var(--warn); }
.lpop .confirm { border: 1px solid var(--border); border-radius: 10px; padding: 10px; display: grid; gap: 8px; font-size: 13px; background: var(--rail); }
.lpop .free-on { color: var(--warn); font-size: 12.5px; }
#composer-form .plus { flex: none; width: 44px; height: 44px; border-radius: 12px; border: 1px solid var(--border-strong); background: var(--surface); font-size: 20px; line-height: 1; cursor: pointer; color: var(--text); }
.plusmenu {
  position: absolute;
  bottom: calc(100% - 8px);
  left: max(24px, calc((100% - 780px) / 2));
  z-index: 30;
  min-width: min(300px, 85vw); max-height: 65vh; overflow: auto;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 12px;
  box-shadow: 0 10px 30px rgba(0,0,0,.12);
  padding: 6px;
  display: grid;
}
.plusmenu > button, .plusmenu .item-off { display: flex; gap: 8px; align-items: flex-start; text-align: left; border: 0; background: none; padding: 8px 10px; border-radius: 8px; font-size: 13.5px; color: var(--text); cursor: pointer; }
.plusmenu > button:hover { background: var(--rail); } .plusmenu .item-off { color: var(--muted); cursor: default; }
.plusmenu .sub { display: block; font-size: 12px; color: var(--muted); margin-top: 2px; }
.plusmenu .lbl { font-size: 11.5px; color: var(--muted); padding: 6px 10px 2px; }
.plusmenu .hr { height: 1px; background: var(--border); margin: 4px 0; }
.facts { display: grid; grid-template-columns: max-content 1fr; gap: 4px 14px; margin: 8px 0; font-size: 13px; } .facts dt { color: var(--muted); } .facts dd { margin: 0; word-break: break-all; }
.facts code { font-size: 12.5px; }
.card-need .said { font-size: 13px; margin: 6px 0; }
.card-need pre.diff { max-height: 220px; overflow: auto; font-size: 12px; background: var(--rail); border-radius: 8px; padding: 8px; white-space: pre-wrap; }
.card-need .kinds { display: grid; gap: 6px; margin-top: 8px; }
`;

export const NEXT_LOCAL_JS = `
var localUi = { open: "", more: false, confirm: "", plus: false, always: "" };
var FOLDER_ICON = '<svg class="ico" viewBox="0 0 16 16"><path d="M1.8 4.2c0-.7.5-1.2 1.2-1.2h3l1.4 1.6h5.6c.7 0 1.2.5 1.2 1.2v6.2c0 .7-.5 1.2-1.2 1.2H3c-.7 0-1.2-.5-1.2-1.2z"/></svg>';

function folderIcon() { var span = el("span", ""); span.innerHTML = FOLDER_ICON; return span.firstChild; }
var FILE_ICON = '<svg class="ico" viewBox="0 0 16 16"><path d="M4 1.8h5.2l3 3v9.4H4zM9.2 1.8v3h3"/></svg>';
function fileIcon() { var span = el("span", ""); span.innerHTML = FILE_ICON; return span.firstChild; }

/** Whether this installation has this computer at all: a personal one, read by an Admin (an organisation's server has none). */
function localAvailable() { return canOperateInstallation() && !isOrganisation(); }

/** This computer as Settings → 本机 reads it; the conversation reads the same, so the two never disagree. */
function localView() { return thisComputer.view && !thisComputer.view.error ? thisComputer.view : null; }
function localGrants(agentId) { var view = localView(); return view ? (view.grants || []).filter(function (grant) { return grant.agentId === agentId; }) : []; }
function localUp() { var view = localView(); return !!(view && view.enabled && view.online); }

function localChip(grant, agent) {
  var free = !!(grant.rules && grant.rules.withoutAsking), off = !localUp();
  var chip = el("button", "fchip");
  if (off) chip.classList.add("fchip-off"); else if (free) chip.classList.add("fchip-free"); else if (grant.mode === "rw") chip.classList.add("fchip-rw");
  chip.title = grant.display;
  chip.appendChild(folderIcon());
  chip.appendChild(el("span", "nm", grant.name));
  chip.appendChild(el("span", "lv", "· " + (off ? t("ui.local.offline") : t("ui.tc.mode." + grant.mode))));
  chip.setAttribute("aria-expanded", String(localUi.open === grant.id));
  chip.addEventListener("click", function (event) { event.stopPropagation(); localUi.open = localUi.open === grant.id ? "" : grant.id; localUi.confirm = ""; renderLocalBand(agent); });
  return chip;
}

/** The folder's detail, opened from its chip: where it is, what the agent may do, what is always allowed, and the way out. */
function localPopover(grant, agent) {
  var view = localView(), shell = tcShell(), name = tcName(view), pop = el("div", "lpop");
  pop.addEventListener("click", function (event) { event.stopPropagation(); });
  var head = el("h3", ""); head.appendChild(folderIcon()); head.appendChild(document.createTextNode(grant.name)); pop.appendChild(head);
  pop.appendChild(el("div", "path", grant.display + " · " + name));
  if (!localUp()) pop.appendChild(el("div", "offnote", view.lastOnlineAt ? t("ui.local.offlineNote", { name: name, when: agoText(view.lastOnlineAt) }) : t("ui.local.offlineNever", { name: name })));
  var mode = el("div", "row2"), tabs = el("span", "tabs");
  mode.appendChild(el("span", "", t("ui.local.mayDo", { agent: agent.name })));
  ["ro", "rw"].forEach(function (want) {
    var seg = el("button", "seg", t("ui.tc.mode." + want));
    seg.setAttribute("aria-pressed", String(grant.mode === want)); seg.disabled = !shell;
    seg.addEventListener("click", function () {
      if (grant.mode === want) return;
      if (want === "rw") { localUi.confirm = "rw"; renderLocalBand(agent); return; }
      shell.setMode(grant.id, "ro").then(function (got) { tcAnswer(got); });
    });
    tabs.appendChild(seg);
  });
  mode.appendChild(tabs); pop.appendChild(mode);
  if (localUi.confirm === "rw") pop.appendChild(localConfirm(t("ui.tc.allowAsk", { agent: agent.name, name: grant.name }), "", t("ui.tc.allow"), function () { return shell.setMode(grant.id, "rw"); }, agent));
  var rules = grant.rules || { commands: [] }, list = el("div", "");
  list.appendChild(el("div", "k", t("ui.local.commands", { agent: agent.name })));
  if (!rules.commands.length) list.appendChild(el("div", "note", t("ui.local.commandsNone")));
  rules.commands.forEach(function (rule) {
    var row = el("div", "cmd"), drop = el("button", "act", t("ui.local.remove"));
    row.appendChild(el("code", "", rule.kind === "prefix" ? t("ui.local.prefixRule", { words: rule.text }) : rule.text));
    drop.addEventListener("click", function () { postJson("/api/policy/revoke", { fingerprint: rule.fingerprint }).then(function () { toast(t("ui.local.removed")); loadThisComputer(); }, failed); });
    row.appendChild(drop); list.appendChild(row);
  });
  pop.appendChild(list);
  // Run without asking: its own step, asked once in place, with what it allows and what stays impossible.
  if (rules.withoutAsking) {
    var on = el("div", "row2"), stop = el("button", "act", t("ui.local.freeOff"));
    on.appendChild(el("span", "free-on", t("ui.local.freeOn", { agent: agent.name })));
    stop.disabled = !shell;
    stop.addEventListener("click", function () { shell.runWithoutAsking(grant.id, false).then(function (got) { tcAnswer(got); }); });
    on.appendChild(stop); pop.appendChild(on);
  } else if (shell) {
    var ask = el("button", "act", t("ui.local.free"));
    ask.addEventListener("click", function () { localUi.confirm = "free"; renderLocalBand(agent); });
    pop.appendChild(ask);
  }
  if (localUi.confirm === "free") {
    var turnOn = function () { return shell.runWithoutAsking(grant.id, true); };
    pop.appendChild(localConfirm(t("ui.local.freeAsk", { agent: agent.name, name: grant.name }), t("ui.local.freeStays"), t("ui.local.freeYes"), turnOn, agent));
  }
  pop.appendChild(el("div", "note", t("ui.local.secrets", { agent: agent.name })));
  if (shell) {
    var acts = el("div", "acts"), cut = el("button", "act-danger", t("ui.tc.disconnect"));
    cut.addEventListener("click", function () { cut.disabled = true; shell.disconnect(grant.id).then(function (got) { localUi.open = ""; tcAnswer(got); toast(t("ui.tc.disconnected", { name: grant.name })); }); });
    acts.appendChild(cut); pop.appendChild(acts);
  } else pop.appendChild(el("div", "note", t("ui.local.onlyAtMac", { name: name })));
  return pop;
}

function localConfirm(question, note, yes, run, agent) {
  var box = el("div", "confirm"), acts = el("div", "acts"), ok = el("button", "act-primary", yes), no = el("button", "act", t("ui.tc.cancel"));
  box.appendChild(el("div", "", question));
  if (note) box.appendChild(el("div", "note", note));
  ok.addEventListener("click", function () { ok.disabled = true; run().then(function (got) { localUi.confirm = ""; tcAnswer(got); }); });
  no.addEventListener("click", function () { localUi.confirm = ""; renderLocalBand(agent); });
  acts.appendChild(ok); acts.appendChild(no); box.appendChild(acts);
  return box;
}

/** The chips above the conversation: at most two, the rest as +N (Chris's decision 9). */
function renderLocalBand(agent) {
  var band = $("local-band"), grants = agent ? localGrants(agent.id) : [];
  if (!band) return;
  band.hidden = next.view !== "chat" || !grants.length;
  band.replaceChildren();
  if (band.hidden) return;
  var view = localView();
  if (view && view.computerName && typeof tcName === "function") {
    var hostTag = el("span", "local-host-tag", t(localUp() ? "ui.local.hostOnline" : "ui.local.hostOffline", { name: tcName(view) }));
    if (!localUp() && hostTag.classList && hostTag.classList.add) hostTag.classList.add("host-off");
    band.appendChild(hostTag);
  }
  var shown = localUi.more ? grants : grants.slice(0, 2);
  shown.forEach(function (grant) { band.appendChild(localChip(grant, agent)); });
  if (grants.length > 2 && !localUi.more) {
    var more = el("button", "fchip", t("ui.local.more", { n: grants.length - 2 }));
    more.title = t("ui.local.moreTitle", { n: grants.length - 2 });
    more.addEventListener("click", function (event) { event.stopPropagation(); localUi.more = true; renderLocalBand(agent); });
    band.appendChild(more);
  }
  var open = grants.filter(function (grant) { return grant.id === localUi.open; })[0];
  if (open) band.appendChild(localPopover(open, agent));
}

/**
 * The + beside the message box: give the agent a file (INV-2492, next-attach-ui.ts), and where this computer is known, connect a
 * folder here or say where it can be done (prototype A1, F3, J1, J2).
 */
function renderPlusMenu(agent) {
  var menu = $("plus-menu"), view = localView(), shell = tcShell();
  menu.hidden = !localUi.plus || !agent;
  menu.replaceChildren();
  if (menu.hidden) return;
  var upload = el("button", ""), what = el("span", "", t("ui.attach.upload"));
  what.appendChild(el("span", "sub", t("ui.attach.uploadSub", { agent: agent.name })));
  upload.type = "button"; upload.appendChild(fileIcon()); upload.appendChild(what);
  upload.addEventListener("click", function () { localUi.plus = false; renderPlusMenu(agent); $("attach-input").click(); });
  menu.appendChild(upload);
  var useSkill = el("button", ""), skillCopy = el("span", "", t("ui.next.plus.useSkill"));
  useSkill.type = "button"; useSkill.dataset.plusAction = "skill";
  skillCopy.appendChild(el("span", "sub", t("ui.next.plus.useSkillSub")));
  useSkill.appendChild(skillCopy);
  useSkill.addEventListener("click", function () {
    localUi.plus = false; renderPlusMenu(agent);
    var input = $("composer-text");
    if (!input) return;
    input.value = "/"; input.focus();
    input.selectionStart = input.selectionEnd = 1;
    if (typeof renderComposerMenu === "function") renderComposerMenu();
  });
  menu.appendChild(useSkill);
  var controls = el("select", "act");
  controls.id = "task-control"; controls.setAttribute("aria-label", t("ui.local.constraints"));
  controls.appendChild(el("option", "", t("ui.local.constraints")));
  var labels = { offline: t("ui.local.noNetwork"), "advice-only": t("ui.local.proposal"), "sign-off": t("ui.local.confirm"),
    "independent-check": t("ui.local.checkResult"), "file-delivery": t("ui.local.download") };
  ${JSON.stringify(requestControlNames)}.forEach(function (name) {
    var option = el("option", "", labels[name]); option.value = name; controls.appendChild(option);
  });
  controls.addEventListener("click", function (event) { event.stopPropagation(); });
  controls.addEventListener("change", function () {
    if (!controls.selectedIndex) return;
    var input = $("composer-text"), tag = "[" + controls.value + "]", newline = String.fromCharCode(10);
    if (input.value.split(newline)[0] !== tag) input.value = tag + newline + input.value;
    localUi.plus = false; renderPlusMenu(agent); input.dispatchEvent(new Event("input", { bubbles: true })); input.focus();
  });
  menu.appendChild(controls);
  if (typeof modelReadiness !== "undefined" && modelReadiness.directory?.capture && modelReadiness.agent === agent.id) {
    var capture = el("button", ""), label = el("span", "", t(chatComposer.capture ? "ui.next.calls.cancel" : "ui.next.calls.once"));
    label.appendChild(el("span", "sub", t("ui.next.calls.scope")));
    capture.type = "button"; capture.dataset.plusAction = "capture"; capture.appendChild(label);
    capture.addEventListener("click", function () {
      chatComposer.capture = !chatComposer.capture;
      localUi.plus = false; renderPlusMenu(agent); renderChatSend();
    });
    menu.appendChild(capture);
  }
  if (typeof canDriveAgents === "function" && canDriveAgents()) {
    var connectApp = el("button", ""), appCopy = el("span", "", t("ui.next.plus.connectApps"));
    connectApp.type = "button"; connectApp.dataset.plusAction = "apps";
    appCopy.appendChild(el("span", "sub", t("ui.next.plus.connectAppsSub")));
    connectApp.appendChild(appCopy);
    connectApp.addEventListener("click", function () {
      localUi.plus = false; renderPlusMenu(agent);
      if (typeof doorsTab !== "undefined") doorsTab = "apps";
      openSettingsPane("doors");
    });
    menu.appendChild(connectApp);
  }
  if (!view) return;
  menu.appendChild(el("div", "hr"));
  var name = tcName(view), connected = localGrants(agent.id), first = !(view.grants || []).length && !localStorage.getItem("lb.local.explained");
  var label = el("span", "", t("ui.local.connect"));
  if (!shell || !view.enabled) {
    var off = el("div", "item-off");
    off.appendChild(folderIcon());
    label.appendChild(el("span", "sub", !shell ? t("ui.local.connectElsewhere", { name: name }) : t("ui.local.switchOff")));
    off.appendChild(label); menu.appendChild(off);
  } else {
    var go = el("button", "");
    go.appendChild(folderIcon());
    if (first) label.appendChild(el("span", "sub", t("ui.local.firstTime", { agent: agent.name })));
    go.appendChild(label);
    go.addEventListener("click", function () { localUi.plus = false; renderPlusMenu(agent); localConnect(agent); });
    menu.appendChild(go);
  }
  if (connected.length) {
    menu.appendChild(el("div", "hr")); menu.appendChild(el("div", "lbl", t("ui.local.connectedFor", { agent: agent.name })));
    connected.forEach(function (grant) {
      var item = el("button", "");
      item.appendChild(folderIcon());
      var text = el("span", "", grant.name); text.appendChild(el("span", "sub", grant.display + " · " + t("ui.tc.mode." + grant.mode)));
      item.appendChild(text);
      item.addEventListener("click", function () { localUi.plus = false; localUi.open = grant.id; renderPlusMenu(agent); renderLocalBand(agent); });
      menu.appendChild(item);
    });
  }
}

/** The system folder picker, through the app; what the person chose comes back as the new list. */
function localConnect(agent, then) {
  var shell = tcShell();
  if (!shell) return Promise.resolve(null);
  return shell.connect(agent.id, { message: t("ui.tc.pickerMessage", { agent: agent.name }), button: t("ui.tc.pickerButton") }).then(function (got) {
    if (got && got.cancelled) return null;
    var added = got && got.grants ? got.grants.filter(function (grant) { return grant.agentId === agent.id; }).pop() : null;
    if (added) { localStorage.setItem("lb.local.explained", "1"); toast(t("ui.tc.connected", { name: added.name })); }
    tcAnswer(got);
    if (then) then(added);
    return added;
  });
}

function localFact(list, term, value, code) {
  list.appendChild(el("dt", "", term));
  var dd = el("dd", ""); if (code) dd.appendChild(el("code", "", value)); else dd.textContent = value; list.appendChild(dd);
}

/** A path as the folder list shows it (~ for the home folder), from the connected folder that holds it. */
function localShown(path) {
  var holder = (localView() ? localView().grants || [] : []).filter(function (grant) { return path === grant.path || path.indexOf(grant.path + "/") === 0; })[0];
  return holder ? holder.display + path.slice(holder.path.length) : path;
}

function folderNames(paths) { return (paths || []).map(function (path) { return t("ui.local.quoted", { name: path.split("/").filter(Boolean).pop() }); }).join(t("ui.local.sep")); }

/** A card about this computer (the approval's \`local\`): a command, a write, an overwrite, or a folder to connect. */
function localCard(approval, agent) {
  var ask = approval.local, view = localView(), name = view ? tcName(view) : "", folder = (ask.folder || "").split("/").filter(Boolean).pop() || ask.folder;
  var acts = el("div", "acts"), box, more;
  var answer = function (scope, prefix) {
    return postJson("/api/approve", { id: approval.id, scope: scope, prefix: prefix === true }).then(function () { toast(t("ui.next.done.approved")); readAgain(["cards", "attention", "state"]); }, failed);
  };
  var refuse = function (label) {
    var no = el("button", "act", label || t("ui.next.act.deny"));
    no.addEventListener("click", function () { postJson("/api/deny", { id: approval.id }).then(function () { toast(t("ui.next.done.denied")); readAgain(["cards", "attention", "state"]); }, failed); });
    return no;
  };
  var button = function (label, primary, run) { var b = el("button", primary ? "act-primary" : "act", label); b.addEventListener("click", function () { b.disabled = true; run(); }); return b; };
  if (ask.kind === "folder") {
    box = cardBox("need", t("ui.local.card.ask", { agent: agent.name })); box.dataset.held = approval.id;
    if (box.classList && box.classList.add) box.classList.add("card-inline-approval");
    more = cardMore(box);
    if (approval.why) more.appendChild(el("div", "said", approval.why));
    if (ask.target) more.appendChild(el("div", "why", t("ui.local.card.askNear", { path: ask.target })));
    more.appendChild(el("div", "why", t("ui.local.card.askNote", { agent: agent.name })));
    if (tcShell()) acts.appendChild(button(t("ui.local.card.choose"), true, function () {
      localConnect(agent, function (added) { postJson("/api/this-computer/asks/answer", { id: approval.id, choice: added ? "connected" : "cancelled" }).then(function () { readAgain(["cards", "attention", "state"]); }, failed); });
    }));
    else {
      box.appendChild(kept(el("div", "why", t("ui.local.card.askElsewhere", { name: name })))); // what can be done here, always shown
      box.appendChild(kept(el("div", "local-cli-hint", t("ui.local.cliFallback"))));
    }
    acts.appendChild(button(t("ui.local.card.notNow"), false, function () { postJson("/api/this-computer/asks/answer", { id: approval.id, choice: "not-now" }).then(function () { readAgain(["cards", "attention", "state"]); }, failed); }));
    box.appendChild(acts);
    return box;
  }
  if (ask.kind === "run") {
    box = cardBox("need", t("ui.local.card.run", { agent: agent.name })); box.dataset.held = approval.id;
    if (box.classList && box.classList.add) box.classList.add("card-inline-approval");
    box.appendChild(kept(el("code", "card-code", ask.command || approval.description)));
    more = cardMore(box);
    var facts = el("dl", "facts");
    localFact(facts, t("ui.local.card.runIn"), localShown(ask.cwd || ask.folder) + (name ? " · " + name : ""), true);
    localFact(facts, t("ui.local.card.reads"), t("ui.local.card.readsWhat", { list: folderNames(ask.reads) }));
    localFact(facts, t("ui.local.card.writes"), (ask.writes || []).length ? t("ui.local.card.writesOnly", { list: folderNames(ask.writes) }) : t("ui.local.card.writesNone"));
    localFact(facts, t("ui.local.card.hosts"), (ask.hosts || []).length ? ask.hosts.join(", ") : t("ui.local.card.hostsNone"), (ask.hosts || []).length > 0);
    more.appendChild(facts);
    if (approval.why) more.appendChild(el("div", "said", t("ui.local.card.says", { agent: agent.name, why: approval.why })));
    more.appendChild(el("div", "why", t("ui.local.card.exactNote", { agent: agent.name })));
    if (approval.onceOnly) {
      acts.appendChild(button(t("ui.next.card.allow.once"), true, function () { answer("once"); }));
    } else {
      var split = el("span", "split-act"), main = el("button", "act-primary split-main", t("ui.next.card.allow.once"));
      var caret = el("button", "act-primary split-caret", "▾"), menu = el("div", "split-menu");
      var isOpen = (typeof cards !== "undefined" && cards.splitOpen === approval.id) || localUi.always === approval.id;
      main.type = "button"; caret.type = "button";
      caret.setAttribute("aria-haspopup", "menu"); caret.setAttribute("aria-expanded", String(isOpen));
      caret.setAttribute("aria-label", t("ui.next.card.allowMore"));
      menu.setAttribute("role", "menu"); menu.hidden = !isOpen;
      main.addEventListener("click", function () { main.disabled = true; answer("once"); });
      caret.addEventListener("click", function (event) {
        if (event && event.stopPropagation) event.stopPropagation();
        var openNow = menu.hidden;
        menu.hidden = !openNow; caret.setAttribute("aria-expanded", String(openNow));
        localUi.always = openNow ? approval.id : "";
        if (typeof cards !== "undefined") cards.splitOpen = openNow ? approval.id : "";
      });
      var addItem = function (label, run) {
        var item = el("button", "", label);
        item.type = "button"; item.setAttribute("role", "menuitem");
        item.addEventListener("click", function () { item.disabled = true; localUi.always = ""; if (typeof cards !== "undefined") cards.splitOpen = ""; run(); });
        menu.appendChild(item);
      };
      addItem(t("ui.next.card.allow.session"), function () { answer("session"); });
      addItem(t("ui.local.card.alwaysExact"), function () { answer("always"); });
      if (ask.prefix && ask.prefix.length) {
        addItem(t("ui.local.card.alwaysPrefix", { words: ask.prefix.join(" ") }), function () { answer("always", true); });
        menu.appendChild(el("div", "why", t("ui.local.card.alwaysPrefixNote", { name: folder, agent: agent.name })));
      }
      split.appendChild(main); split.appendChild(caret); split.appendChild(menu);
      acts.appendChild(split);
    }
    acts.appendChild(refuse());
    box.appendChild(acts);
    return box;
  }
  box = cardBox("need", t(ask.kind === "overwrite" ? "ui.local.card.overwrite" : "ui.local.card.write", { agent: agent.name, name: folder })); box.dataset.held = approval.id;
  if (box.classList && box.classList.add) box.classList.add("card-inline-approval");
  if (ask.target) box.appendChild(kept(el("code", "card-code", t("ui.local.card.target", { path: localShown(ask.target) }))));
  more = cardMore(box);
  if (approval.why) more.appendChild(el("div", "said", t("ui.local.card.says", { agent: agent.name, why: approval.why })));
  var grant = localGrants(agent.id).filter(function (g) { return g.path === ask.folder; })[0];
  if (grant && grant.mode === "ro") more.appendChild(el("div", "why", t("ui.local.card.writeRo", { name: folder })));
  if (ask.diff) {
    var change = el("details", "exact");
    change.appendChild(el("summary", "", t("ui.local.card.diff"))); change.appendChild(el("pre", "diff", ask.diff));
    more.appendChild(change);
  }
  acts.appendChild(button(t(ask.kind === "overwrite" ? "ui.local.card.overwriteYes" : "ui.next.card.allow.once"), true, function () { answer("once"); }));
  // Allow changes to the folder, then this write: only at the Mac, where the folder's mode is changed (decision 12 keeps "once" apart).
  if (ask.kind === "write" && grant && grant.mode === "ro" && tcShell()) acts.appendChild(button(t("ui.local.card.allowChanges"), false, function () {
    tcShell().setMode(grant.id, "rw").then(function (got) { tcAnswer(got); answer("once"); });
  }));
  acts.appendChild(refuse());
  box.appendChild(acts);
  return box;
}

function localStart() {
  document.addEventListener("click", function () {
    if (localUi.open || localUi.plus) { localUi.open = ""; localUi.plus = false; localUi.confirm = ""; var agent = next.agents[chat.agentId]; renderLocalBand(agent); renderPlusMenu(agent); }
  });
  $("composer-plus").addEventListener("click", function (event) { event.stopPropagation(); localUi.plus = !localUi.plus; if (localUi.plus && localAvailable()) loadThisComputer(); renderPlusMenu(next.agents[chat.agentId]); });
  $("plus-menu").addEventListener("click", function (event) { event.stopPropagation(); });
}
`;
