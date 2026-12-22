/**
 * Skills Health Cards & In-Place Remediation Workspace (INV-2780).
 * Accessible to both Admins and regular organisation members (`driver`).
 * Handles three remediation states in place:
 *   1. `missing_connector` -> direct jump to Connect apps
 *   2. `pending_consent`   -> inline script review & one-click INV-2222 consent
 *   3. `env_not_ready`     -> one-click agent repair prompt
 */

export const NEXT_SET_SKILLS_CSS = `
.skills-bar { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
.skills-search { flex: 1 1 220px; max-width: 340px; }
.skills-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(290px, 1fr)); gap: 10px; }
.skill-card { display: flex; flex-direction: column; gap: 8px; padding: 13px 14px; border-radius: 12px; border: 1px solid var(--border); background: var(--surface); }
.skill-card-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.skill-card-title { display: flex; align-items: center; gap: 8px; font-weight: 600; font-size: 14px; min-width: 0; }
.skill-badges { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
.skill-consent-box { padding: 10px 12px; border-radius: 10px; background: var(--warn-soft); color: var(--text); display: flex; flex-direction: column; gap: 8px; font-size: 12.5px; }
.skill-install-box { padding: 12px 14px; border-radius: 12px; border: 1px solid var(--border-strong); background: var(--surface); display: flex; flex-direction: column; gap: 8px; }
`;

export const NEXT_SET_SKILLS_JS = `
var skillsUi = { data: null, loading: false, error: "", query: "", reviewSlug: "", showInstall: false };

function loadSkillsUi() {
  if (skillsUi.loading) return;
  skillsUi.loading = true;
  getJson("/api/skills/health").then(function (got) {
    skillsUi.data = got;
    skillsUi.error = "";
  }, function (error) {
    skillsUi.error = error.message || "";
    skillsUi.data = { skills: [], problems: [] };
  }).then(function () {
    skillsUi.loading = false;
    if (next.view === "settings" && settings.pane === "skills") render();
  });
}

function sendPromptToChat(text) {
  if (typeof returnFromSettings === "function") returnFromSettings();
  else navigateView("chat");
  setTimeout(function () {
    var input = $("composer-text");
    if (!input) return;
    input.value = text;
    input.focus();
    if (typeof sizeChatComposer === "function") sizeChatComposer();
    if (typeof renderStopSend === "function") renderStopSend();
  }, 50);
}

function skillHealthChip(item) {
  var chip = el("span", "chip");
  if (item.health === "ready") {
    chip.classList.add("done");
    chip.textContent = t("ui.next.skills.health.ready");
  } else if (item.health === "missing_connector") {
    chip.classList.add("need");
    chip.textContent = t("ui.next.skills.health.missingConnector", { name: item.missingConnector || "" });
  } else if (item.health === "pending_consent") {
    chip.classList.add("need");
    chip.textContent = t("ui.next.skills.health.pendingConsent");
  } else if (item.health === "declined") {
    chip.classList.add("need");
    chip.textContent = t("ui.next.skills.health.declined");
  } else {
    chip.classList.add("stuck");
    chip.textContent = t("ui.next.skills.health.envNotReady");
  }
  return chip;
}

function renderSkillHealthCard(item) {
  var card = el("div", "skill-card");
  card.dataset.skillSlug = item.slug;
  card.dataset.skillHealth = item.health;

  var head = el("div", "skill-card-head");
  var title = el("div", "skill-card-title");
  title.appendChild(el("span", "who", String(item.name || item.slug).slice(0, 1).toUpperCase()));
  title.appendChild(el("span", "", item.name || item.slug));
  head.appendChild(title);
  head.appendChild(skillHealthChip(item));
  card.appendChild(head);

  var badges = el("div", "skill-badges");
  badges.appendChild(el("span", "chip", t("ui.next.skills.source." + (item.source || "personal"))));
  if (item.orgVersion && item.source !== "personal") {
    badges.appendChild(el("span", "chip", t("ui.next.skills.orgVersion", { version: item.orgVersion })));
  }
  if (item.shadowState === "local_shadows_org") {
    var shadowChip = el("span", "chip", t("ui.next.skills.shadowLocalChip", { version: item.orgVersion || "" }));
    shadowChip.classList.add("need");
    badges.appendChild(shadowChip);
  } else if (item.shadowState === "org_shadows_local") {
    badges.appendChild(el("span", "chip", t("ui.next.skills.shadowOrgChip")));
  }
  card.appendChild(badges);

  card.appendChild(el("p", "why", item.description || t("ui.next.skills.noDesc")));
  if (item.orgUpdatedAt) {
    var when = typeof agoText === "function" ? agoText(item.orgUpdatedAt) : item.orgUpdatedAt;
    var updatedEl = el("p", "why", t("ui.next.skills.orgUpdated", { when: when || item.orgUpdatedAt }));
    updatedEl.setAttribute("data-skill-org-updated", "");
    card.appendChild(updatedEl);
  }
  if (item.orgNote && item.source !== "personal") {
    var orgNoteEl = el("p", "why", t("ui.next.skills.orgNote", { note: item.orgNote }));
    orgNoteEl.setAttribute("data-skill-org-note", "");
    card.appendChild(orgNoteEl);
  }
  if (item.shadowState === "local_shadows_org") {
    var localShadowEl = el("p", "why", t("ui.next.skills.shadowLocalNote", { path: item.path || "", version: item.orgVersion || "" }));
    localShadowEl.setAttribute("data-skill-shadow", "local");
    card.appendChild(localShadowEl);
  } else if (item.shadowState === "org_shadows_local") {
    var orgShadowEl = el("p", "why", t("ui.next.skills.shadowOrgNote"));
    orgShadowEl.setAttribute("data-skill-shadow", "org");
    card.appendChild(orgShadowEl);
  }
  if (item.health === "env_not_ready" && item.envReason) {
    card.appendChild(el("p", "why", item.envReason));
  }

  var acts = el("div", "acts");
  if (item.health === "missing_connector") {
    var connBtn = el("button", "act-primary", t("ui.next.skills.goConnect"));
    connBtn.addEventListener("click", function () {
      if (typeof doorsTab !== "undefined") doorsTab = "apps";
      openSettingsPane("doors");
    });
    acts.appendChild(connBtn);
  } else if (item.health === "pending_consent" || item.health === "declined") {
    var reviewBtn = el("button", "act-primary", t("ui.next.skills.reviewConsent"));
    reviewBtn.addEventListener("click", function () {
      skillsUi.reviewSlug = skillsUi.reviewSlug === item.slug ? "" : item.slug;
      render();
    });
    acts.appendChild(reviewBtn);
  } else if (item.health === "env_not_ready") {
    var fixBtn = el("button", "act-primary", t("ui.next.skills.oneClickFix"));
    fixBtn.addEventListener("click", function () {
      sendPromptToChat(t("ui.next.skills.fixPrompt", { name: item.name || item.slug, reason: item.envReason || "" }));
    });
    acts.appendChild(fixBtn);
  } else {
    var useBtn = el("button", "act", t("ui.next.skills.useInChat"));
    useBtn.addEventListener("click", function () {
      sendPromptToChat(t("ui.next.composer.useSkill", { name: item.name || item.slug }));
    });
    acts.appendChild(useBtn);
  }

  card.appendChild(acts);

  if ((item.health === "pending_consent" || item.health === "declined") && skillsUi.reviewSlug === item.slug) {
    var box = el("div", "skill-consent-box");
    box.appendChild(el("span", "", item.scriptSummary || t("ui.next.skills.consentDefaultSummary")));
    if (item.canConsent) {
      var approve = el("button", "act-primary", t("ui.next.skills.agreeRun"));
      approve.addEventListener("click", function () {
        postJson("/api/org-skills/consent", { box: item.consentBoxId || "", slug: item.slug, agree: true }).then(function () {
          skillsUi.reviewSlug = "";
          toast(t("ui.next.skills.consentAgreed"));
          loadSkillsUi();
        }, failed);
      });
      box.appendChild(approve);
    }
    card.appendChild(box);
  }
  return card;
}

function renderSkillsPane(view) {
  if (skillsUi.data === null && !skillsUi.loading) {
    view.appendChild(el("p", "empty", t("ui.next.auto.reading")));
    loadSkillsUi();
    return;
  }
  var admin = canOperateInstallation();
  var data = skillsUi.data || { skills: [], problems: [] };
  var q = skillsUi.query.trim().toLowerCase();
  var list = (data.skills || []).filter(function (s) {
    if (!q) return true;
    return String(s.name || "").toLowerCase().indexOf(q) >= 0 ||
      String(s.slug || "").toLowerCase().indexOf(q) >= 0 ||
      String(s.description || "").toLowerCase().indexOf(q) >= 0;
  });

  var sec = el("section", "setting");
  sec.dataset.skillsWorkspace = "1";
  var bar = el("div", "skills-bar");
  var search = el("input", "skills-search");
  search.placeholder = t("ui.next.skills.searchPlaceholder");
  search.value = skillsUi.query;
  search.dataset.skillsSearch = "1";
  search.addEventListener("input", function () { skillsUi.query = search.value; render(); });
  bar.appendChild(search);

  var acts = el("div", "acts");
  var createBtn = el("button", "act-primary", t("ui.next.skills.createByChat"));
  createBtn.dataset.skillsCreate = "1";
  createBtn.addEventListener("click", function () { sendPromptToChat(t("ui.next.skills.createPrompt")); });
  var installBtn = el("button", "act", t("ui.next.skills.installBtn"));
  installBtn.dataset.skillsInstall = "1";
  installBtn.addEventListener("click", function () { skillsUi.showInstall = !skillsUi.showInstall; render(); });
  acts.appendChild(createBtn);
  acts.appendChild(installBtn);
  bar.appendChild(acts);
  sec.appendChild(bar);

  if (skillsUi.error) sec.appendChild(el("p", "why", skillsUi.error));
  if (skillsUi.showInstall) {
    var guide = el("div", "skill-install-box");
    guide.appendChild(el("b", "", t("ui.next.skills.installTitle")));
    guide.appendChild(el("p", "why", t("ui.next.skills.installDesc")));
    var goFiles = el("button", "act", t("ui.next.devices.browseFiles"));
    goFiles.addEventListener("click", function () { navigateView("files"); });
    guide.appendChild(goFiles);
    sec.appendChild(guide);
  }

  if (list.length) {
    var grid = el("div", "skills-grid");
    list.forEach(function (item) { grid.appendChild(renderSkillHealthCard(item)); });
    sec.appendChild(grid);
  } else {
    sec.appendChild(el("p", "why", t("ui.next.skills.empty")));
  }
  view.appendChild(sec);
  if (typeof renderSharedCatalogBlock === "function") renderSharedCatalogBlock(view, "skill");

  if (admin && typeof orgSkillsBlock === "function") {
    var adv = el("details", "fold");
    adv.appendChild(el("summary", "", t("ui.next.skills.adminOrgLibrary")));
    var host = el("div", "fold-body");
    orgSkillsBlock(host);
    adv.appendChild(host);
    view.appendChild(adv);
  }
}
`;
