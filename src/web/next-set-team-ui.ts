/**
 * The team's settings on the rebuilt page (INV-1825), first half: who the people are and what each
 * may do, inviting one, the scopes that narrow what agents may use, the secrets the agents are lent,
 * and the outside tool servers. An admin's pane. A secret's value is typed, saved and never shown
 * again; the page is told only that it exists and who holds it. A person's sign-ins, one revoked at a time, are
 * next-set-sign-ins-ui.ts.
 */
import { NEXT_SET_SIGN_INS_JS } from "./next-set-sign-ins-ui.ts";

export const NEXT_SET_TEAM_JS = `
var team = {
  people: null, installation: null, ledger: null, disk: null, error: "", invite: null, inviteCheck: 0, invites: [],
  scopes: null, allTools: [], vault: null, mcp: null, merge: null, waits: [], loadedAt: 0, timer: 0, tab: "people", readErrors: {},
};
var ROLES = ["admin", "driver", "viewer"];
var INVITE_MINUTES = ["15", "60", "1440", "10080"];
var invitePick = { role: "driver", minutes: "15" }, removing = { id: "" };

function sameInvitation(a, b) {
  return b.inviteId ? a.inviteId === b.inviteId : !!b.code && a.code === b.code;
}

function keepPeople(got) {
  team.invitesEnabled = got.invitesEnabled === true;
  team.people = got.people || []; team.installation = got.installation || {}; team.invites = got.invites || []; team.ledger = got.ledger || null; team.disk = got.disk || null; team.error = "";
  if (team.invite && !team.invites.some(function (invite) { return sameInvitation(invite, team.invite); })) team.invite = null; // used or expired
}

/** The People list, re-read while the pane is open so a person who just redeemed a code appears (INV-2054). */
function loadPeople() {
  team.loadedAt = Date.now(); clearTimeout(team.timer);
  team.timer = setTimeout(function () { if (next.view === "settings" && settings.pane === "team" && !removing.id) loadPeople(); }, 15000);
  return readLatest(slotIn(team, "read:people"), "/api/people", keepPeople, function (error) {
    team.people = team.people || []; team.error = error.message;
  }).then(function (outcome) {
    if (outcome !== "got") return outcome;
    if (team.installation.mode !== "organisation") { team.waits = []; return outcome; }
    return readLatest(slotIn(team, "read:waits"), "/api/policy", function (policy) { team.waits = policy.operationalWaits || []; }, function () {}).then(function () { return outcome; });
  }).then(function (outcome) {
    // A read a later one replaced changed nothing: drawing for it would only start the next, and none would ever arrive.
    if (outcome !== "old" && next.view === "settings") render();
  });
}

function loadTeam() {
  loadPeople();
  var also = function (key, path, keep) {
    readLatest(slotIn(team, "read:" + key), path, function (got) {
      delete team.readErrors[key];
      keep(got);
      if (next.view === "settings") render();
    }, function (error) {
      if (key !== "merge") team.readErrors[key] = (error && error.message) || String(error);
      if (next.view === "settings") render();
    });
  };
  also("scopes", "/api/scopes", function (got) { team.scopes = got.scopes || []; team.allTools = got.allTools || []; });
  also("vault", "/api/vault", function (got) { team.vault = got; });
  also("mcp", "/api/mcp", function (got) { team.mcp = got; });
  also("merge", "/api/installation/merge", function (got) { team.merge = got; });
  loadLimits();
}

function teamPaneOpen() { return next.view === "settings" && settings.pane === "team"; }

function operationalWaitsBlock() {
  if (!team.waits.length) return null;
  var box = el("section", "setting");
  box.appendChild(el("h2", "group", t("ui.next.waits.operational")));
  box.appendChild(el("p", "why", t("ui.next.waits.operationalNote")));
  team.waits.forEach(function (row) {
    box.appendChild(fact(t("ui.next.waits." + row.kind), (row.agentName || row.agentId) + " · " + new Date(row.at).toLocaleString()));
  });
  return box;
}

function watchTeamInvite() {
  if (team.inviteCheck || !team.invite || !teamPaneOpen()) return;
  team.inviteCheck = setTimeout(function () {
    if (!teamPaneOpen()) { team.inviteCheck = 0; return; }
    var invite = team.invite;
    // The newest read of the people, so it is kept; the pane is drawn again only when the code was used.
    readLatest(slotIn(team, "read:people"), "/api/people", function (got) {
      if (team.invite !== invite || !Array.isArray(got.invites)) return;
      var waiting = got.invites.some(function (active) { return sameInvitation(active, invite); });
      keepPeople(got);
      if (!waiting && teamPaneOpen()) render();
    }, function () {}).finally(function () {
      team.inviteCheck = 0; watchTeamInvite();
    });
  }, 3000);
}

/** A comma-separated field as a list, without blanks. */
function listOf(text) { return String(text || "").split(",").map(function (part) { return part.trim(); }).filter(Boolean); }

/** The roster with one person's role changed: the whole list is what the server takes. */
function rosterWith(people, id, role) {
  return people.map(function (person) { return { id: person.id, name: person.name, role: person.id === id ? role : person.role, identities: person.identities || [] }; });
}

function untilText(at) { return new Date(at).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }); }

/** Which doors a person signs in through, by the names the Doors pane uses. */
function doorsText(person) {
  return (person.doors || []).map(function (door) { return door.door === "web" ? t("ui.next.team.door.web") : door.door; }).join(", ");
}

/** What an admin needs to know before acting on a person: how they sign in, when they last did anything, their boxes. */
function personFacts(person) {
  var boxes = person.boxes || {}, doors = doorsText(person);
  return [
    doors ? t("ui.next.team.via", { via: doors }) : t("ui.next.team.noDoor"),
    person.lastActive ? t("ui.next.team.active", { when: agoText(person.lastActive) }) : t("ui.next.team.neverActive"),
    boxes.quota === null || boxes.quota === undefined ? t("ui.next.team.boxesFree", { n: boxes.held || 0 }) : t("ui.next.team.boxes", { n: boxes.held || 0, quota: boxes.quota })
  ].join(" · ");
}

function minutesPick(privileged) {
  var lasts = selectOf(INVITE_MINUTES.map(function (n) { return [n, t("ui.next.team.lasts." + n)]; }), invitePick.minutes);
  if (privileged) { lasts.value = "15"; lasts.disabled = true; }
  lasts.addEventListener("change", function () { invitePick.minutes = lasts.value; });
  return labelled(t("ui.next.team.lasts"), lasts);
}

function newCode(body, after) {
  var request = sendOnce(team, "inviting", function () { return postJson("/api/channels/invite", Object.assign({ minutes: Number(invitePick.minutes) }, body)); });
  if (request) request.then(function (got) { team.invite = got; if (after) after(); loadPeople(); }, failed);
}

/** A person's own actions. Removing takes a second press that says what it does; the last admin has none (INV-2053). */
function personActs(person) {
  var acts = el("div", "acts"), code = el("button", "act", t("ui.next.team.codeFor")), out = el("button", "act", t("ui.next.team.signOut"));
  code.addEventListener("click", function () { newCode({ principalId: person.id }); });
  out.addEventListener("click", function () {
    postJson("/api/principals/logout", { principalId: person.id }).then(function () { toast(t("ui.next.team.signedOut", { name: person.name })); }, failed);
  });
  if (team.invitesEnabled) acts.appendChild(code);
  // Signing the only admin out everywhere can leave nobody able to sign back in to the settings.
  if (person.lastAdmin) { acts.appendChild(el("span", "why", t("ui.next.team.lastAdmin"))); return acts; }
  acts.appendChild(out);
  if (removing.id !== person.id) {
    var remove = el("button", "act", t("ui.next.team.remove"));
    remove.addEventListener("click", function () { removing.id = person.id; render(); });
    acts.appendChild(remove); return acts;
  }
  var sure = el("button", "act-danger", t("ui.next.team.removeSure", { name: person.name })), keep = el("button", "act", t("ui.next.team.keep"));
  sure.addEventListener("click", function () {
    sure.disabled = true;
    getJson("/api/personal-boxes/admin").then(function (inventory) {
      sure.disabled = false;
      if (removing.id !== person.id) return;
      removeMemberComputerDialog(person, inventory, function (choice) {
        sure.disabled = true;
        postJson("/api/principals/remove", { principalId: person.id, disposition: choice || undefined }).then(function () {
          removing.id = ""; toast(t("ui.next.team.removed", { name: person.name })); loadPeople(); refresh();
        }, function (error) { removing.id = ""; failed(error); loadPeople(); refresh(); });
      });
    }, function (error) {
      sure.disabled = false; failed(error);
    });
  });
  keep.addEventListener("click", function () { removing.id = ""; render(); });
  var what = el("div", "needbox");
  what.appendChild(el("div", "", t("ui.next.team.removeWhat", { name: person.name })));
  if (person.self) what.appendChild(el("div", "why", t("ui.next.team.removeSelf")));
  var both = el("div", "acts"); both.appendChild(sure); both.appendChild(keep); what.appendChild(both);
  var whole = el("div", ""); whole.appendChild(acts); whole.appendChild(what);
  return whole;
}

function personLine(person, personal) {
  var line = el("div", "person-row"), head = el("div", "fact"), nameGroup = el("span", "setting-head-left"), owner = personal && person.id === team.installation.ownerId;
  nameGroup.appendChild(el("strong", "", person.name));
  if (person.self) nameGroup.appendChild(el("span", "chip", t("ui.next.team.you")));
  head.appendChild(nameGroup);
  if (owner) head.appendChild(el("span", "chip", t("ui.next.team.owner")));
  else {
    var role = selectOf(ROLES.map(function (name) { return [name, t("ui.next.team.role." + name)]; }), person.role);
    role.addEventListener("change", function () {
      delete role.dataset.edited; // the next redraw shows the role the server kept, refused or not
      // The roster as it is now, not as last drawn: a sign-in linked since then must survive the save.
      getJson("/api/people").then(function (got) {
        return postJson("/api/principals", { principals: rosterWith(got.people || [], person.id, role.value) });
      }).then(function () { toast(t("ui.next.settings.saved2")); loadPeople(); }, function (error) {
        failed(error); loadPeople();
      });
    });
    head.appendChild(role);
  }
  line.appendChild(head);
  line.appendChild(el("div", "why", personFacts(person)));
  if (!owner) line.appendChild(personActs(person));
  var signInList = signInsLine(person);
  if (signInList) line.appendChild(signInList);
  return line;
}

/** Who a code is for, as the card and the list of live codes say it (INV-2056). */
function inviteWho(invite) {
  if (invite.name) return t("ui.next.team.inviteFor", { name: invite.name });
  return t("ui.next.team.inviteAs", { role: t("ui.next.team.role." + invite.role) }) + (invite.note ? " · " + invite.note : "");
}

function inviteCard(invite) {
  // Good for one person, once, until a time: said with the code, because it is easy to assume otherwise.
  var once = el("div", "needbox");
  once.appendChild(el("strong", "", inviteWho(invite)));
  once.appendChild(el("div", "", t("ui.next.team.inviteNote", { when: untilText(invite.expiresAt) })));
  once.appendChild(el("code", "card-code", invite.link || invite.code || ""));
  if (invite.link && invite.code) once.appendChild(el("div", "why", t("ui.next.team.inviteCode", { code: invite.code })));
  return once;
}

function inviteForm(personal) {
  var row = el("div", "acts"), invite = el("button", "act", t(personal ? "ui.next.team.linkMine" : "ui.next.team.invite"));
  if (personal) {
    invite.addEventListener("click", function () { newCode({ principalId: team.installation.ownerId }); });
    row.appendChild(minutesPick()); row.appendChild(invite); return row;
  }
  var as = selectOf([["driver", t("ui.next.team.role.driver")], ["viewer", t("ui.next.team.role.viewer")], ["admin", t("ui.next.team.role.admin")]], invitePick.role);
  var note = el("input");
  note.maxLength = 80; note.placeholder = t("ui.next.team.inviteWhoPlaceholder");
  var duration = minutesPick(as.value === "admin");
  as.addEventListener("change", function () {
    invitePick.role = as.value;
    var updated = minutesPick(as.value === "admin");
    duration.replaceWith(updated); duration = updated;
  });
  invite.addEventListener("click", function () {
    newCode({ role: as.value, note: note.value.trim() }, function () { note.value = ""; delete note.dataset.edited; });
  });
  [labelled(t("ui.next.team.inviteRole"), as), labelled(t("ui.next.team.inviteWho"), note), duration, invite].forEach(function (node) { row.appendChild(node); });
  return row;
}

function peopleBlock() {
  var box = el("section", "setting"), personal = (team.installation || {}).mode === "single-machine", list = el("div", "setting-list");
  var head = el("div", "setting-head"), left = el("div", "setting-head-left"), people = team.people || [];
  box.id = "org-admin-people"; box.setAttribute("tabindex", "-1");
  left.appendChild(el("h2", "group", t("ui.next.team.people")));
  left.appendChild(el("span", "chip", t("ui.next.team.peopleCount", { n: people.length })));
  head.appendChild(left); box.appendChild(head);
  var edition = team.merge && team.merge.edition; // which edition this is and why (INV-2423)
  if (edition) box.appendChild(el("p", "guidance", t("ui.next.team.edition." + (edition.why === "recorded" ? edition.mode : edition.why))));
  people.forEach(function (person) { list.appendChild(personLine(person, personal)); });
  box.appendChild(list);
  var panel = el("div", "invite-panel");
  panel.appendChild(el("h3", "group", t("ui.next.team.inviteTitle")));
  if (!personal) {
    var enabled = team.invitesEnabled;
    panel.appendChild(el("p", "guidance", t(enabled ? "ui.next.team.policyOn" : "ui.next.team.policyOff")));
    var toggle = el("button", "act", t(enabled ? "ui.next.team.disableCodes" : "ui.next.team.enableCodes"));
    toggle.addEventListener("click", function () {
      var request = sendOnce(team, "policySaving", function () { return postJson("/api/people/invite-policy", { enabled: !enabled }); });
      if (request) request.then(loadPeople, failed);
    });
    panel.appendChild(toggle);
    if (!enabled) { box.appendChild(panel); return box; }
  }
  panel.appendChild(inviteForm(personal));
  if (team.invite) panel.appendChild(inviteCard(team.invite));
  var waiting = team.invites || [];
  if (waiting.length > 0) {
    panel.appendChild(el("h3", "group", t("ui.next.team.pendingTitle")));
    waiting.forEach(function (invite) {
      panel.appendChild(el("div", "fact", t("ui.next.team.pendingLine", { code: invite.code || "••••••", who: inviteWho(invite), when: untilText(invite.expiresAt) })));
    });
  }
  box.appendChild(panel);
  return box;
}

/** The home's volume nearly full (INV-2338, INV-2364; the levels are disk-watch.ts's): how full, what is left, what takes the room, and the remedy for the kind of volume it is. */
function diskSize(size) { return size >= 1073741824 ? (size / 1073741824).toFixed(1) + " GB" : Math.round(size / 1048576) + " MB"; }
function diskBlock() {
  var disk = team.disk;
  if (!disk || (disk.level !== "warn" && disk.level !== "critical")) return null;
  var box = el("section", "setting"); box.setAttribute("data-disk", disk.level);
  if (box.classList) box.classList.add("setting-alert");
  var title = el("h2", "group", t("ui.next.team.disk.title." + disk.level));
  if (title.classList) title.classList.add("alert-title");
  box.appendChild(title);
  box.appendChild(el("p", "guidance", t("ui.next.team.disk.use", { percent: disk.percent, used: diskSize(disk.usedBytes), free: diskSize(disk.freeBytes), total: diskSize(disk.totalBytes) })));
  if (disk.level === "critical") box.appendChild(el("p", "guidance", t("ui.next.team.disk.critical", { free: diskSize(disk.freeBytes) })));
  box.appendChild(el("p", "guidance", t(disk.volume === "kubernetes" ? "ui.next.team.disk.warn.kubernetes" : "ui.next.team.disk.warn.local")));
  var largest = (disk.largest || []).filter(function (entry) { return entry.bytes >= 1048576; }).map(function (entry) { return entry.name + " " + diskSize(entry.bytes); }).join(" · ");
  if (largest) box.appendChild(el("p", "guidance", t("ui.next.team.disk.largest", { list: largest })));
  if (disk.partial) box.appendChild(el("p", "guidance", t("ui.next.team.disk.partial")));
  return box;
}

/** The audit files refusing writes, or lines a restart lost (INV-2337): said until every waiting line is written. */
function ledgerBlock() {
  var ledger = team.ledger;
  if (!ledger || (!ledger.failing && !ledger.pending && !ledger.lost)) return null;
  var box = el("section", "setting");
  box.appendChild(el("h2", "group", t("ui.next.team.ledger.title")));
  if (ledger.failing || ledger.pending) {
    var reason = t("ui.next.team.ledger.reason." + ((ledger.failing && ledger.failing.reason) || "other"));
    box.appendChild(el("p", "guidance", t("ui.next.team.ledger.failing", { reason: reason, n: ledger.pending || 0 })));
  }
  if (ledger.lost) box.appendChild(el("p", "guidance", t("ui.next.team.ledger.lost", { n: ledger.lost })));
  return box;
}

/** Several records that are one person, offered as a single merge; done only on a confirmed press, and then the installation restarts. */
function mergeBlock() {
  var merge = team.merge;
  if (!merge || !merge.offered) return null;
  var box = el("section", "setting"), name = el("input"), yes = el("button", "act-primary", t("ui.next.team.merge")), no = el("button", "act", t("ui.next.team.mergeNo")), acts = el("div", "acts");
  box.appendChild(el("h2", "group", t("ui.next.team.mergeTitle")));
  (merge.people || []).forEach(function (person) { box.appendChild(fact(person.name, (person.identities || []).map(function (row) { return row.door; }).join(", "))); });
  name.value = merge.ownerName || "";
  yes.addEventListener("click", function () {
    yes.disabled = true;
    postJson("/api/installation/merge", { confirm: true, digest: merge.digest, name: name.value.trim() }).then(function () {
      toast(t("ui.next.doors.restart")); postJson("/api/restart", {}).catch(function () {});
    }, function (error) { yes.disabled = false; failed(error); });
  });
  no.addEventListener("click", function () { postJson("/api/installation/merge", { decline: true, digest: merge.digest }).then(function () { team.merge = null; render(); }, failed); });
  box.appendChild(labelled(t("ui.next.team.mergeName"), name)); acts.appendChild(yes); acts.appendChild(no); box.appendChild(acts);
  return box;
}

/** Scopes: named limits on tools, secrets and sites that an agent can be put under. The whole list is saved together. */
function scopesBlock() {
  if (team.scopes === null) return null;
  var box = el("section", "setting"), head = el("div", "setting-head"), left = el("div", "setting-head-left"), rows = [];
  var add = el("button", "act", t("ui.next.team.addScope")), save = el("button", "act-primary", t("ui.next.settings.save")), acts = el("div", "acts");
  left.appendChild(el("h2", "group", t("ui.next.team.scopes")));
  left.appendChild(el("span", "chip", t("ui.next.team.scopeCount", { n: team.scopes.length })));
  head.appendChild(left); box.appendChild(head);
  box.appendChild(el("p", "why", t("ui.next.team.scopesNote")));
  team.scopes.forEach(function (scope) {
    var fold = el("details", "fold"), body = el("div", "fold-body"), name = el("input"), tools = el("input"), secrets = el("input"), hosts = el("input"), gone = el("button", "act", t("ui.next.doors.remove"));
    name.value = scope.name || ""; tools.value = (scope.tools || []).join(", "); secrets.value = (scope.secretIds || []).join(", "); hosts.value = (scope.egressHosts || []).join(", ");
    // A scope can move when another is removed. Its drafts and disclosure follow the id, not the row number.
    fold.dataset.foldKey = "scope:" + scope.id;
    [name, tools, secrets, hosts].forEach(function (input, field) { input.dataset.editKey = "scope:" + scope.id + ":" + field; });
    tools.placeholder = t("ui.next.team.allTools");
    var warning = el("p", "why");
    function checkNames() {
      var unknown = listOf(tools.value).filter(function (name) { return team.allTools.indexOf(name) < 0; });
      warning.hidden = !unknown.length;
      warning.textContent = unknown.length ? t("ui.next.team.unknownTools", { names: unknown.join(", ") }) : "";
    }
    tools.afterDraftRestore = checkNames;
    tools.addEventListener("input", checkNames);
    checkNames();
    fold.open = !!scope.fresh;
    fold.appendChild(el("summary", "", scope.name || scope.id));
    // Keep removal above live validation. It must never slide under the Save target.
    gone.addEventListener("click", function () {
      if (!window.confirm(t("ui.next.team.removeScope", { name: name.value.trim() || scope.id }))) return;
      team.scopes = team.scopes.filter(function (item) { return item.id !== scope.id; });
      render();
    });
    body.appendChild(gone);
    [labelled(t("ui.next.member.name"), name), labelled(t("ui.next.team.scopeTools"), tools), warning, labelled(t("ui.next.team.scopeSecrets"), secrets),
      labelled(t("ui.next.team.scopeHosts"), hosts)].forEach(function (node) { body.appendChild(node); });
    fold.appendChild(body); box.appendChild(fold);
    rows.push(function () {
      var next2 = Object.assign({}, scope, { name: name.value.trim() || scope.id, secretIds: listOf(secrets.value) });
      delete next2.fresh; delete next2.tools; delete next2.egressHosts;
      if (listOf(tools.value).length) next2.tools = listOf(tools.value);
      if (listOf(hosts.value).length) next2.egressHosts = listOf(hosts.value);
      return next2;
    });
  });
  add.addEventListener("click", function () {
    team.scopes = rows.map(function (read) { return read(); }).concat([{ id: "scope-" + Date.now().toString(36), name: "", secretIds: [], fresh: true }]); render();
  });
  save.addEventListener("click", function () {
    // The save answers with the list. Two saves on their way at once are read again instead: the earlier answer, arriving last, is not the list (INV-3882).
    var slot = slotIn(team, "read:scopes");
    writeLatest(slot, postJson("/api/scopes", { scopes: rows.map(function (read) { return read(); }) }), {
      whole: function (got) { team.scopes = got.scopes || []; },
      again: function () { readLatest(slot, "/api/scopes", function (got) { team.scopes = got.scopes || []; team.allTools = got.allTools || []; render(); }, function (error) { failed(error); render(); }); },
      done: function () { toast(t("ui.next.settings.saved2")); render(); }, failed: failed });
  });
  acts.appendChild(save); acts.appendChild(add); box.appendChild(acts);
  return box;
}

/** A grant's holder as a person reads it: an agent by its name, one not on this page's list by its id and so, anything else as written. */
function secretHolder(holder) {
  if (holder.indexOf("agent:") !== 0 || !next.agents) return holder;
  var agent = next.agents[holder.slice(6)];
  return agent ? agent.name : t("ui.next.team.agentGone", { who: holder.slice(6) });
}

/**
 * The holders as typed: an agent by its name or id, a holder the secret already has as the list shows it, "agent:<id>",
 * "principal:<id>" or "*". A name with a comma in it is matched as whole items, and refused when its parts also name holders, even ambiguously;
 * anything naming no one, or more than one agent, is returned as unknown, never saved.
 */
function secretHoldersTyped(text, held) {
  var agents = next.agents || {}, ids = Object.keys(agents), parts = listOf(text), got = { holders: [], unknown: [] };
  var low = function (name) { return listOf(name).join(",").toLowerCase(); }, commaNamed = {};
  ids.forEach(function (id) { var name = String(agents[id].name || ""); if (name.indexOf(",") >= 0) commaNamed[low(name)] = (commaNamed[low(name)] || []).concat([id]); });
  var one = function (said) {
    if (said === "*" || said.indexOf("agent:") === 0 || said.indexOf("principal:") === 0 || held.indexOf(said) >= 0) return said;
    var had = held.filter(function (h) { return h === "agent:" + said || (!agents[h.slice(6)] && secretHolder(h).toLowerCase() === said.toLowerCase()); });
    if (had.length === 1) return had[0];
    var found = ids.filter(function (id) { return id.toLowerCase() === said.toLowerCase() || String(agents[id].name || "").toLowerCase() === said.toLowerCase(); });
    return found.length === 1 ? "agent:" + found[0] : null;
  };
  var names = function (said) { return one(said) || ids.some(function (id) { return String(agents[id].name || "").toLowerCase() === said.toLowerCase(); }); };
  for (var at = 0; at < parts.length;) {
    var end = parts.length, named = null;
    for (; end > at + 1; end--) { named = commaNamed[parts.slice(at, end).join(",").toLowerCase()]; if (named) break; }
    if (named) {
      var whole = parts.slice(at, end).join(", ");
      if (named.length === 1 && !parts.slice(at, end).every(names)) got.holders.push("agent:" + named[0]); else got.unknown.push(whole);
      at = end; continue;
    }
    var holder = one(parts[at]);
    if (holder) got.holders.push(holder); else got.unknown.push(parts[at]);
    at++;
  }
  return got;
}

/** Secrets lent to agents. What is listed is that one exists, who holds it, where each may use it and its last use — never its value. */
function secretsBlock() {
  if (!team.vault) return null;
  var box = el("section", "setting"), head = el("div", "setting-head"), left = el("div", "setting-head-left"), needed = team.vault.neededBy || {};
  // A change is made to the grants as they are now, not as this page last read them: a card may have granted since (INV-2496).
  // Read and written through the slot the pane reads the secrets through: a change answers with the list, taken in unless another change overlapped.
  var vaultSlot = slotIn(team, "read:vault"), took = function (got) { team.vault = Object.assign({}, team.vault, { secrets: got.secrets || [] }); };
  // The read a change is built from is that change's own, never dropped for a later one; such changes go one at a time (page-read.ts, third rule).
  var fresh = function (id, then) {
    writeNext(slotIn(team, "write:vault"), function () {
      return getJson("/api/vault").then(function (got) { return then(((got.secrets || []).filter(function (s) { return s.id === id; })[0] || {}).grants || []); });
    }, { whole: function () {}, failed: failed });
  };
  var change = function (request, after) {
    return writeLatest(vaultSlot, request, { whole: took, again: function () { readLatest(vaultSlot, "/api/vault", function (got) { team.vault = got; render(); }, function (error) { failed(error); render(); }); },
      done: function () { if (after) after(); render(); }, failed: failed });
  };
  var put = function (body, after) { return change(postJson("/api/vault", body), after); };
  box.classList.add("secrets");
  left.appendChild(el("h2", "group", t("ui.next.team.secrets")));
  left.appendChild(el("span", "chip", t("ui.next.team.secretCount", { n: (team.vault.secrets || []).length })));
  head.appendChild(left);
  if (typeof openSettingsPane === "function") {
    var goVault = el("button", "act", t("ui.next.team.openVault"));
    goVault.addEventListener("click", function () { openSettingsPane("vault"); });
    head.appendChild(goVault);
  }
  box.appendChild(head);
  box.appendChild(el("p", "guidance", t("ui.next.team.secretsLegacyNote")));
  box.appendChild(el("p", "why", t("ui.next.team.secretsNote")));
  (team.vault.secrets || []).forEach(function (secret) {
    var line = el("div", "fact"), remove = el("button", "act", t("ui.next.doors.remove")), used = (team.vault.lastUsed || {})[secret.id];
    // Who holds it and where each may use it (INV-2496): this computer only, or its sandbox too, changed in place.
    var holders = (secret.grants || []).map(function (grant) { return t(grant.sandbox ? "ui.next.team.grantSandbox" : "ui.next.team.grantHost", { who: secretHolder(grant.holder) }); }).join(", ");
    var last = used ? t("ui.next.team.lastUsed", { who: used.agentName || secretHolder("agent:" + used.agentId), where: t("ui.next.team.where." + used.where),
      when: new Date(used.at).toLocaleString() }) : "";
    var note = [secret.description, holders ? t("ui.next.team.heldBy", { who: holders }) : "", last, (secret.domains || []).join(", "),
      (needed[secret.id] || []).length ? t("ui.next.team.neededBy", { who: needed[secret.id].join(", ") }) : ""];
    var text = el("span", ""); text.appendChild(el("b", "", secret.name || secret.id)); text.appendChild(el("div", "why", note.filter(Boolean).join(" · ")));
    (secret.restricted ? [] : secret.grants || []).filter(function (grant) { return grant.holder.indexOf("agent:") === 0; }).forEach(function (grant) {
      var flip = el("button", "act", t(grant.sandbox ? "ui.next.team.hostOnly" : "ui.next.team.allowSandbox", { who: secretHolder(grant.holder) }));
      flip.addEventListener("click", function () {
        fresh(secret.id, function (now) {
          var grants = now.map(function (other) { if (other.holder !== grant.holder) return other; var next = Object.assign({}, other); if (grant.sandbox) delete next.sandbox; else next.sandbox = true; return next; });
          return put({ id: secret.id, grants: grants }, function () { toast(t("ui.next.settings.saved2")); });
        });
      });
      text.appendChild(flip);
    });
    remove.addEventListener("click", function () {
      var sure = el("button", "act-danger", t((needed[secret.id] || []).length ? "ui.next.team.removeNeeded" : "ui.next.doors.removeSure"));
      sure.addEventListener("click", function () { change(postJson("/api/vault/remove", { id: secret.id })); });
      remove.replaceWith(sure);
    });
    line.classList.add("secret-row"); line.appendChild(text); line.appendChild(remove); box.appendChild(line);
  });
  var id = el("input"), value = el("input"), holders2 = el("input"), sites = el("input"), save = el("button", "act", t("ui.next.team.saveSecret"));
  value.type = "password"; value.autocomplete = "off"; holders2.placeholder = t("ui.next.team.holdersPlaceholder"); sites.placeholder = t("ui.next.team.sitesPlaceholder");
  save.addEventListener("click", function () {
    if (!id.value.trim()) { id.focus(); return; }
    // What was typed is read once, now: an edit while the vault is read does not change what this Save writes.
    var domains = listOf(sites.value), body = { id: id.value.trim() }, had = ((team.vault.secrets || []).filter(function (s) { return s.id === body.id; })[0] || {}).grants || [];
    var typed = secretHoldersTyped(holders2.value, had.map(function (grant) { return grant.holder; })), holders = typed.holders;
    // "git" among the sites means the secret is a git credential, as the classic field read it.
    body.kind = domains.indexOf("git") >= 0 ? "git" : null; body.domains = domains.filter(function (site) { return site !== "git"; });
    if (value.value) body.value = value.value;
    if (typed.unknown.length) { holders2.focus(); toast(t("ui.next.team.holderUnknown", { who: typed.unknown.join(", ") })); return; }
    fresh(body.id, function (now) {
      // A holder it already had keeps where it may use it: replacing the value is not taking its sandbox away.
      var had = {}; now.forEach(function (grant) { had[grant.holder] = grant; });
      body.grants = holders.map(function (holder) { return had[holder] ? Object.assign({}, had[holder]) : { holder: holder }; });
      return put(body, function () { id.value = ""; value.value = ""; holders2.value = ""; sites.value = ""; toast(t("ui.next.settings.saved2")); });
    });
  });
  [labelled(t("ui.next.team.secretId"), id), labelled(t("ui.next.team.secretValue"), value), labelled(t("ui.next.team.holders"), holders2), labelled(t("ui.next.team.sites"), sites), save]
    .forEach(function (node) { box.appendChild(node); });
  return box;
}

function toolServersBlock() {
  if (!team.mcp) return null;
  var box = el("section", "setting"), head = el("div", "setting-head"), left = el("div", "setting-head-left"), servers = team.mcp.servers || [], extensions = team.mcp.extensions, acts = el("div", "acts");
  left.appendChild(el("h2", "group", t("ui.next.team.servers")));
  left.appendChild(el("span", "chip", t("ui.next.team.serverCount", { n: servers.length })));
  head.appendChild(left); box.appendChild(head);
  servers.forEach(function (server) {
    var over = server.toolCount > (team.mcp.budget || Infinity);
    box.appendChild(fact(server.name, t(server.running ? "ui.next.doors.on" : "ui.next.doors.off") + " · " + t("ui.next.team.toolCount", { n: server.toolCount || 0 }) + (over ? " · " + t("ui.next.team.overBudget") : "")
      + (server.detail ? " · " + server.detail : "")));
  });
  if (!servers.length) box.appendChild(el("p", "why", t("ui.next.team.noServers")));
  if (extensions) {
    box.appendChild(fact(t("ui.next.team.extensions"), t("ui.next.team.toolCount", { n: (extensions.tools || []).length || extensions.tools || 0 })));
    (extensions.problems || []).forEach(function (problem) { box.appendChild(el("p", "why", String(problem))); });
  }
  [["/api/mcp/reload", t("ui.next.team.reloadServers")], ["/api/extensions/reload", t("ui.next.team.reloadExtensions")]].forEach(function (pair) {
    var again = el("button", "act", pair[1]);
    again.addEventListener("click", function () { again.disabled = true; postJson(pair[0], {}).then(function () { toast(t("ui.next.settings.saved2")); loadTeam(); }, function (error) { again.disabled = false; failed(error); }); });
    acts.appendChild(again);
  });
  box.appendChild(acts);
  return box;
}

function teamErrorNote(partLabel, error) {
  if (!error) return null;
  return el("p", "setting-error", t("ui.next.team.readFailed", { part: partLabel, error: error }));
}

function teamAutoTab() {
  if (typeof organisationPendingTarget !== "undefined" && organisationPendingTarget) {
    if (organisationPendingTarget === "org-admin-skills" || organisationPendingTarget === "org-skill-review") team.tab = "integrations";
    else if (organisationPendingTarget === "org-admin-tokens") team.tab = "access";
    else if (organisationPendingTarget === "org-admin-people") team.tab = "people";
  } else if (typeof location !== "undefined" && new URLSearchParams(location.search).has("orgOffer")) {
    team.tab = "integrations";
  }
}

/** Activating members from the directory is in Settings → Organisation (next-set-organisation-ui.ts, INV-2311). */
function renderTeamPane(view) {
  if (team.people === null) { view.appendChild(el("p", "empty", t("ui.next.auto.reading"))); if (!readAsking(slotIn(team, "read:people"), "/api/people")) loadTeam(); return; }
  if (Date.now() - team.loadedAt > 15000) loadPeople();
  if (team.error) { view.appendChild(el("p", "setting-error", team.error)); return; }
  watchTeamInvite();
  teamAutoTab();
  var active = team.tab || "people";
  var pendingOffers = typeof orgSkills !== "undefined" && Array.isArray(orgSkills.offers) ? orgSkills.offers.length : 0;
  var pendingMem = typeof limits !== "undefined" && limits.review && Array.isArray(limits.review.pending) ? limits.review.pending.length : 0;
  [diskBlock(), ledgerBlock(), mergeBlock()].forEach(function (block) { if (block) view.appendChild(block); });
  var tabs = el("div", "settings-subtabs");
  [
    ["people", t("ui.next.team.tab.people"), 0],
    ["access", t("ui.next.team.tab.access"), 0],
    ["limits", t("ui.next.team.tab.limits"), pendingMem],
    ["integrations", t("ui.next.team.tab.integrations"), pendingOffers],
  ].forEach(function (entry) {
    var btn = el("button", "seg", entry[1]);
    btn.dataset.teamTab = entry[0];
    btn.setAttribute("aria-pressed", String(active === entry[0]));
    if (entry[2] > 0) btn.appendChild(el("span", "subtab-badge", String(entry[2])));
    btn.addEventListener("click", function () {
      if (typeof organisationPendingTarget !== "undefined") organisationPendingTarget = "";
      team.tab = entry[0]; render();
    });
    tabs.appendChild(btn);
  });
  view.appendChild(tabs);
  var blocks = [];
  if (active === "people") {
    blocks = [peopleBlock(), operationalWaitsBlock()];
  } else if (active === "access") {
    blocks = [
      teamErrorNote(t("ui.next.team.part.scopes"), team.readErrors.scopes),
      scopesBlock(),
      serviceTokensBlock(),
      teamErrorNote(t("ui.next.team.part.vault"), team.readErrors.vault),
      secretsBlock(),
    ];
  } else if (active === "limits") {
    blocks = [
      teamErrorNote(t("ui.next.team.part.limits"), typeof limits !== "undefined" ? limits.error : ""),
      limitsBlock(),
      memoryReviewBlock(),
    ];
  } else {
    blocks = [
      orgSkillsBlock(),
      teamErrorNote(t("ui.next.team.part.mcp"), team.readErrors.mcp),
      toolServersBlock(),
      helpHookBlock(),
    ];
  }
  blocks.forEach(function (block) { if (block) view.appendChild(block); });
}
${NEXT_SET_SIGN_INS_JS}`;
