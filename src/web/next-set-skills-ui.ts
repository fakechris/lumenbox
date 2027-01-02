/**
 * Skills Health Cards & In-Place Remediation Workspace (INV-2780).
 * Accessible to both Admins and regular organisation members (`driver`).
 * Handles three remediation states in place:
 *   1. `missing_connector` -> direct jump to Connect apps
 *   2. `pending_consent`   -> inline script review & one-click INV-2222 consent
 *   3. `env_not_ready`     -> one-click agent repair prompt
 */

export const NEXT_SET_SKILLS_CSS = `
.skills-bar { display: flex; align-items: center; justify-content: space-between; gap: var(--set-card-gap); flex-wrap: wrap; margin-bottom: 10px; }
.skills-search { flex: 1 1 220px; max-width: 340px; }
.skills-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(290px, 1fr)); gap: var(--set-card-gap); }
.skill-card { display: flex; flex-direction: column; gap: 8px; padding: var(--set-card-pad); border-radius: var(--set-radius-card); border: var(--set-border-card); background: var(--set-surface-card); box-shadow: var(--set-shadow-card); }
.skills-grid .skill-card > .acts { flex-wrap: wrap; }
.skill-card-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.skill-card-title { display: flex; align-items: center; gap: 8px; font-weight: 600; font-size: var(--set-fs-card); min-width: 0; }
.skill-badges { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
.skill-consent-box { padding: var(--set-inset-pad); border-radius: var(--set-radius-inset); background: var(--warn-soft); color: var(--text); display: flex; flex-direction: column; gap: 8px; font-size: var(--set-fs-meta); }
.unread-note { margin: 12px 0; }
.skill-install-box { padding: var(--set-card-pad); border-radius: var(--set-radius-card); border: var(--set-border-strong); background: var(--set-surface-card); display: flex; flex-direction: column; gap: 8px; }
.skill-diff-box { padding: var(--set-inset-pad); border-radius: var(--set-radius-inset); border: var(--set-border-card); background: var(--set-surface-inset); display: flex; flex-direction: column; gap: 8px; }
`;

export const NEXT_SET_SKILLS_JS = `
var skillsUi = { data: null, catalog: null, loading: false, loadSeq: 0, error: "", query: "", reviewSlug: "", showInstall: false, diffSlug: "", diffs: new Map(), updating: "", tab: "installed" };

function invalidateSkillsUi() {
  skillsUi.loadSeq++;
  skillsUi.data = null; skillsUi.catalog = null; skillsUi.loading = false;
  skillsUi.diffSlug = ""; skillsUi.diffs = new Map();
}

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
  var isOrg = typeof settings !== "undefined" && settings.setup ? isOrganisation()
    : typeof team === "undefined" || !team || !team.installation || team.installation.mode !== "single-machine";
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
  if (!chat.agentId) { toast(t("ui.next.skills.selectAgent")); return; }
  var key = chatTarget();
  openChat(chat.agentId, chat.conversation);
  if (key !== chatComposer.key || key !== chatTarget() || watchOnly() || composerHolds(key)) {
    toast(t("ui.next.skills.mergeDraftBusy")); return;
  }
  setChatDraft(key, text);
  var input = $("composer-text");
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.focus();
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

function updateSharedSkill(item, boxId, button) {
  var key = boxId + ":" + item.slug + "@" + (item.orgVersion || "");
  if (skillsUi.updating === key) return;
  var address = typeof location !== "undefined" ? location.search : "";
  skillsUi.updating = key;
  if (button) button.disabled = true;
  function stillHere() {
    return next.view === "settings" && settings.pane === "skills" && (typeof location === "undefined" || location.search === address);
  }
  postJson("/api/org-skills/update", { box: boxId, slug: item.slug }).then(function (got) {
    skillsUi.updating = "";
    if (!stillHere()) return;
    if (got && got.mode === "fast_forward") {
      toast(t("ui.next.skills.updatedFast", { name: item.name || item.slug, version: got.toVersion || item.orgVersion || "" }));
      skillsUi.diffs.clear();
      loadSkillsUi();
      return;
    }
    var chosen = agentForSandbox(boxId);
    if (!chosen) {
      toast(t("ui.next.skills.mergeNeedAgent"));
      if (button && button.isConnected) button.disabled = false;
      return;
    }
    openChat(chosen.id);
    var conversation = chatTarget();
    if (chat.agentId !== chosen.id || chatComposer.key !== conversation || watchOnly() || composerHolds(conversation)) {
      toast(t("ui.next.skills.mergeDraftBusy"));
      return;
    }
    setChatDraft(conversation, t("ui.next.skills.agentUpdatePrompt", { slug: item.slug, version: (got && got.toVersion) || item.orgVersion || "" }));
  }, function (error) {
    skillsUi.updating = "";
    if (button && button.isConnected) button.disabled = false;
    failed(error);
  });
}

function loadUpstreamDiff(item, boxId) {
  var key = boxId + ":" + item.slug + "@" + (item.orgVersion || "");
  if (skillsUi.diffs.get(key) === "loading") return;
  var diffs = skillsUi.diffs;
  diffs.set(key, "loading");
  getJson("/api/org-skills/upstream-diff?box=" + encodeURIComponent(boxId) + "&slug=" + encodeURIComponent(item.slug)).then(function (got) {
    if (diffs !== skillsUi.diffs) return;
    diffs.set(key, got);
    render();
  }, function (err) {
    if (diffs !== skillsUi.diffs) return;
    diffs.delete(key);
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
  var label = item.defaultDescription ? t("ui.next.extensions." + item.slug) : item.name || item.slug;
  title.appendChild(el("span", "who", String(label).slice(0, 1).toUpperCase()));
  title.appendChild(el("span", "", label));
  head.appendChild(title);
  head.appendChild(skillHealthChip(item));
  card.appendChild(head);

  var hasUpdate = item.source === "personal" && (item.upstreamStatus === "update_ready" || item.upstreamStatus === "update_available");
  var badges = el("div", "skill-badges");
  badges.appendChild(el("span", "chip", t("ui.next.skills.source." + (item.source || "personal"))));
  if (item.defaultDescription) badges.appendChild(el("span", "chip", item.slug));
  if (item.orgVersion && item.source !== "personal") {
    badges.appendChild(el("span", "chip", t("ui.next.skills.orgVersion", { version: item.orgVersion })));
  }
  if (item.upstreamVersion && item.source === "personal") {
    if (hasUpdate) {
      var upChip = el("span", "chip", t("ui.next.skills.upstreamUpdate", { version: item.orgVersion || "" }));
      upChip.classList.add("need");
      upChip.setAttribute("data-skill-upstream", item.upstreamStatus);
      badges.appendChild(upChip);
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

  var description = el("p", "why", item.defaultDescription ? t("ui.next.extensions." + item.slug + ".about") : item.description || t("ui.next.skills.noDesc"));
  if (item.defaultDescription) description.title = item.description;
  card.appendChild(description);
  if (item.duty) {
    var d = item.duty, sample = d.reportedBySkill;
    var status = d.process === "listed" ? t("ui.next.skills.running") :
      d.process === "not_listed" ? t("ui.next.skills.notListed") : t("ui.next.skills.noProcess");
    if (d.stopRequested && d.process === "listed") status += " · " + t("ui.next.skills.stopPending");
    else if (d.restart === "disabled") status += " · " + t("ui.next.skills.noRestart");
    var progress = sample ? t("ui.next.skills.sample", {
      time: new Date(sample.observedAt).toLocaleString(), processed: sample.processed, source: sample.source
    }) : t("ui.next.skills.noProgress");
    if (d.progress === "sample_overdue") progress = t("ui.next.skills.overdue") + " · " + progress;
    if (sample && d.missingAtSample) {
      var first = d.missingAtSample.first, last = d.missingAtSample.last;
      progress += " · " + (first === last ? t("ui.next.skills.gapOne", { first }) : t("ui.next.skills.gapRange", { first, last }));
    }
    card.appendChild(el("p", "why", status + " · " + progress + " · " + t("ui.next.skills.noReceipt")));
  }
  if (item.orgUpdatedAt && (item.source !== "personal" || hasUpdate)) {
    var when = typeof agoText === "function" ? agoText(item.orgUpdatedAt) : item.orgUpdatedAt;
    var updatedEl = el("p", "why", t("ui.next.skills.orgUpdated", { when: when || item.orgUpdatedAt }));
    updatedEl.setAttribute("data-skill-org-updated", "");
    card.appendChild(updatedEl);
  }
  if (item.orgNote && (item.source !== "personal" || hasUpdate)) {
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

  if (boxId && hasUpdate) {
    var updateBtn = el("button", "act-primary", t("ui.next.skills.updateSkill", { version: item.orgVersion || "" }));
    updateBtn.setAttribute("data-skill-update", item.slug);
    updateBtn.addEventListener("click", function () { updateSharedSkill(item, boxId, updateBtn); });
    acts.appendChild(updateBtn);

    var diffOpen = skillsUi.diffSlug === item.slug;
    var diffBtn = el("button", "act", t(diffOpen ? "ui.next.skills.hideChanges" : "ui.next.skills.viewChanges"));
    diffBtn.setAttribute("data-skill-diff-btn", item.slug);
    diffBtn.addEventListener("click", function () {
      skillsUi.diffSlug = diffOpen ? "" : item.slug;
      if (!diffOpen) loadUpstreamDiff(item, boxId);
      render();
    });
    acts.appendChild(diffBtn);
  }

  if (boxId && item.source === "personal" && typeof isOrganisation === "function" && isOrganisation() && canDriveAgents()) {
    var offer = el("button","act",t("ui.next.orgSkills.shareTab"));
    offer.addEventListener("click",function () {
      skillsUi.tab="offer";loadMyOfferBoxSkills(boxId,item.slug,"");
    });
    acts.appendChild(offer);
  }
  if (boxId && item.lastRevision && item.source === "personal") {
    var target = item.lastRevision.fromVersion;
    var backup = (target ? "v" + target + " · " : "") + new Date(item.lastRevision.at).toLocaleString();
    var undoBtn = el("button", "act", target ? t("ui.next.skills.restoreVersion", { version: target }) : t("ui.next.skills.undoUpdate"));
    undoBtn.setAttribute("data-skill-undo", item.slug);
    undoBtn.addEventListener("click", function () {
      if (!window.confirm(t("ui.next.skills.confirmRestore", { name: item.name || item.slug, backup: backup }))) return;
      undoBtn.disabled = true;
      postJson("/api/org-skills/revert", { box: boxId, slug: item.slug, revisionId: item.lastRevision.id }).then(function (got) {
        toast(t("ui.next.skills.undoneUpdate", { name: item.name || item.slug, backup: got.restoredVersion ? "v" + got.restoredVersion : backup }));
        skillsUi.diffs.clear();
        loadSkillsUi();
      }, function (err) { undoBtn.disabled = false; failed(err); });
    });
    acts.appendChild(undoBtn);
  }

  card.appendChild(acts);

  if (boxId && hasUpdate && skillsUi.diffSlug === item.slug) {
    var diffBox = el("div", "skill-diff-box");
    diffBox.setAttribute("data-skill-diff-box", item.slug);
    var diffKey = boxId + ":" + item.slug + "@" + (item.orgVersion || "");
    var diffData = skillsUi.diffs.get(diffKey);
    if (!diffData || diffData === "loading") {
      diffBox.appendChild(el("p", "why", t("ui.next.auto.reading")));
    } else {
      var shown = (diffData.upstreamDiff && diffData.upstreamDiff.files && diffData.upstreamDiff.files.length)
        ? diffData.upstreamDiff.files
        : ((diffData.diff && diffData.diff.files) || []);
      shown.forEach(function (f) {
        var d = el("details", "fold");
        d.open = shown.length <= 3;
        d.appendChild(el("summary", "", f.path + " (+" + (f.addedLines || 0) + " / -" + (f.removedLines || 0) + ")"));
        var pre = el("pre", "", f.patch || "");
        pre.style.whiteSpace = "pre-wrap"; pre.style.maxHeight = "220px"; pre.style.overflow = "auto";
        d.appendChild(pre);
        diffBox.appendChild(d);
      });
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
        var updChip = el("span", "chip", t("ui.next.skills.upstreamUpdate", { version: s.version }));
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
        postJson("/api/org-skills/install", { box: data.boxId, slug: s.slug }).then(function (got) {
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

/** What could not be loaded, why, and what to do (INV-3579): above the skills here, and above the list on Automations. */
function unreadNotice(rows, page, again) {
  var box = el("section", "skill-consent-box unread-note"), manyBoxes = boxes.list.length > 1;
  box.setAttribute("role", "status");
  box.appendChild(el("b", "", t("ui.next.unread." + page)));
  rows.forEach(function (row) {
    var line = !row.slug ? t("ui.next.unread.folder", { path: row.path }) :
      t("ui.next.unread." + row.why, { name: row.slug, path: row.path, detail: row.detail || "" });
    if (row.routine) line = t("ui.next.unread.routine", { line: line });
    box.appendChild(el("div", "", row.boxName && manyBoxes ? row.boxName + " · " + line : line));
  });
  ["refused", "invalid"].forEach(function (why) {
    if (rows.some(function (row) { return row.why === why; })) box.appendChild(el("div", "", t(why === "refused" ? "ui.next.unread.fixRefused" : "ui.next.unread.fixInvalid")));
  });
  var acts = el("div", "acts"), read = el("button", "act", t("ui.next.unread.again"));
  read.addEventListener("click", function () { read.disabled = true; again(); });
  acts.appendChild(read); box.appendChild(acts);
  return box;
}

function renderExtensions(view, data, admin) {
  var boxId = data.boxId;
  var bar = el("div", "skills-bar"), mcp = el("button", "act", t("ui.next.apps.addCustom"));
  mcp.addEventListener("click", function () {
    appsUi.targetBox = boxId; appsUi.installation = false; appsUi.probeId = null; appsUi.probe = null;
    appsUi.selectedTools = null; appsUi.riskAck = false; appsUi.hostStdioAck = false;
    appsUi.wizardOpen = true; openSettingsPane("doors");
  });
  bar.appendChild(el("h2", "group", t("ui.next.extensions.title")));
  bar.appendChild(mcp); view.appendChild(bar);
  if (!admin) {
    view.appendChild(el("p", "why", t("ui.next.extensions.member")));
    renderOrgSharedCatalogSection(view, data);
    return;
  }
  if (!boxId) { view.appendChild(el("p", "warn", skillsUi.error || t("ui.next.skills.mergeNeedAgent"))); return; }
  if (!skillsUi.extensions || skillsUi.extensions.boxId !== boxId) skillsUi.extensions = { boxId: boxId, local: null, results: null, mode: "local", query: "", agent: "", busy: false, error: "" };
  var ui = skillsUi.extensions;
  var refreshView = function () { if (next.view === "settings" && settings.pane === "skills") render(); };
  var sendExtension = function (body) {
    if (ui.busy) return;
    ui.busy = true; ui.error = "";
    postJson("/api/extensions", Object.assign({ boxId: boxId }, body)).then(function (result) {
      if (ui !== skillsUi.extensions) return;
      if (body.action === "list") ui.local = result.items;
      if (body.action === "search") ui.results = result.hits;
      if (body.action === "draft") {
        teach.open = result.id; teach.versions = null; teach.drafts = null;
        if (skillsUi.tab === "extensions") skillsUi.tab = "teaching";
        loadTeach(true);
      }
      if (body.action === "add") { toast(t("ui.next.extensions.added")); loadSkillsUi(); }
    }, function (error) { ui.error = error.message; }).then(function () { ui.busy = false; refreshView(); });
    if (body.action !== "list") refreshView();
  };
  var tabs = el("div", "chips");
  ["local", "hub"].forEach(function (mode) {
    var button = el("button", ui.mode === mode ? "chip on" : "chip", mode === "hub" ? t("ui.next.extensions.hub") : t("ui.next.extensions.builtin"));
    button.addEventListener("click", function () { ui.mode = mode; ui.error = ""; render(); });
    tabs.appendChild(button);
  });
  view.appendChild(tabs);
  var hub = ui.mode === "hub", rows = hub ? ui.results : ui.local;
  if (!hub && rows === null && !ui.busy && !ui.error) sendExtension({ action: "list" });
  var controls = el("div", "skills-bar");
  view.appendChild(el("p", "why", t(hub ? "ui.next.extensions.about" : "ui.next.extensions.local")));
  if (hub) {
    var agents = Object.values(next.agents || {}).filter(function (a) { return a.boxId === boxId; });
    var target = el("select");
    if (!agents.some(function (a) { return a.id === ui.agent; })) ui.agent = agents.length === 1 ? agents[0].id : "";
    var placeholder = el("option", "", t("ui.next.extensions.target")); placeholder.value = ""; target.appendChild(placeholder);
    agents.forEach(function (a) { var opt = el("option", "", agentName(a.id)); opt.value = a.id; target.appendChild(opt); });
    target.value = ui.agent; target.disabled = ui.busy;
    target.setAttribute("aria-label", t("ui.next.extensions.target"));
    target.addEventListener("change", function () { ui.agent = target.value; render(); });
    var input = el("input", "skills-search"), go = el("button", "act-primary", t("ui.next.extensions.search"));
    input.type = "search"; input.placeholder = t("ui.next.extensions.placeholder"); input.maxLength = 120;
    input.value = ui.query; input.disabled = go.disabled = ui.busy;
    input.addEventListener("input", function () { ui.query = input.value; });
    function searchHub() {
      if (!ui.busy && input.value.trim()) { ui.results = null; sendExtension({ action: "search", query: input.value.trim() }); }
    }
    input.addEventListener("keydown", function (ev) { if (!ev.isComposing && ev.key === "Enter") { ev.preventDefault(); searchHub(); } });
    go.addEventListener("click", searchHub);
    controls.appendChild(target); controls.appendChild(input); controls.appendChild(go);
    view.appendChild(controls);
  }
  if (ui.busy) view.appendChild(el("p", "why", t("ui.next.auto.reading")));
  if (ui.error) {
    view.appendChild(el("p", "warn", ui.error));
    if (!hub && rows === null) {
      var retry = el("button", "act", t("ui.next.extensions.retry"));
      retry.addEventListener("click", function () { ui.error = ""; render(); }); view.appendChild(retry);
    }
  }
  if (!rows) return;
  if (!rows.length) view.appendChild(el("p", "empty", t("ui.next.extensions.none")));
  var grid = el("div", "skills-grid");
  var installed = new Set((data.skills || []).map(function (s) { return s.slug; }));
  rows.forEach(function (item) {
    var card = el("div", "skill-card");
    card.appendChild(el("b", "skill-card-title", item.name || item.slug));
    if (hub) {
      var link = el("a", "why", item.owner + "/" + item.slug);
      link.href = item.url; link.target = "_blank"; link.rel = "noopener noreferrer"; card.appendChild(link);
    }
    card.appendChild(el("div", "why", item.summary));
    var added = !hub && installed.has(item.slug);
    var add = el("button", "act", t(added ? "ui.next.extensions.installed" : hub ? "ui.next.extensions.review" : "ui.next.extensions.add"));
    add.disabled = ui.busy || added || (hub && !ui.agent);
    add.addEventListener("click", function () {
      sendExtension(hub ? { action: "draft", owner: item.owner, slug: item.slug, agentId: ui.agent } : { action: "add", slug: item.slug });
    });
    card.appendChild(add); grid.appendChild(card);
  });
  view.appendChild(grid);
}

function renderSkillsPane(view) {
  if (skillsUi.data === null && !skillsUi.loading) {
    view.appendChild(el("p", "empty", t("ui.next.auto.reading")));
    loadSkillsUi();
    return;
  }
  var admin = canOperateInstallation();
  if (admin && typeof inOrganisationApp === "function" && inOrganisationApp()) {
    var params = new URLSearchParams(location.search);
    if (params.has("reviewDraft")) { renderReviewDraft(view,params); return; }
  }
  if (typeof orgEditor !== "undefined" && orgEditor === "extensions") {
    if (skillsUi.tab==="teaching") return renderSkillsTeachingSection(view);
    return renderExtensions(view, skillsUi.data || {}, admin);
  }
  // Publishing a draft reaches everybody who uses the skill: on an organisation that is the console's Skill drafts.
  var reviews = admin && !(typeof inOrganisationApp === "function" && inOrganisationApp());
  if (reviews && typeof teach !== "undefined" && teach.drafts === null && !teach.loading && typeof loadTeach === "function") loadTeach();
  var data = skillsUi.data || { skills: [], problems: [] };
  var pendingTeach = reviews && typeof teachPendingCount === "function" ? teachPendingCount() : 0;
  var tabEntries = [
    ["installed", t("ui.next.skills.tab.installed"), 0],
    ["extensions", t("ui.next.extensions.title"), 0],
    ["catalog", t("ui.next.skills.tab.catalog"), 0],
  ];
  if (typeof isOrganisation === "function" && isOrganisation() && canDriveAgents()) {
    tabEntries.splice(1,0,["offer",t("ui.next.orgSkills.shareTab"),0],["requests",t("ui.next.orgSkills.requests"),0]);
  }
  if (reviews && typeof renderSkillsTeachingSection === "function") tabEntries.push(["teaching", t("ui.next.skills.tab.teaching"), pendingTeach]);
  var active = tabEntries.some(function (e) { return e[0] === skillsUi.tab; }) ? skillsUi.tab : "installed";

  var subtabs = el("div", "settings-subtabs");
  tabEntries.forEach(function (entry) {
    var btn = el("button", "seg", entry[1]);
    btn.dataset.skillsTab = entry[0];
    btn.setAttribute("aria-pressed", String(active === entry[0]));
    if (entry[2] > 0) btn.appendChild(el("span", "subtab-badge", String(entry[2])));
    btn.addEventListener("click", function () {
      if (entry[0]==="requests" || entry[0]==="offer") mySkillOffers.data=null;
      skillsUi.tab=entry[0];render();
    });
    subtabs.appendChild(btn);
  });
  if (typeof inOrganisationApp === "function" && inOrganisationApp()) adminShortcut(subtabs,"skills");
  view.appendChild(subtabs);

  if (active === "offer" || active === "requests") {
    view.appendChild(offerSkillBlock(active === "requests") || el("p","empty",t("ui.next.auto.reading"))); return;
  }
  if (active === "extensions") {
    if (typeof inOrganisationApp === "function" && inOrganisationApp()) { adminShortcut(view,"extensions"); return renderExtensions(view,data,false); }
    return renderExtensions(view, data, admin);
  }
  if (active === "catalog") {
    renderOrgSharedCatalogSection(view, data);
    if (typeof renderSharedCatalogBlock === "function") renderSharedCatalogBlock(view, "skill");
    return;
  }
  if (active === "teaching") {
    if (typeof renderSkillsTeachingSection === "function") renderSkillsTeachingSection(view);
    return;
  }
  if (reviews && typeof renderSkillsTeachingSection === "function" && pendingTeach > 0) {
    renderSkillsTeachingSection(view);
  }
  var q = skillsUi.query.trim().toLowerCase();
  var list = (data.skills || []).filter(function (s) {
    if (!q) return true;
    if (s.defaultDescription && (t("ui.next.extensions." + s.slug) + " " + t("ui.next.extensions." + s.slug + ".about")).toLowerCase().indexOf(q) >= 0) return true;
    return String(s.name || "").toLowerCase().indexOf(q) >= 0 ||
      String(s.slug || "").toLowerCase().indexOf(q) >= 0 ||
      String(s.description || "").toLowerCase().indexOf(q) >= 0;
  });

  var sec = el("section", "setting"), head = el("div", "setting-head"), left = el("div", "setting-head-left");
  sec.dataset.skillsWorkspace = "1";
  left.appendChild(el("h2", "group", t("ui.next.skills.tab.installed")));
  if (!skillsUi.error) left.appendChild(el("span", "chip", t("ui.next.skills.count", { n: (data.skills || []).length })));
  head.appendChild(left);
  var acts = el("div", "acts");
  var createBtn = el("button", "act-primary", t("ui.next.skills.createByChat"));
  createBtn.dataset.skillsCreate = "1";
  createBtn.addEventListener("click", function () { sendPromptToChat(t("ui.next.skills.createPrompt")); });
  var installBtn = el("button", "act", t("ui.next.skills.installBtn"));
  installBtn.dataset.skillsInstall = "1";
  installBtn.addEventListener("click", function () { skillsUi.showInstall = !skillsUi.showInstall; render(); });
  acts.appendChild(createBtn);
  acts.appendChild(installBtn);
  head.appendChild(acts);
  sec.appendChild(head);

  var bar = el("div", "skills-bar");
  var search = el("input", "skills-search");
  search.placeholder = t("ui.next.skills.searchPlaceholder");
  search.value = skillsUi.query;
  search.dataset.skillsSearch = "1";
  search.addEventListener("input", function () { skillsUi.query = search.value; render(); });
  bar.appendChild(search);
  sec.appendChild(bar);

  if (skillsUi.error) sec.appendChild(el("p", "setting-error", skillsUi.error));
  var unread = data.unread || [];
  if (unread.length) sec.appendChild(unreadNotice(unread, "skills", function () { skillsUi.data = null; render(); }));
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
    var guidance = el("div", "skills-grid");
    list.forEach(function (item) {
      var system = !q && item.source === "personal" && item.scope === "global" && item.health === "ready" &&
        ["acting-for-them", "check-before-delivering", "forget", "skill-authoring"].includes(item.slug);
      (system ? guidance : grid).appendChild(renderSkillHealthCard(item, data.boxId || ""));
    });
    if (grid.childNodes.length) sec.appendChild(grid);
    if (guidance.childNodes.length) {
      var fold = el("details", "fold");
      fold.appendChild(el("summary", "", t("ui.next.extensions.guidance", { n: guidance.childNodes.length })));
      fold.appendChild(guidance); sec.appendChild(fold);
    }
  } else if (q || !unread.length) {
    sec.appendChild(el("p", "empty", t("ui.next.skills.empty")));
  }
  view.appendChild(sec);
}
`;
