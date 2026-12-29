/**
 * The rest of the computers pane on the rebuilt page (INV-1825), for an organisation's admin: how
 * many personal computers each person and department may hold, the machines enrolled as nodes, and
 * what the host process itself is using. Each is shown only where the installation has it.
 */
export const NEXT_SET_BOXES_MORE_JS = `
var boxMore = { waitingForSetup: false, quotas: null, directories: null, nodes: null, resources: null, snapshot: "", sites: null, reads: {} };

/** Each thing here is read whole, through its own slot (page-read.ts): a late answer never replaces a later one, or what a save left. */
function boxMoreSlot(path) { return boxMore.reads[path] || (boxMore.reads[path] = readSlot()); }
function readQuotas() { readLatest(boxMoreSlot("/api/quotas"), "/api/quotas", function (got) { boxMore.quotas = got; if (next.view === "settings") render(); }, function () {}); }
function readBrowserSites() { readLatest(boxMoreSlot("/api/browser-sites"), "/api/browser-sites", function (got) { boxMore.sites = got; if (next.view === "settings") render(); }, function () {}); }
/**
 * A change to the browser's sites, which are saved whole and answered whole. What is sent is worked out by "change"
 * from the list held when its turn comes, one change at a time, so a second site added while the first is on its way
 * is added to a list that has the first (INV-3847). "change" returns nothing when the list already says it.
 */
function changeBrowserSites(change, refused) {
  writeNext(boxMoreSlot("/api/browser-sites"), function () { var body = change(boxMore.sites || {}); return body ? postJson("/api/browser-sites", body) : null; },
    { whole: function (got) { boxMore.sites = got; render(); }, failed: refused || failed });
}
function loadBoxMore(organisationOnly) {
  var also = function (path, keep) { readLatest(boxMoreSlot(path), path, function (got) { keep(got); if (next.view === "settings") render(); }, function () {}); };
  if (!organisationOnly && settings.me && settings.me.role === "admin") readBrowserSites();
  boxMore.waitingForSetup = !settings.setup;
  if (!isOrganisation()) return;
  readQuotas();
  also("/api/directories", function (got) { boxMore.directories = got.directories || []; });
  also("/api/nodes", function (got) { boxMore.nodes = got.nodes || []; });
}

/**
 * The private sites the sandbox's browser may open (INV-2368): an Admin's list, shown as the sites on
 * Settings → 本机 are — a chip per site with its ×, a field and Add — and saved whole on each change.
 */
function browserSitesBlock() {
  var sites = boxMore.sites;
  if (!sites || !(settings.me && settings.me.role === "admin")) return null;
  var box = el("section", "setting"), list = el("div", "tc-sites"), entries = sites.sites || [];
  box.appendChild(el("h2", "group", t("ui.bsites.title")));
  if (sites.embeddedHost) box.appendChild(el("p", "tc-say", t("ui.bsites.embedded")));
  // The rule in force, in one sentence for this edition (owner's decision 2026-11-30): open on a personal computer unless its switch is on.
  var personal = sites.edition === "personal";
  if (!personal) box.appendChild(el("p", "tc-say", t("ui.bsites.rule.organisation")));
  else {
    // The switch as Settings → 本机 draws its own: the rule in force beside a toggle.
    var head = el("div", "tc-head"), text = el("div", "tc-text"), flip = el("button", "tc-switch");
    text.appendChild(el("b", "", t("ui.bsites.switch")));
    text.appendChild(el("p", "why", t(sites.onlyListed ? "ui.bsites.rule.personalListed" : "ui.bsites.rule.personalOpen")));
    flip.setAttribute("role", "switch"); flip.setAttribute("aria-checked", String(sites.onlyListed === true)); flip.setAttribute("aria-label", t("ui.bsites.switch"));
    flip.addEventListener("click", function () {
      flip.disabled = true;
      changeBrowserSites(function (held) { return { onlyListed: !held.onlyListed }; }, function (error) { flip.disabled = false; failed(error); });
    });
    head.appendChild(text); head.appendChild(flip); box.appendChild(head);
  }
  box.appendChild(el("p", "tc-note", t("ui.bsites.about")));
  box.appendChild(el("p", "tc-note", t("ui.bsites.never")));
  box.appendChild(el("p", "tc-note", t(sites.backend === "kubernetes" ? "ui.bsites.kubernetes" : "ui.bsites.docker")));
  if (!entries.length) box.appendChild(el("p", "tc-say", t("ui.bsites.none")));
  entries.forEach(function (site) {
    var chip = el("span", "chip tc-site", site), drop = el("button", "tc-x", "×");
    drop.setAttribute("aria-label", t("ui.bsites.remove", { site: site }));
    drop.addEventListener("click", function () {
      changeBrowserSites(function (held) { var have = held.sites || []; return have.indexOf(site) < 0 ? null : { sites: have.filter(function (other) { return other !== site; }) }; });
    });
    chip.appendChild(drop); list.appendChild(chip);
  });
  box.appendChild(list);
  var line = el("div", "tc-connect"), input = el("input"), add = el("button", "act", t("ui.bsites.add"));
  input.placeholder = t("ui.bsites.placeholder"); input.setAttribute("aria-label", t("ui.bsites.title"));
  add.addEventListener("click", function () { var site = input.value.trim(); if (!site) { input.focus(); return; }
    changeBrowserSites(function (held) { var have = held.sites || []; return have.indexOf(site) >= 0 ? null : { sites: have.concat([site]) }; });
  });
  line.appendChild(input); line.appendChild(add); box.appendChild(line);
  return box;
}

/** A quota typed into a field: empty inherits (null), otherwise a whole number from 0 to 99; anything else is not sent. */
function quotaValue(text) {
  var trimmed = String(text || "").trim();
  if (trimmed === "") return { ok: true, value: null };
  return /^[0-9]{1,2}$/.test(trimmed) ? { ok: true, value: Number(trimmed) } : { ok: false };
}

function quotaBlock() {
  var quotas = boxMore.quotas;
  if (!quotas) return null;
  var box = el("section", "setting"), everyone = el("input"), inputs = [], save = el("button", "act-primary", t("ui.next.settings.save"));
  var numberInput = function (value) { var input = el("input"); input.inputMode = "numeric"; input.value = value === null || value === undefined ? "" : String(value); return input; };
  box.appendChild(el("h2", "group", t("ui.next.boxset.quotas")));
  box.appendChild(el("p", "why", t("ui.next.boxset.quotasNote")));
  everyone = numberInput(quotas.personalBoxQuota);
  box.appendChild(labelled(t("ui.next.boxset.quotaAll"), everyone));
  (boxMore.directories || []).forEach(function (directory) {
    var line = el("div", "fact"), sync = el("button", "act", t("ui.next.boxset.sync"));
    var chName = directory.channelId === "feishu" ? t("ui.next.chatChannels.brand.feishu") : directory.channelId === "dingtalk" ? t("ui.next.chatChannels.brand.dingtalk") : directory.channelId;
    var missingCreds = directory.status === "missing-credentials" || directory.status === "unconfigured" || directory.status === "no-credentials";
    if (missingCreds) sync.disabled = true;
    line.appendChild(el("span", "", chName + " · " + t("ui.next.boxset.sync." + directory.status) + " · " + t("ui.next.boxset.directory", { people: directory.people || 0, departments: directory.departments || 0 })));
    sync.addEventListener("click", function () { sync.disabled = true; postJson("/api/directories/sync", { channelId: directory.channelId }).then(loadBoxMore, function (error) { sync.disabled = false; failed(error); }); });
    line.appendChild(sync); box.appendChild(line);
  });
  [["department", quotas.departments || [], "key"], ["person", quotas.people || [], "id"]].forEach(function (group) {
    if (!group[1].length) return;
    var fold = el("details", "fold"), body = el("div", "fold-body");
    fold.appendChild(el("summary", "", t("ui.next.boxset.quota." + group[0]) + " · " + group[1].length));
    group[1].forEach(function (row) {
      var input = numberInput(row.override);
      inputs.push({ kind: group[0], id: row[group[2]], input: input, shown: row.override });
      body.appendChild(labelled(row.name + (group[0] === "person" ? " · " + t("ui.next.boxset.held", { n: row.held || 0 }) : ""), input));
    });
    fold.appendChild(body); box.appendChild(fold);
  });
  save.addEventListener("click", function () {
    // Only what the person changed here is sent (the server takes each field on its own): a number shown but not
    // touched may have been changed elsewhere since it was read, and sending it back would undo that (INV-3850).
    var same = function (typed, shown) { return typed === (shown === undefined ? null : shown); };
    var all = quotaValue(everyone.value), bad = all.ok ? null : everyone, body = { personBoxQuotas: {}, departmentBoxQuotas: {} };
    if (all.ok && !same(all.value, quotas.personalBoxQuota)) body.personalBoxQuota = all.value;
    inputs.forEach(function (row) {
      var read = quotaValue(row.input.value);
      if (!read.ok) { bad = bad || row.input; return; }
      if (!same(read.value, row.shown)) body[row.kind === "person" ? "personBoxQuotas" : "departmentBoxQuotas"][row.id] = read.value;
    });
    if (bad) { bad.focus(); toast(t("ui.next.boxset.quotaRange")); return; }
    writeLatest(boxMoreSlot("/api/quotas"), postJson("/api/quotas", body), {
      whole: function (got) { boxMore.quotas = got; render(); }, again: readQuotas, done: function () { toast(t("ui.next.settings.saved2")); }, failed: failed });
  });
  box.appendChild(save);
  return box;
}

/** One box of a node: its name and state; one that did not start says why, in the node's words (INV-2390). */
function nodeBoxLine(row) {
  return row.name + " (" + (row.state === "failed" ? t("ui.next.boxset.nodeBoxFailed", { reason: row.stateMessage || "" }) : row.state) + ")";
}

/** Machines enrolled to carry computers for the organisation; revoking one takes its computers away with it, so it is asked for twice. */
function nodesBlock() {
  var nodes = boxMore.nodes;
  if (!nodes || !nodes.length) return null;
  var box = el("section", "setting");
  box.appendChild(el("h2", "group", t("ui.next.boxset.nodes")));
  nodes.forEach(function (node) {
    var line = el("div", "fact"), text = el("span", ""), boxes2 = (node.boxes || []).map(nodeBoxLine).join(", ");
    text.appendChild(el("b", "", node.name));
    text.appendChild(el("div", "why", [node.revoked ? t("ui.next.boxset.revoked") : "", node.version || "", node.lastSeenAt ? new Date(node.lastSeenAt).toLocaleString() : "", boxes2].filter(Boolean).join(" · ")));
    line.appendChild(text);
    if (!node.revoked) {
      var revoke = el("button", "act", t("ui.next.mine.revoke"));
      revoke.addEventListener("click", function () {
        var sure = el("button", "act-danger", t("ui.next.boxset.revokeSure", { n: (node.boxes || []).length }));
        sure.addEventListener("click", function () { postJson("/api/nodes/revoke", { node: node.id }).then(function () { loadBoxMore(); readAgain(["boxes", "state"]); }, failed); });
        revoke.replaceWith(sure);
      });
      line.appendChild(revoke);
    }
    box.appendChild(line);
  });
  return box;
}

function megabytes(bytes2) { return typeof bytes2 === "number" ? Math.round(bytes2 / 1048576) + " MB" : "—"; }

/** What the host process is using, read when asked for; a heap snapshot is large and is asked for twice. */
function diagnosticsBlock() {
  if (!(settings.me && settings.me.role === "admin")) return null;
  var box = el("section", "setting"), fold = el("details", "fold"), body = el("div", "fold-body");
  fold.setAttribute("data-diagnostics-fold", "1");
  fold.appendChild(el("summary", "", t("ui.next.boxset.diagnostics"))); fold.appendChild(body); box.appendChild(fold);
  fold.open = boxMore.resources !== null;
  fold.addEventListener("toggle", function () {
    if (!fold.open || boxMore.resources !== null) return;
    getJson("/api/diagnostics/resources").then(function (got) { boxMore.resources = got; render(); }, function (error) { boxMore.resources = { error: error.message }; render(); });
  });
  var data = boxMore.resources;
  if (!data) return box;
  if (data.error) { body.appendChild(el("p", "why", data.error)); return box; }
  var process2 = data.process || {}, loop = data.eventLoop || {}, memory = data.box || {};
  body.appendChild(fact(t("ui.next.boxset.diag.memory"), megabytes(process2.rss) + " · " + megabytes(process2.heapUsed) + " / " + megabytes(process2.heapTotal)));
  body.appendChild(fact(t("ui.next.boxset.diag.uptime"), duration((process2.uptimeSeconds || 0) * 1000)));
  body.appendChild(fact(t("ui.next.boxset.diag.loop"), t("ui.next.boxset.diag.loopValue", { p50: Math.round(loop.p50Ms || 0), p99: Math.round(loop.p99Ms || 0), max: Math.round(loop.maxMs || 0) })));
  body.appendChild(fact(t("ui.next.boxset.diag.readers"), String(data.eventSubscribers || 0)));
  if (memory.memoryCurrent !== undefined) body.appendChild(fact(t("ui.next.boxset.diag.box"), megabytes(memory.memoryCurrent) + " / " + (memory.memoryMax === "max" ? "∞" : megabytes(memory.memoryMax))));
  // What the kept files take of their limit (INV-2769): past it the oldest sent copies go, so near it is said.
  var kept = data.keptFiles;
  if (kept) {
    body.appendChild(fact(t("ui.next.boxset.diag.kept"), (kept.usedBytes < 1048576 ? Math.ceil(kept.usedBytes / 1024) + " KB" : megabytes(kept.usedBytes)) + " / " + megabytes(kept.limitBytes)));
    if (kept.over || kept.near) body.appendChild(el("p", "why", t(kept.over ? "ui.next.boxset.diag.keptOver" : "ui.next.boxset.diag.keptNear")));
  }
  (data.agents || []).filter(function (row) { return row.activeTurns || row.queued || row.watchedJobs; }).forEach(function (row) {
    body.appendChild(fact(row.name, t("ui.next.boxset.diag.agent", { turns: row.activeTurns || 0, queued: row.queued || 0, jobs: row.watchedJobs || 0 })));
  });
  var again = el("button", "act", t("ui.next.boxset.diag.again")), heap = el("button", "act", t("ui.next.boxset.diag.heap")), acts = el("div", "acts");
  again.addEventListener("click", function () { boxMore.resources = null; getJson("/api/diagnostics/resources").then(function (got) { boxMore.resources = got; render(); }, failed); });
  heap.addEventListener("click", function () {
    var sure = el("button", "act-danger", t("ui.next.boxset.diag.heapSure"));
    sure.addEventListener("click", function () { sure.disabled = true; postJson("/api/diagnostics/heap-snapshot", {}).then(function (got) { boxMore.snapshot = got.path + " · " + megabytes(got.bytes); render(); }, failed); });
    heap.replaceWith(sure);
  });
  acts.appendChild(again); acts.appendChild(heap); body.appendChild(acts);
  if (boxMore.snapshot) body.appendChild(el("p", "why", boxMore.snapshot));
  return box;
}
`;
