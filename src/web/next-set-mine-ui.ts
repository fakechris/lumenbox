/**
 * Settings that are a person's own, on the rebuilt page (INV-1825): what the agents know about them,
 * the tokens they issued for outside tools, and the approvals they gave once and for all. Everybody
 * sees their own; none of it is the installation's.
 */
export const NEXT_SET_MINE_JS = `
var mine = { person: null, tokens: null, policy: null, setup: null, needsPerson: false, error: "", issued: "", again: "", tab: "profile", alerts: { chats: null, error: "" } };
var PERSON_FIELDS = ["responsibilities", "projects", "goals", "interests", "habits", "preferences"];

function loadMine() {
  // Read together and taken in together: only the three answers of the read asked last (it is asked again after each change here).
  askLatest(slotIn(mine, "slot"), "mine", Promise.allSettled([getJson("/api/person"), getJson("/api/mcp"), getJson("/api/policy")]), function (got) {
    var errs = [];
    if (got[0].status === "fulfilled") mine.person = got[0].value;
    else { mine.person = mine.person || {}; errs.push(got[0].reason && got[0].reason.message || String(got[0].reason)); }
    if (got[1].status === "fulfilled") {
      mine.tokens = (got[1].value.tokens || []).filter(function (token) { return token.mine; });
      mine.setup = got[1].value.setup || null;
    } else { mine.tokens = mine.tokens || []; errs.push(got[1].reason && got[1].reason.message || String(got[1].reason)); }
    if (got[2].status === "fulfilled") mine.policy = got[2].value;
    else { mine.policy = mine.policy || {}; errs.push(got[2].reason && got[2].reason.message || String(got[2].reason)); }
    mine.error = errs.join(" · ");
    if (next.view === "settings") render();
  }, function () {});
}

/** Who wrote a line about the person: themselves, an agent, or a routine. */
function personSource(source) {
  var parts = String(source || "").split(":");
  if (parts[0] === "agent") return agentName(parts.slice(1).join(":"));
  if (parts[0] === "routine") return parts.slice(1).join(":");
  return "";
}

function aboutMeBlock() {
  var box = el("section", "setting"), head = el("div", "setting-head"), left = el("div", "setting-head-left");
  var entries = mine.person.entries || [], field = el("select"), text = el("input"), add = el("button", "act-primary", t("ui.next.mine.add"));
  var panel = el("div", "invite-panel"), row = el("div", "acts");
  left.appendChild(el("h2", "group", t("ui.next.mine.about")));
  left.appendChild(el("span", "chip", tCount("ui.next.mine.entryCount", entries.length)));
  head.appendChild(left); box.appendChild(head);
  box.appendChild(el("p", "why", t("ui.next.mine.aboutNote")));
  PERSON_FIELDS.forEach(function (name) {
    var lines = entries.filter(function (entry) { return entry.field === name; });
    var option = el("option", "", t("ui.next.mine.field." + name)); option.value = name; field.appendChild(option);
    if (!lines.length) return;
    box.appendChild(el("h3", "group", t("ui.next.mine.field." + name)));
    lines.forEach(function (entry) {
      var line = el("div", "fact"), who = personSource(entry.source), gone = el("button", "act", t("ui.next.mine.retract"));
      line.appendChild(el("span", "", entry.text + (who ? " · " + who : "")));
      gone.addEventListener("click", function () { postJson("/api/person/retract", { id: entry.id }).then(loadMine, failed); });
      line.appendChild(gone); box.appendChild(line);
    });
  });
  text.placeholder = t("ui.next.mine.addPlaceholder");
  add.addEventListener("click", function () {
    if (!text.value.trim()) { text.focus(); return; }
    postJson("/api/person", { field: field.value, text: text.value.trim() }).then(loadMine, failed);
  });
  row.appendChild(field); row.appendChild(text); row.appendChild(add);
  panel.appendChild(row); box.appendChild(panel);
  return box;
}

function tokenSetupNotice() {
  var fresh = settings.me && settings.me.identity === null && mine.setup && mine.setup.admins === 0;
  if (!fresh && !mine.needsPerson) return null;
  var notice = el("div", "needbox"); notice.setAttribute("role", "status");
  if (fresh && mine.setup.bootstrap) {
    notice.appendChild(el("p", "", t("ui.mcp.owner-needed")));
    var link = el("a", "", t("ui.mcp.first-admin")); link.href = "/bootstrap";
    notice.appendChild(link);
    notice.appendChild(el("p", "", t("ui.mcp.bootstrap-code")));
  } else notice.appendChild(el("p", "", t("ui.mcp.sign-in")));
  return notice;
}

function tokensBlock() {
  var box = el("section", "setting"), head = el("div", "setting-head"), left = el("div", "setting-head-left");
  var tokens = mine.tokens || [], label = el("input"), issue = el("button", "act-primary", t("ui.next.mine.issue")), row = el("div", "acts");
  left.appendChild(el("h2", "group", t("ui.next.mine.tokens")));
  left.appendChild(el("span", "chip", t("ui.next.mine.tokenCount", { n: tokens.length })));
  head.appendChild(left); box.appendChild(head);
  box.appendChild(el("p", "why", t("ui.next.mine.tokensNote")));
  var notice = tokenSetupNotice(); if (notice) box.appendChild(notice);
  if (mine.again) box.appendChild(signInAgainNotice(mine.again)); // a sign-in too old to mint (INV-2318)
  if (mine.issued) {
    // Shown this once: it is stored nowhere it could be read back from.
    var once = el("div", "needbox"), copy = el("button", "act", t("ui.next.msg.copy")), secret = mine.issued;
    once.appendChild(el("div", "", t("ui.next.mine.once"))); once.appendChild(el("code", "card-code", secret));
    copy.addEventListener("click", function () { navigator.clipboard.writeText(secret).then(function () { toast(t("ui.next.msg.copied")); }, failed); });
    once.appendChild(copy); box.appendChild(once);
  }
  tokens.forEach(function (token) {
    var line = el("div", "fact"), revoke = el("button", "act", t("ui.next.mine.revoke"));
    line.appendChild(el("span", "", (token.label || "") + " · " + new Date(token.createdAt).toLocaleDateString()));
    revoke.addEventListener("click", function () { postJson("/api/mcp/tokens/revoke", { createdAt: token.createdAt }).then(function () { mine.issued = ""; loadMine(); }, failed); });
    line.appendChild(revoke); box.appendChild(line);
  });
  label.placeholder = t("ui.next.mine.tokenLabel");
  issue.addEventListener("click", function () {
    var request = sendOnce(mine, "issuing", function () { return postJson("/api/mcp/tokens", { label: label.value.trim() }); });
    if (request) request.then(function (got) {
      mine.needsPerson = false; mine.issued = got.token || ""; mine.again = ""; loadMine();
    }, function (error) {
      if (error.data && error.data.code === "sign-in-again") { mine.again = error.message; render(); return; }
      if (!error.data || error.data.code !== "token-needs-person") { failed(error); return; }
      mine.needsPerson = true; mine.issued = ""; loadMine();
    });
  });
  row.appendChild(label); row.appendChild(issue); box.appendChild(row);
  return box;
}

function standingBlock() {
  var policy = mine.policy || {}, standing = policy.standing || [], shadow = policy.tierShadow || {};
  var box = el("section", "setting"), head = el("div", "setting-head"), left = el("div", "setting-head-left");
  left.appendChild(el("h2", "group", t("ui.next.mine.standing")));
  head.appendChild(left); box.appendChild(head);
  if (!standing.length && !(shadow.mode === "shadow" && shadow.total > 0)) {
    box.appendChild(el("p", "empty", t("ui.next.mine.noStanding")));
    return box;
  }
  if (standing.length) {
    box.appendChild(el("p", "why", t("ui.next.mine.standingNote")));
    standing.forEach(function (grant) {
      var line = el("div", "fact standing-grant"), revoke = el("button", "act", t("ui.next.mine.revoke"));
      line.appendChild(el("span", "", agentName(grant.agentId) + " · " + grant.description));
      revoke.addEventListener("click", function () { postJson("/api/policy/revoke", { fingerprint: grant.fingerprint }).then(loadMine, failed); });
      line.appendChild(revoke); box.appendChild(line);
    });
  }
  if (shadow.mode === "shadow" && shadow.total > 0) {
    box.appendChild(el("h3", "group", t("ui.next.mine.wouldAsk", { n: shadow.total })));
    (shadow.tools || []).slice(0, 12).forEach(function (row) { box.appendChild(fact(row.tool, String(row.count))); });
  }
  return box;
}

function labSetting(name) {
  var key = name + "Lab";
  var me = settings.me || {}, box = el("section", "setting"), label = el("label", "fact"), tick = el("input");
  var labPerson = me.labsPersonId || me.principalId;
  var canStart = labPerson && (me.role === "driver" || me.role === "admin");
  tick.type = "checkbox"; tick.dataset[key] = "1"; tick.checked = me[key] === true;
  tick.indeterminate = !!labPerson && me[key] === null;
  tick.disabled = tick.indeterminate || !labPerson || (!canStart && !tick.checked) || !!mine.savingLab;
  tick.addEventListener("change", function () {
    if (mine.savingLab || settings.me !== me) { render(); return; }
    mine.savingLab = true; tick.disabled = true;
    function finish() { mine.savingLab = false; if (next.view === "settings") render(); }
    function take(got) {
      if (settings.me && (settings.me.labsPersonId || settings.me.principalId) === labPerson) settings.me[key] = got[key] === true;
    }
    writeLatest(slotIn(settings, "homeSlot"), postJson("/api/me/preferences", { [key]: tick.checked, person: labPerson }), {
      // Other homeSlot writers update different fields. Only one Labs write can be in flight.
      again: rereadRole, done: function (got) { take(got); finish(); },
      failed: function (error) {
        if (settings.me && (settings.me.labsPersonId || settings.me.principalId) === labPerson) settings.me[key] = null;
        finish(); rereadRole(); failed(error);
      }
    });
  });
  label.appendChild(tick); label.appendChild(el("span", "", t("ui.next.mine." + name)));
  box.appendChild(label);
  box.appendChild(el("p", "why", t(canStart ? "ui.next.mine." + name + "Note" : "ui.next.mine.historySignIn")));
  return box;
}

/** Which admin alerts reach this Admin, in each private chat of theirs; what another Admin gets is that Admin's choice. */
function loadOwnAlerts() {
  readLatest(slotIn(mine.alerts, "slot"), "/api/me/alerts", function (got) { mine.alerts.chats = got.chats; mine.alerts.error = ""; if (next.view === "settings") render(); },
    function (error) { mine.alerts.error = (error && error.message) || String(error); if (next.view === "settings") render(); });
}
function ownAlertsBlock() {
  var box = el("section", "setting"), head = el("div", "setting-head"), chats = mine.alerts.chats, slot = slotIn(mine.alerts, "slot");
  box.dataset.ownAlerts = "1";
  head.appendChild(el("h2", "group", t("ui.next.alerts.title"))); box.appendChild(head);
  box.appendChild(el("p", "why", t("ui.next.alerts.desc")));
  if (mine.alerts.error) {
    var retry = el("button", "act", t("ui.next.system.retry"));
    retry.addEventListener("click", function () { mine.alerts.error = ""; loadOwnAlerts(); });
    box.appendChild(el("p", "setting-error", mine.alerts.error)); box.appendChild(retry);
    return box;
  }
  if (chats === null) { box.appendChild(el("p", "empty", t("ui.next.auto.reading"))); if (!readAsking(slot, "/api/me/alerts")) loadOwnAlerts(); return box; }
  if (!chats.length) box.appendChild(el("p", "empty", t("ui.next.alerts.noChat")));
  chats.forEach(function (chat) {
    var brand = chat.type === "feishu" ? t("ui.next.chatChannels.brand.feishu") : chat.type === "dingtalk" ? t("ui.next.chatChannels.brand.dingtalk") : chat.type || chat.door;
    var twice = chats.some(function (other) { return other !== chat && other.type === chat.type; });
    var choice = selectOf([["all", t("ui.next.alerts.all")], ["limits", t("ui.next.alerts.limits")], ["off", t("ui.next.alerts.off")]], chat.level);
    choice.dataset.alertChat = chat.key;
    choice.addEventListener("change", function () {
      choice.disabled = true;
      writeLatest(slot, postJson("/api/me/alerts", { key: chat.key, level: choice.value }), {
        whole: function (got) { mine.alerts.chats = got.chats; }, again: loadOwnAlerts,
        done: function () { toast(t("ui.next.settings.saved2")); render(); }, failed: function (error) { failed(error); loadOwnAlerts(); },
      });
    });
    box.appendChild(labelled(twice ? brand + " · " + chat.door : brand, choice));
  });
  return box;
}

function renderMinePane(view) {
  if (!settings.me) { view.appendChild(el("p", "empty", t("ui.next.auto.reading"))); return; } // who reads this is not known yet: no tab is chosen for them
  if (!canDriveAgents()) { mine.tab = "devices"; view.appendChild(phonesBlock()); return; } // a viewer has no agents, tokens or approvals of their own
  if (mine.person === null) { view.appendChild(el("p", "empty", t("ui.next.auto.reading"))); if (!readAsking(slotIn(mine, "slot"), "mine")) loadMine(); return; }
  if (mine.error) view.appendChild(el("p", "setting-error", t("ui.next.mine.partialFailed", { error: mine.error })));
  var linked = typeof skillLinkBlock === "function" ? skillLinkBlock() : null;
  if (linked) view.appendChild(linked);
  var active = mine.tab || "profile";
  var waitingConsent = 0;
  if (typeof myConsents !== "undefined" && myConsents.data && Array.isArray(myConsents.data.boxes)) {
    myConsents.data.boxes.forEach(function (b) {
      (b.skills || []).forEach(function (s) { if (s.state === "waiting") waitingConsent++; });
    });
  }
  var tabs = el("div", "settings-subtabs");
  [
    ["profile", t("ui.next.mine.tab.profile"), 0],
    ["devices", t("ui.next.mine.tab.devices"), 0],
    ["notifications", t("ui.next.mine.tab.notifications"), 0],
    ["tokens", t("ui.next.mine.tab.tokens"), 0],
    ["approvals", t("ui.next.mine.tab.approvals"), waitingConsent],
    ["labs", t("ui.next.mine.tab.labs"), 0],
  ].forEach(function (entry) {
    if (entry[0] === "notifications" && !canOperateInstallation()) return; // only Admins get alerts
    var btn = el("button", "seg", entry[1]);
    btn.dataset.mineTab = entry[0];
    btn.setAttribute("aria-pressed", String(active === entry[0]));
    if (entry[2] > 0) btn.appendChild(el("span", "subtab-badge", String(entry[2])));
    btn.addEventListener("click", function () { mine.tab = entry[0]; render(); });
    tabs.appendChild(btn);
  });
  view.appendChild(tabs);
  var blocks = [];
  if (active === "profile") blocks = [aboutMeBlock(), recapSetting()];
  else if (active === "labs") blocks = ["history", "context", "dispatch", "recall", "advice"].map(labSetting);
  else if (active === "notifications") blocks = canOperateInstallation() ? [ownAlertsBlock()] : [];
  else if (active === "devices") blocks = [phonesBlock()];
  else if (active === "tokens") blocks = [personalTokensBlock(), tokensBlock()];
  else {
    blocks = [consentBlock(), standingBlock()];
    if (typeof isOrganisation === "function" && isOrganisation()) {
      var submit = el("button","act",t("ui.next.orgSkills.shareTab"));
      submit.addEventListener("click", function () { skillsUi.tab = "offer"; openSettingsPane("skills"); });
      blocks.unshift(submit);
    }
  }
  blocks.forEach(function (block) { if (block) view.appendChild(block); });
}
`;
