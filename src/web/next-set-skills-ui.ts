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
.skill-diff-box { padding: 10px 12px; border-radius: 10px; border: 1px solid var(--border); background: var(--surface-subtle, var(--surface)); display: flex; flex-direction: column; gap: 8px; }
`;

export const NEXT_SET_SKILLS_JS = `
var skillsUi = { data: null, catalog: null, loading: false, loadSeq: 0, error: "", query: "", reviewSlug: "", showInstall: false, diffSlug: "", diffs: new Map(), overwriting: "", merging: "" };

function loadSkillsUi() {
  var seq = ++skillsUi.loadSeq;
  skillsUi.loading = true;
  var healthReq = getJson("/api/skills/health").then(function (got) {
    if (seq !== skillsUi.loadSeq) return;
    skillsUi.data = got;
    skillsUi.error = "";
  }, function (error) {
    if (seq !== skillsUi.loadSeq) return;
    skillsUi.error = error.message || "";
    skillsUi.data = { skills: [], problems: [] };
  });
  var isOrg = typeof team === "undefined" || !team || !team.installation || team.installation.mode !== "single-machine";
  var catalogReq = isOrg
    ? getJson("/api/org-skills/catalog").then(function (got) {
        if (seq !== skillsUi.loadSeq) return;
        skillsUi.catalog = got || { skills: [] };
      }, function () {
        if (seq !== skillsUi.loadSeq) return;
        skillsUi.catalog = { skills: [] };
      })
    : Promise.resolve().then(function () { if (seq === skillsUi.loadSeq) skillsUi.catalog = { skills: [] }; });
  Promise.all([healthReq, catalogReq]).then(function () {
    if (seq !== skillsUi.loadSeq) return;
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

function agentForSandbox(boxId) {
  if (!boxId || typeof next === "undefined" || !next.agents) return null;
  var list = Object.values(next.agents);
  for (var i = 0; i < list.length; i++) {
    var a = list[i];
    if (!a || a.boxId !== boxId) continue;
    var box = typeof boxById === "function" ? boxById(a.boxId) : null;
    if (!box || box.connected) return a;
  }
  return null;
}

function startAgentUpstreamMerge(item, boxId, button) {
  var chosen = agentForSandbox(boxId);
  if (!chosen) { toast(t("ui.next.skills.mergeNeedAgent")); return; }
  var key = item.slug + "@" + (item.orgVersion || "");
  if (skillsUi.merging === key) return;
  var address = typeof location !== "undefined" ? location.search : "";
  skillsUi.merging = key;
  if (button) button.disabled = true;
  function stillHere() {
    return next.view === "settings" && settings.pane === "skills" && (typeof location === "undefined" || location.search === address);
  }
  getJson("/api/org-skills/upstream-diff?box=" + encodeURIComponent(boxId) + "&slug=" + encodeURIComponent(item.slug) + "&includeFiles=1")
    .then(function (got) {
      skillsUi.merging = "";
      if (!stillHere()) return;
      var currentAgent = agentForSandbox(boxId);
      if (!currentAgent || currentAgent.id !== chosen.id) { toast(t("ui.next.skills.mergeNeedAgent")); render(); return; }
      var bundle = JSON.stringify({ slug: got.slug, orgVersion: got.orgVersion, orgNote: got.orgNote || "", files: got.orgFiles || {}, diff: got.diff || null }, null, 2);
      var file = typeof File !== "undefined" ? new File([bundle], "org-skill-" + got.slug + "-v" + got.orgVersion + ".json", { type: "application/json" }) : null;
      openChat(chosen.id);
      var conversation = chatTarget();
      if (chat.agentId !== chosen.id || (typeof watchOnly === "function" && watchOnly()) ||
          (typeof chatDraft === "function" && chatDraft(conversation)) ||
          (typeof attachCount === "function" && attachCount())) {
        toast(t("ui.next.skills.mergeDraftBusy"));
        return;
      }
      if (file && typeof attachFiles === "function") attachFiles([file]);
      var dir = got.localPath || String(item.path || "").replace(/\\/SKILL\\.md$/, "");
      setChatDraft(conversation, t("ui.next.skills.mergePrompt", { slug: got.slug, version: got.orgVersion, path: item.path || (dir + "/SKILL.md"), dir: dir }));
    }, function (error) {
      skillsUi.merging = "";
      if (button && button.isConnected) button.disabled = false;
      failed(error);
    });
}

function loadUpstreamDiff(item, boxId) {
  var key = boxId + ":" + item.slug + "@" + (item.orgVersion || "");
  if (skillsUi.diffs.get(key) === "loading") return;
  skillsUi.diffs.set(key, "loading");
  getJson("/api/org-skills/upstream-diff?box=" + encodeURIComponent(boxId) + "&slug=" + encodeURIComponent(item.slug)).then(function (got) {
    skillsUi.diffs.set(key, got);
    render();
  }, function (err) {
    skillsUi.diffs.delete(key);
    failed(err);
  });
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

function renderSkillHealthCard(item, boxId) {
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
  if (item.upstreamVersion && item.source === "personal") {
    if (item.upstreamStatus === "update_ready") {
      var upChip = el("span", "chip", t("ui.next.skills.upstreamUpdateReady", { version: item.orgVersion || "" }));
      upChip.classList.add("need");
      upChip.setAttribute("data-skill-upstream", "update_ready");
      badges.appendChild(upChip);
    } else if (item.upstreamStatus === "update_available") {
      var modChip = el("span", "chip", t("ui.next.skills.upstreamUpdateEvolved", { version: item.orgVersion || "" }));
      modChip.classList.add("need");
      modChip.setAttribute("data-skill-upstream", "update_available");
      badges.appendChild(modChip);
    } else if (item.upstreamStatus === "evolved") {
      badges.appendChild(el("span", "chip", t("ui.next.skills.upstreamEvolved", { version: item.upstreamVersion })));
    } else if (item.upstreamStatus === "withdrawn") {
      badges.appendChild(el("span", "chip", t("ui.next.skills.upstreamWithdrawn")));
    } else {
      badges.appendChild(el("span", "chip", t("ui.next.skills.upstreamVersion", { version: item.upstreamVersion })));
    }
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
  if (item.orgUpdatedAt && (item.source !== "personal" || item.upstreamStatus === "update_ready" || item.upstreamStatus === "update_available")) {
    var when = typeof agoText === "function" ? agoText(item.orgUpdatedAt) : item.orgUpdatedAt;
    var updatedEl = el("p", "why", t("ui.next.skills.orgUpdated", { when: when || item.orgUpdatedAt }));
    updatedEl.setAttribute("data-skill-org-updated", "");
    card.appendChild(updatedEl);
  }
  if (item.orgNote && (item.source !== "personal" || item.upstreamStatus === "update_ready" || item.upstreamStatus === "update_available")) {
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

  if (boxId && item.upstreamStatus === "update_ready") {
    var upBtn = el("button", "act-primary", t("ui.next.skills.upgradeNow", { version: item.orgVersion || "" }));
    upBtn.setAttribute("data-skill-upgrade", item.slug);
    upBtn.addEventListener("click", function () {
      upBtn.disabled = true;
      postJson("/api/org-skills/install", { box: boxId, slug: item.slug, mode: "upgrade" }).then(function (got) {
        toast(t("ui.next.skills.upgraded", { name: item.name || item.slug, version: got.version || item.orgVersion || "" }));
        skillsUi.diffs.clear();
        loadSkillsUi();
      }, function (err) { upBtn.disabled = false; failed(err); });
    });
    acts.appendChild(upBtn);
  } else if (boxId && item.upstreamStatus === "update_available") {
    var mergeBtn = el("button", "act-primary", t("ui.next.skills.mergeWithAgent"));
    mergeBtn.setAttribute("data-skill-merge", item.slug);
    mergeBtn.addEventListener("click", function () { startAgentUpstreamMerge(item, boxId, mergeBtn); });
    acts.appendChild(mergeBtn);

    var diffOpen = skillsUi.diffSlug === item.slug;
    var diffBtn = el("button", "act", t(diffOpen ? "ui.next.skills.hideDiff" : "ui.next.skills.viewDiff"));
    diffBtn.setAttribute("data-skill-diff-btn", item.slug);
    diffBtn.addEventListener("click", function () {
      skillsUi.diffSlug = diffOpen ? "" : item.slug;
      skillsUi.overwriting = "";
      if (!diffOpen) loadUpstreamDiff(item, boxId);
      render();
    });
    acts.appendChild(diffBtn);
  }

  card.appendChild(acts);

  if (boxId && item.upstreamStatus === "update_available" && skillsUi.diffSlug === item.slug) {
    var diffBox = el("div", "skill-diff-box");
    diffBox.setAttribute("data-skill-diff-box", item.slug);
    var diffKey = boxId + ":" + item.slug + "@" + (item.orgVersion || "");
    var diffData = skillsUi.diffs.get(diffKey);
    if (!diffData || diffData === "loading") {
      diffBox.appendChild(el("p", "why", t("ui.next.auto.reading")));
    } else {
      var files = (diffData.diff && diffData.diff.files) || [];
      files.forEach(function (f) {
        var d = el("details", "fold");
        d.open = files.length <= 3;
        d.appendChild(el("summary", "", f.path + " (+" + (f.addedLines || 0) + " / -" + (f.removedLines || 0) + ")"));
        var pre = el("pre", "", f.patch || "");
        pre.style.whiteSpace = "pre-wrap"; pre.style.maxHeight = "220px"; pre.style.overflow = "auto";
        d.appendChild(pre);
        diffBox.appendChild(d);
      });
      var diffActs = el("div", "acts");
      var markBtn = el("button", "act", t("ui.next.skills.markMerged", { version: item.orgVersion || "" }));
      markBtn.addEventListener("click", function () {
        markBtn.disabled = true;
        postJson("/api/org-skills/install", { box: boxId, slug: item.slug, mode: "mark_merged" }).then(function (got) {
          toast(t("ui.next.skills.markedMerged", { name: item.name || item.slug, version: got.version || item.orgVersion || "" }));
          skillsUi.diffSlug = "";
          loadSkillsUi();
        }, function (err) { markBtn.disabled = false; failed(err); });
      });
      var owConfirming = skillsUi.overwriting === diffKey;
      var owBtn = el("button", "act", owConfirming
        ? t("ui.next.skills.overwriteConfirm", { version: item.orgVersion || "" })
        : t("ui.next.skills.overwriteLocal", { version: item.orgVersion || "" }));
      owBtn.setAttribute("data-skill-overwrite", item.slug);
      owBtn.addEventListener("click", function () {
        if (skillsUi.overwriting !== diffKey) { skillsUi.overwriting = diffKey; render(); return; }
        owBtn.disabled = true;
        postJson("/api/org-skills/install", { box: boxId, slug: item.slug, mode: "overwrite" }).then(function (got) {
          toast(t("ui.next.skills.overwritten", { name: item.name || item.slug, version: got.version || item.orgVersion || "" }));
          skillsUi.diffSlug = "";
          skillsUi.overwriting = "";
          loadSkillsUi();
        }, function (err) { owBtn.disabled = false; skillsUi.overwriting = ""; failed(err); });
      });
      diffActs.appendChild(markBtn);
      diffActs.appendChild(owBtn);
      diffBox.appendChild(diffActs);
    }
    card.appendChild(diffBox);
  }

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

function renderOrgSharedCatalogSection(view, data) {
  var catalog = skillsUi.catalog && Array.isArray(skillsUi.catalog.skills) ? skillsUi.catalog.skills : [];
  var shared = catalog.filter(function (s) { return !s.required; });
  if (!shared.length) return;
  var sec = el("section", "setting");
  sec.setAttribute("data-org-shared-skills", "1");
  sec.appendChild(el("h2", "group", t("ui.next.skills.orgCatalogTitle")));
  sec.appendChild(el("p", "why", t("ui.next.skills.orgCatalogDesc")));
  var localBySlug = new Map();
  (data.skills || []).forEach(function (s) { localBySlug.set(s.slug, s); });
  var grid = el("div", "skills-grid");
  shared.forEach(function (s) {
    var card = el("div", "skill-card");
    card.setAttribute("data-org-catalog-skill", s.slug);
    var head = el("div", "skill-card-head");
    var title = el("div", "skill-card-title");
    title.appendChild(el("span", "who", String(s.name || s.slug).slice(0, 1).toUpperCase()));
    title.appendChild(el("span", "", s.name || s.slug));
    head.appendChild(title);
    head.appendChild(el("span", "chip", t("ui.next.skills.orgVersion", { version: s.version })));
    card.appendChild(head);
    card.appendChild(el("p", "why", s.description || t("ui.next.skills.noDesc")));
    if (s.note) card.appendChild(el("p", "why", t("ui.next.skills.orgNote", { note: s.note })));
    var acts = el("div", "acts");
    var local = localBySlug.get(s.slug);
    if (local && local.upstreamVersion) {
      if (local.upstreamStatus === "update_ready" || local.upstreamStatus === "update_available") {
        var updChip = el("span", "chip", t("ui.next.skills.upstreamUpdateReady", { version: s.version }));
        updChip.classList.add("need");
        acts.appendChild(updChip);
      } else {
        var doneChip = el("span", "chip", t("ui.next.skills.alreadyInstalled", { version: local.upstreamVersion }));
        doneChip.classList.add("done");
        acts.appendChild(doneChip);
      }
    } else if (local) {
      acts.appendChild(el("span", "chip", t("ui.next.skills.localSameName")));
    } else if (data.boxId) {
      var btn = el("button", "act-primary", t("ui.next.skills.installToBox"));
      btn.setAttribute("data-org-catalog-install", s.slug);
      btn.addEventListener("click", function () {
        btn.disabled = true;
        postJson("/api/org-skills/install", { box: data.boxId, slug: s.slug, mode: "install" }).then(function (got) {
          toast(t("ui.next.skills.installedToBox", { name: s.name || s.slug, version: got.version || s.version }));
          loadSkillsUi();
        }, function (err) { btn.disabled = false; failed(err); });
      });
      acts.appendChild(btn);
    } else {
      acts.appendChild(el("span", "why", t("ui.next.skills.noBoxForInstall")));
    }
    card.appendChild(acts);
    grid.appendChild(card);
  });
  sec.appendChild(grid);
  view.appendChild(sec);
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
    list.forEach(function (item) { grid.appendChild(renderSkillHealthCard(item, data.boxId || "")); });
    sec.appendChild(grid);
  } else {
    sec.appendChild(el("p", "why", t("ui.next.skills.empty")));
  }
  view.appendChild(sec);
  renderOrgSharedCatalogSection(view, data);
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
