/**
 * What the composer offers while typing on the rebuilt page (INV-1825): a skill when the message
 * opens with "/", a colleague when a word starts with "@". Nothing shows until one of the two is
 * typed. Only at the start for "/": mid-sentence a slash is a path or a date. And only "/" plus one word
 * with no second "/" (INV-2490): "/root/acme_0.2.0" is a path, and a path is a message.
 */
export const NEXT_COMPOSER_JS = `
var composer = { rows: [], at: 0, kind: "" }; // the skills read for the menu are the store's (store.ui.skillLoad, page-store.ts)
// agent, configured, directory: this conversation's agent, read under its own sequence (request). mentioned: an @colleague
// a send was checked for, under another (mentionRequest), so neither answer cancels or stands for the other (INV-2140).
// A mention check belongs to the draft it was made for, named by chatComposer.key (agent and conversation): an edit, a send
// to this agent or another key drops it, late or not.
var modelReadiness = { agent: "", configured: null, request: 0, notice: null, picks: new Map(), directory: null, mentioned: null, mentionRequest: 0 };

function refreshModelReadiness(agent) {
  var owner = chat.agentId, id = agent || owner;
  if (id !== owner) return refreshMentionReadiness(id);
  var request = ++modelReadiness.request;
  modelReadiness.agent = owner; modelReadiness.configured = null; dropMentionReadiness();
  if (!id) return Promise.resolve(true);
  return getJson("/api/model-readiness?agent=" + encodeURIComponent(id)).then(function (got) {
    if (request === modelReadiness.request && owner === chat.agentId) { modelReadiness.directory = got; modelReadiness.configured = got.configured; renderModelNotice(); }
    return got.configured !== false;
  }, function () { return true; });
}

function refreshMentionReadiness(id) {
  dropMentionReadiness();
  var request = modelReadiness.mentionRequest, key = chatComposer.key;
  return getJson("/api/model-readiness?agent=" + encodeURIComponent(id)).then(function (got) {
    if (request === modelReadiness.mentionRequest && key === chatComposer.key) {
      modelReadiness.mentioned = got.configured === false ? { agent: id, key: key } : null; renderModelNotice();
    }
    return got.configured !== false;
  }, function () { return true; });
}

/** Ends every mention check: its sentence, and any answer still on its way. */
function dropMentionReadiness() {
  modelReadiness.mentionRequest++;
  var shown = !!modelReadiness.mentioned;
  modelReadiness.mentioned = null;
  return shown;
}

/** The draft changed: a blocked @colleague's sentence, or one still being checked, was about other words. */
function forgetMentionReadiness() {
  if (dropMentionReadiness()) renderModelNotice();
}

/** Whether the box is holding anything of its own: words, a pasted piece, a quote, files, a reply to a card, or a message on its way. */
function composerHolds(key) {
  return !!($("composer-text").value || pastedOf(key) || attachCount() || chatComposer.quotes.has(key) || need.replying || chatComposer.pending.has(key));
}

function editMessageCopy(text) {
  var key = chatTarget(), input = $("composer-text");
  if (watchOnly() || key !== chatComposer.key) return;
  if (composerHolds(key)) {
    toast(t("ui.next.msg.busyDraft")); return;
  }
  setChatDraft(key, text);
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.focus();
  toast(t("ui.next.msg.editHint"));
}

function drawCapture() {
  var button = $("composer-capture");
  if (!button) return;
  var directory = modelReadiness.agent === chat.agentId && modelReadiness.directory;
  var enabled = !!directory && directory.capture === true;
  button.hidden = watchOnly();
  button.textContent = t(chatComposer.capture ? "ui.next.calls.armed" : "ui.next.calls.record");
  button.setAttribute("aria-pressed", String(!!chatComposer.capture));
  button.setAttribute("aria-disabled", String(!enabled && !chatComposer.capture));
  button.title = chatComposer.capture ? t("ui.next.calls.cancel") : enabled ? t("ui.next.calls.once") + " · " + t("ui.next.calls.scope")
    : !directory ? t("ui.next.calls.permissionPending")
    : t(settings.me?.identity === null ? "ui.next.calls.signIn" : "ui.next.calls.owner");
  button.onclick = function () {
    if (watchOnly()) return;
    if (!chatComposer.capture && (!enabled || directory !== modelReadiness.directory || modelReadiness.agent !== chat.agentId)) {
      toast(button.title); return;
    }
    chatComposer.capture = !chatComposer.capture;
    renderChatSend();
  };
}

function drawChatModel() {
  var got = modelReadiness.directory, pick = $("chat-model");
  if (!pick) return;
  var key = chatTarget(), saved = modelReadiness.picks.get(key);
  var choices = got && got.choices || [];
  pick.hidden = watchOnly() || !choices.length && !saved;
  if (pick.hidden) return;
  var add = function (value, text) { var node = el("option", "", text); node.value = value; pick.appendChild(node); };
  pick.replaceChildren();
  if (typeof HTMLSelectedContentElement !== "undefined") {
    var label = el("button", "");
    label.type = "button";
    label.appendChild(el("selectedcontent", ""));
    pick.appendChild(label);
  }
  var model = got && got.model || "…";
  if (got && got.configured === false) add("", t("ui.next.session.pageModel"));
  else if (label && CSS.supports("appearance", "base-select")) {
    // selectedcontent clones the option. Show the action in the menu and the current model when closed.
    var inherit = el("option", "");
    inherit.value = "";
    inherit.appendChild(el("span", "model-summary", t("ui.next.session.inherit", { name: model })));
    inherit.appendChild(el("span", "model-action", t("ui.next.session.useDefault") + " · " + model));
    pick.appendChild(inherit);
  } else add("", t("ui.next.session.inherit", { name: model }));
  choices.forEach(function (row) { add(row.id, row.model); });
  if (saved && !choices.some(function (row) { return row.id === saved; })) add(saved, t("ui.next.session.unavailable"));
  pick.value = saved || "";
  pick.onchange = function () {
    if (pick.value) modelReadiness.picks.set(key, pick.value); else modelReadiness.picks.delete(key);
  };
}

function renderModelNotice() {
  var notice = modelReadiness.notice;
  if (!notice) {
    notice = modelReadiness.notice = el("div", "model-notice");
    notice.setAttribute("role", "status");
    $("composer").prepend(notice);
  }
  if (modelReadiness.agent !== chat.agentId) { modelReadiness.directory = null; refreshModelReadiness(); }
  if (typeof chatTarget === "function") { drawChatModel(); drawCapture(); }
  var mentioned = modelReadiness.mentioned && modelReadiness.mentioned.key === chatComposer.key ? modelReadiness.mentioned.agent : "";
  // One place for the sentence (INV-2311): while Getting started shows its model step, the footer says nothing; the words are the list's.
  notice.replaceChildren(); notice.hidden = modelReadiness.configured !== false && !mentioned || !!settings.listShowsModel;
  if (notice.hidden) return;
  var admin = canOperateInstallation();
  var other = modelReadiness.configured !== false && mentioned && (next.agents[mentioned] || { name: mentioned });
  notice.appendChild(el("span", "why", other ? t(admin ? "ui.first.model.noneFor" : "ui.first.model.memberFor", { name: other.name })
    : t(admin ? "ui.first.model.none" : "ui.first.model.member")));
  if (!admin) return;
  var button = el("button", "act", t("ui.first.model.choose"));
  button.type = "button";
  button.addEventListener("click", function () { openSettingsPane("model"); });
  notice.appendChild(button);
}

function composerCanSend(agent) {
  if (watchOnly()) return Promise.resolve(false);
  return refreshModelReadiness(agent);
}

/** A viewer watches (INV-2047). Read off the role the server gave, so nothing is shut while it is not yet known. */
function watchOnly() { return !!settings.me && settings.me.role === "viewer"; }

/** The composer says a viewer can watch and not act, and takes no words the server would refuse. */
function renderWatchOnly() {
  var watching = watchOnly(), notice = $("composer-watch");
  notice.textContent = watching ? t("ui.next.composer.watchOnly") : ""; notice.hidden = !watching;
  $("composer-text").disabled = watching; $("composer-send").disabled = watching;
}

/** The role as the server has it now: re-read with the rest of the page, and a change is said to the person it happened to. */
function rereadRole() {
  // Through the slot the home-agent choice writes through: a read asked before that choice was saved does not put the old one back.
  readLatest(slotIn(settings, "homeSlot"), "/api/me", function (got) {
    var before = settings.me && settings.me.role, now = got && got.role;
    // This read may have taken the place of the read back after two home-agent choices: what it says of that is taken in too.
    if (settings.me && now && before === now) {
      if (settings.me.principalId !== got.principalId) return;
      var keys = ["homeAgentId", "historyLab", "contextLab", "dispatchLab", "recallLab", "adviceLab"];
      if (keys.some(function (key) { return settings.me[key] !== got[key]; })) {
        keys.forEach(function (key) { settings.me[key] = got[key]; }); render();
      }
    }
    if (!now || before === now) return;
    settings.me = got; draftsRestore();
    if (before) toast(t("ui.next.composer.roleChanged", { role: t("ui.role." + now) }));
    render();
  }, function () {});
}

/** What is being asked for at the caret: a skill, a colleague, or nothing. */
function composerQuery(value, caret) {
  var slash = /^\\/([^\\s\\/]*)$/.exec(value);
  if (slash) return { kind: "skill", query: slash[1].toLowerCase() };
  var mention = /(^|\\s)@([^\\s@]*)$/.exec(value.slice(0, caret));
  return mention ? { kind: "mention", query: mention[2].toLowerCase() } : null;
}

/** The text after a choice, and where the caret goes. A skill becomes the instruction it is. */
function composerPick(value, caret, kind, name, skillLine) {
  if (kind === "skill") return { value: skillLine, caret: skillLine.length };
  var before = value.slice(0, caret).replace(/(^|\\s)@[^\\s@]*$/, "$1@" + name + " ");
  return { value: before + value.slice(caret), caret: before.length };
}

function composerRows(asked) {
  if (asked.kind === "mention") {
    return agentsHere().filter(function (agent) { return agent.id !== chat.agentId && agent.name.toLowerCase().indexOf(asked.query) >= 0; }).slice(0, 8)
      .map(function (agent) { return { name: agent.name, note: roleOf(agent) }; });
  }
  var load = store.ui.skillLoad, skills = load && load.agent === chat.agentId ? load.skills : [];
  return skills.filter(function (skill) { return skill.name.toLowerCase().indexOf(asked.query) >= 0 || String(skill.slug || "").indexOf(asked.query) >= 0; }).slice(0, 8)
    .map(function (skill) { return { name: skill.name, note: skill.description || "" }; });
}

function composerChoose(row) {
  var input = $("composer-text"), next2 = composerPick(input.value, input.selectionStart, composer.kind, row.name, t("ui.next.composer.useSkill", { name: row.name }));
  input.value = next2.value; input.selectionStart = input.selectionEnd = next2.caret; draftKeep(chatComposer.key);
  resetComposerMenu();
  input.focus();
}

function resetComposerMenu() {
  store.ui.skillLoad = null; composer.rows = []; $("composer-menu").hidden = true;
}

function renderComposerMenu() {
  var input = $("composer-text"), menu = $("composer-menu"), asked = composerQuery(input.value, input.selectionStart);
  if (!asked) { resetComposerMenu(); return; }
  if (asked.kind !== "skill") store.ui.skillLoad = null;
  var agent = chat.agentId;
  if (asked.kind === "skill" && agent && (!store.ui.skillLoad || store.ui.skillLoad.agent !== agent)) {
    var load = store.ui.skillLoad = { agent: agent, skills: [] };
    getJson("/api/skills?agentId=" + encodeURIComponent(agent)).then(function (got) {
      if (store.ui.skillLoad !== load || chat.agentId !== agent) return;
      load.skills = got.skills || []; renderComposerMenu();
    }, function () { if (store.ui.skillLoad === load) store.ui.skillLoad = null; });
  }
  composer.kind = asked.kind; composer.rows = composerRows(asked);
  if (composer.at >= composer.rows.length) composer.at = 0;
  menu.replaceChildren();
  // Nothing matches: nothing shows. What was typed may be a sentence that starts with "/" or "@" (INV-2490).
  menu.hidden = composer.rows.length === 0;
  composer.rows.forEach(function (row, index) {
    var item = el("button", index === composer.at ? "on" : "");
    item.type = "button";
    item.appendChild(el("b", "", row.name)); item.appendChild(el("span", "why", clip(row.note, 80)));
    // mousedown, so the choice is made before the textarea loses the caret it is made at
    item.addEventListener("mousedown", function (event) { event.preventDefault(); composerChoose(row); });
    menu.appendChild(item);
  });
}

function composerStart() {
  var input = $("composer-text");
  var lastPulse = 0, lastTarget = "";
  function composing() {
    if (!chat.agentId || document.hidden || document.activeElement !== input) return;
    var target = { agent: chat.agentId, conversation: chat.conversation || "main" };
    var key = JSON.stringify(target), now = Date.now();
    if (key === lastTarget && now - lastPulse < 2000) return;
    lastTarget = key;
    lastPulse = now;
    postJson("/api/composing", target, undefined, { keepEdits: true }).catch(function () {});
  }
  input.addEventListener("compositionstart", composing);
  input.addEventListener("compositionupdate", composing);
  input.addEventListener("input", composing);
  input.addEventListener("input", renderComposerMenu);
  input.addEventListener("input", forgetMentionReadiness);
  input.addEventListener("blur", resetComposerMenu);
  // Before the composer's own Enter: with the menu open, Enter chooses instead of sending. Esc is composerEscape's.
  input.addEventListener("keydown", function (event) {
    if (chatImeActive(event) || $("composer-menu").hidden || composer.rows.length === 0) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      composer.at = (composer.at + (event.key === "ArrowDown" ? 1 : composer.rows.length - 1)) % composer.rows.length;
      event.preventDefault(); renderComposerMenu();
    } else if ((event.key === "Enter" && !event.isComposing) || event.key === "Tab") {
      event.preventDefault(); event.stopImmediatePropagation(); composerChoose(composer.rows[composer.at]);
    }
  }, true);
}
`;
