/**
 * Decoupled "Connect Chat Tools" workspace & minimal Stream/QR wizard (INV-2779).
 * Cleanly separated from data/MCP app connectors ("Apps & MCP").
 *   - Personal edition: step-by-step minimal wizard recommending Stream / QR (no public Webhook URL needed),
 *     with public Webhook folded under advanced details.
 *   - Organisation edition (driver & admin): shows ready enterprise Feishu/DingTalk/WeCom bot cards,
 *     direct-chat guidance, and a personal default answering agent selector (`POST /api/me/home-agent`).
 */

export const NEXT_SET_CHAT_CHANNELS_CSS = `
.chat-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(260px, 1fr)); gap: var(--set-card-gap); }
.chat-card { display: flex; flex-direction: column; gap: 8px; padding: var(--set-card-pad); border-radius: var(--set-radius-card); border: var(--set-border-card); background: var(--set-surface-card); box-shadow: var(--set-shadow-card); }
.chat-card-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.chat-card-name { font-weight: 600; font-size: var(--set-fs-card); }
.chat-wizard { display: flex; flex-direction: column; gap: var(--set-card-gap); padding: var(--set-card-pad-lg); border-radius: var(--set-radius-card); border: var(--set-border-strong); background: var(--set-surface-card); }
.chat-agent-row { display: flex; align-items: center; gap: var(--set-card-gap); flex-wrap: wrap; }
`;

export const NEXT_SET_CHAT_CHANNELS_JS = `
var doorsTab = "apps";
var chatChanUi = { summary: null, loading: false, wizardType: "", saving: false, timer: 0 };
// How often an open channels tab asks again, so a chip follows its door's connection (INV-2856).
var CHAT_CHANNELS_REFRESH_MS = 10000;

function chatChannelsShown() {
  return next.view === "settings" && settings.pane === "doors" && doorsTab === "chat";
}

// quiet is the timed refresh: it redraws only when something changed, and never under an open
// setup form, because a redraw rebuilds the inputs a person may be typing in. A refresh that fails
// keeps what was last read.
function loadChatChannelsSummary(quiet) {
  if (quiet && chatChanUi.loading) return;
  var before = JSON.stringify(chatChanUi.summary);
  readSettingsSnapshot(chatChanUi, "/api/chat-channels/summary", function (got) {
    chatChanUi.summary = got;
  }, function () {
    if (chatChanUi.summary === null) chatChanUi.summary = { channels: [], isOrganisation: isOrganisation() };
  }, function () {
    var redraw = quiet ? !chatChanUi.wizardType && !doors.adding && JSON.stringify(chatChanUi.summary) !== before : true;
    if (redraw && next.view === "settings" && settings.pane === "doors") render();
    else watchChatChannels();
  });
}

// One pending refresh while the channels tab is shown; drawing the tab starts it again.
function watchChatChannels() {
  if (chatChanUi.timer || !chatChannelsShown()) return;
  chatChanUi.timer = setTimeout(function () {
    chatChanUi.timer = 0;
    if (chatChannelsShown()) loadChatChannelsSummary(true);
  }, CHAT_CHANNELS_REFRESH_MS);
}

// The door's connection as the door reports it: connected, reconnecting or stopped. A summary
// without one is read as before, connected when the door was started.
function chatChannelConnection(ch) {
  if (!ch) return "stopped";
  return ch.connection || (ch.running ? "connected" : "stopped");
}

function renderDoorsTabBar(view) {
  var bar = el("div", "settings-subtabs");
  ["apps", "chat"].forEach(function (tab) {
    var btn = el("button", "seg", t("ui.next.doors.tab." + tab));
    btn.dataset.doorsTab = tab;
    btn.setAttribute("aria-pressed", String(doorsTab === tab));
    btn.addEventListener("click", function () {
      doorsTab = tab;
      if (tab === "chat" && chatChanUi.summary === null) loadChatChannelsSummary();
      render();
    });
    bar.appendChild(btn);
  });
  view.appendChild(bar);
}

function renderDefaultAgentPicker() {
  var box = el("section", "setting");
  box.appendChild(el("h2", "group", t("ui.next.chatChannels.defaultAgentTitle")));
  box.appendChild(el("p", "why", t("ui.next.chatChannels.defaultAgentDesc")));
  var agents = Object.keys((typeof next !== "undefined" && next.agents) || {}).map(function (id) { return next.agents[id]; });
  agents = agents.filter(function (a) { return a.canChooseHome !== false; });
  if (!agents.length) { box.appendChild(el("p", "why", t("ui.next.member.homeUnavailable"))); return box; }
  var current = (settings.me && settings.me.homeAgentId) || "";
  var options = [["", t("ui.next.chatChannels.defaultAgentUnset")]].concat(
    agents.map(function (a) { return [a.id, a.name || a.id]; })
  );
  var sel = selectOf(options, current);
  sel.dataset.chatDefaultAgent = "1";
  var save = el("button", "act-primary", t("ui.next.settings.save"));
  save.addEventListener("click", function () {
    if (!sel.value) return;
    // Through the slot the agent drawer makes the same choice through: two choices on their way at once are read back.
    var slot = slotIn(settings, "homeSlot"), chosen = sel.value;
    writeLatest(slot, postJson("/api/me/home-agent", { agentId: chosen }), {
      whole: function (got) { if (settings.me) settings.me.homeAgentId = got.homeAgentId || chosen; },
      again: function () { readLatest(slot, "/api/me", function (got) { if (settings.me) settings.me.homeAgentId = got.homeAgentId; render(); }, function (error) { failed(error); render(); }); },
      done: function () { toast(t("ui.next.chatChannels.defaultAgentSaved")); render(); }, failed: failed });
  });
  var row = el("div", "chat-agent-row");
  row.appendChild(sel);
  row.appendChild(save);
  box.appendChild(row);
  return box;
}

function renderPersonalChatWizard() {
  var type = chatChanUi.wizardType;
  var box = el("div", "chat-wizard");
  box.dataset.chatWizard = type;
  box.appendChild(el("b", "", t("ui.next.chatChannels.wizardTitle", { channel: t("ui.next.chatChannels.brand." + type) })));
  box.appendChild(el("p", "why", t("ui.next.chatChannels.streamRecommended")));

  var canSave = (type === "feishu" || type === "dingtalk") && canOperateInstallation();
  if (canSave) {
    var idInput = el("input"), appIdInput = el("input"), secretInput = el("input");
    idInput.value = type;
    appIdInput.placeholder = t("ui.next.chatChannels.appIdPlaceholder");
    secretInput.type = "password";
    secretInput.autocomplete = "off";
    secretInput.placeholder = t("ui.next.chatChannels.secretPlaceholder");
    box.appendChild(labelled(t("ui.next.chatChannels.appIdLabel"), appIdInput));
    box.appendChild(labelled(t("ui.next.chatChannels.secretLabel"), secretInput));

    var adv = el("details", "fold");
    adv.appendChild(el("summary", "", t("ui.next.chatChannels.advancedWebhook")));
    adv.appendChild(el("p", "why", t("ui.next.chatChannels.advancedWebhookNote")));
    box.appendChild(adv);

    var acts = el("div", "acts");
    var save = el("button", "act-primary", t("ui.next.chatChannels.connectNow"));
    var cancel = el("button", "act", t("ui.next.auto.cancel"));
    save.disabled = chatChanUi.saving;
    save.addEventListener("click", function () {
      if (!appIdInput.value.trim() || !secretInput.value.trim()) { appIdInput.focus(); return; }
      chatChanUi.saving = true;
      render();
      postJson("/api/channels/records", {
        id: idInput.value.trim(),
        type: type,
        appId: appIdInput.value.trim(),
        appSecret: secretInput.value.trim(),
      }).then(function () {
        chatChanUi.saving = false;
        chatChanUi.wizardType = "";
        toast(t("ui.next.chatChannels.connectedToast"));
        loadChatChannelsSummary();
        if (typeof loadDoors === "function") loadDoors();
      }, function (error) {
        chatChanUi.saving = false;
        failed(error);
        render();
      });
    });
    cancel.addEventListener("click", function () { chatChanUi.wizardType = ""; render(); });
    acts.appendChild(save);
    acts.appendChild(cancel);
    box.appendChild(acts);
  } else {
    box.appendChild(el("p", "why", t("ui.next.chatChannels.qrGuide")));
    var closeBtn = el("button", "act", t("ui.next.auto.cancel"));
    closeBtn.addEventListener("click", function () { chatChanUi.wizardType = ""; render(); });
    box.appendChild(closeBtn);
  }
  return box;
}

function renderChatChannelsWorkspace(view) {
  if (chatChanUi.summary === null && !chatChanUi.loading) {
    loadChatChannelsSummary();
  }
  watchChatChannels();
  var summary = chatChanUi.summary || { channels: [], isOrganisation: isOrganisation() };
  var channels = summary.channels || [];
  var org = isOrganisation();

  var wrap = el("section", "setting");
  wrap.dataset.chatChannelsWorkspace = "1";
  wrap.appendChild(el("h2", "group", t("ui.next.chatChannels.title")));
  wrap.appendChild(el("p", "why", t("ui.next.chatChannels.subtitle")));

  if (org) {
    var ready = channels.filter(function (c) { return c.running || c.credentialsSet; });
    if (ready.length) {
      var orgGrid = el("div", "chat-grid");
      ready.forEach(function (ch) {
        var card = el("div", "chat-card");
        var head = el("div", "chat-card-head");
        head.appendChild(el("span", "chat-card-name", ch.name || t("ui.next.chatChannels.brand." + ch.type)));
        var orgState = chatChannelConnection(ch);
        head.appendChild(el("span", "chip", t(orgState === "connected" ? "ui.next.chatChannels.orgReady" : orgState === "reconnecting" ? "ui.next.chatChannels.reconnecting" : "ui.next.doors.off")));
        card.appendChild(head);
        card.appendChild(el("p", "why", t("ui.next.chatChannels.orgDirectHint")));
        orgGrid.appendChild(card);
      });
      wrap.appendChild(orgGrid);
    } else {
      wrap.appendChild(el("p", "why", t(canOperateInstallation() ? "ui.next.chatChannels.orgNoneReadyAdmin" : "ui.next.chatChannels.orgNoneReady")));
    }
    view.appendChild(wrap);
    view.appendChild(renderDefaultAgentPicker());
    return;
  }

  // Personal edition: only real configurable Stream-mode channels (Feishu, DingTalk)
  var grid = el("div", "chat-grid");
  ["feishu", "dingtalk"].forEach(function (brand) {
    var existing = channels.filter(function (c) { return c.type === brand; })[0];
    var card = el("div", "chat-card");
    card.dataset.chatBrand = brand;
    var head = el("div", "chat-card-head");
    head.appendChild(el("span", "chat-card-name", t("ui.next.chatChannels.brand." + brand)));
    var state = chatChannelConnection(existing);
    var statusKey = state === "connected"
      ? "ui.next.apps.status.connected"
      : state === "reconnecting"
        ? "ui.next.chatChannels.reconnecting"
        : existing && existing.credentialsSet
          ? "ui.next.chatChannels.configuredStopped"
          : "ui.next.chatChannels.noPublicUrl";
    head.appendChild(el("span", "chip", t(statusKey)));
    card.appendChild(head);
    card.appendChild(el("p", "why", t("ui.next.chatChannels.brandDesc." + brand)));
    var acts = el("div", "acts");
    var btn = el("button", existing && existing.running ? "act" : "act-primary", t(existing && existing.running ? "ui.next.chatChannels.configure" : "ui.next.chatChannels.connect"));
    btn.addEventListener("click", function () {
      chatChanUi.wizardType = chatChanUi.wizardType === brand ? "" : brand;
      render();
    });
    acts.appendChild(btn);
    card.appendChild(acts);
    grid.appendChild(card);
  });
  wrap.appendChild(grid);
  if (chatChanUi.wizardType) wrap.appendChild(renderPersonalChatWizard());
  view.appendChild(wrap);
  view.appendChild(renderDefaultAgentPicker());
}
`;
