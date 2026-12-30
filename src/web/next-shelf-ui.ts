/**
 * Making an agent on the rebuilt page (INV-2370): three ways, said first — a blank agent, one from
 * a template, or a template file somebody sent — and then the one chosen.
 *
 * One word for what an agent is made from: a template. A template makes one agent; a team template
 * makes several, which are then an ordinary team. Where a template comes from (built in, or made
 * from one of the person's own agents) is a line on its row, not another name for it. Each row says
 * what pressing it brings — its skills, its routines, what it needs connected, or who is on the team
 * — and a template file is read and shown before anything is made from it.
 *
 * After a create that lacks a connector the panel stays and says so (INV-2397): which connector is
 * missing, which routines do not run until it is connected, and the way to where it is connected.
 */
export const NEXT_SHELF_JS = `
var shelf = { data: null, error: "", find: "", domain: "recommended", shared: null, incoming: null, importName: null, importError: "", reading: false, made: null };

/**
 * Every template on offer as one list of rows: what it is called, one line about it, what it holds, and what a
 * press sends. The person's own templates come first; a name is not said twice when the title repeats it.
 */
function templateRows(data) {
  var rows = [], said = function (name, text) { return text && text !== name ? text : ""; };
  (data.mine || []).forEach(function (row) {
    rows.push({ kind: "agent", own: { agent: row.agentName, version: row.version }, name: row.name, title: "", note: said(row.name, row.description), holds: null, domain: "",
      send: { agentId: row.agentId, version: row.version } });
  });
  // Built in: the ones written for this app first, then the template files beside them.
  (data.catalog || []).forEach(function (row) {
    var team = row.kind === "crew";
    rows.push({ kind: team ? "team" : "agent", name: row.name, title: said(row.name, row.title), note: said(row.name, row.summary), domain: row.domain || "",
      holds: team ? { needs: row.needs || [] } : { skills: (row.skills || []).length, routines: 0, needs: [] }, team: team ? row.team || [] : null, send: { catalogSlug: row.slug } });
  });
  (data.marketplace || []).forEach(function (row) {
    rows.push({ kind: "agent", name: row.name, title: "", note: said(row.name, row.description) || said(row.name, row.title), domain: row.domain || "",
      holds: { skills: (row.skills || []).length, routines: (row.routines || []).length, needs: row.connectors || [] }, send: { templateSlug: row.slug } });
  });
  return rows;
}

/** The rows of one field of work that hold what is being looked for, in a name, a title, a note or a team member. */
function templatesFound(rows, wanted, domain) {
  wanted = String(wanted || "").trim().toLowerCase();
  return rows.filter(function (row) {
    if (domain === "recommended") {
      if (!wanted && !row.own && !["researcher", "meeting-follow-up", "daily-brief"].includes(row.send.templateSlug)) return false;
    } else if (domain && row.domain !== domain) return false;
    var text = [row.name, row.title, row.note].concat((row.team || []).map(function (one) { return one.name + " " + one.title; })).join(" ").toLowerCase();
    return !wanted || text.indexOf(wanted) >= 0;
  });
}

/** The fields of work the rows name, in the order they first appear: what the list can be narrowed to. */
function templateDomains(rows) {
  var seen = [];
  rows.forEach(function (row) { if (row.domain && seen.indexOf(row.domain) < 0) seen.push(row.domain); });
  return seen;
}

/** What a press on the row brings, as one line: who is on the team and what they need connected, or the skills, routines and connections of one agent. */
function templateHolds(row) {
  if (row.own) return t("ui.next.new.yours", { agent: row.own.agent, version: row.own.version });
  var parts = (row.team || []).map(function (one) { return one.title ? one.name + "（" + one.title + "）" : one.name; }), holds = row.holds || {};
  if (holds.skills) parts.push(t("ui.next.new.skills", { n: holds.skills }));
  if (holds.routines) parts.push(t("ui.next.new.routines", { n: holds.routines }));
  if ((holds.needs || []).length) parts.push(t("ui.next.new.needs", { list: holds.needs.join(", ") }));
  return parts.join(" · ");
}

/**
 * What is missing after a create, one entry for each agent that lacks a connector: its name, the line naming the
 * connector, and the line naming the routines that do not run without it. Empty when nothing is missing.
 */
function waitingNotes(waiting) {
  return (waiting || []).filter(function (row) { return (row.connectors || []).length > 0; }).map(function (row) {
    var routines = row.routines || [];
    return { agent: row.name, lacks: t(row.connectors.length > 1 ? "ui.next.new.lacksN" : "ui.next.new.lacks", { list: row.connectors.join(", ") }),
      idle: routines.length ? t("ui.next.new.idle", { list: routines.join(", ") }) : "" };
  });
}

/** After a create: the conversation with the first agent made, unless a connector is missing — then the panel stays and says what waits. */
function shelfMade(created, waiting) {
  var first = (created || [])[0], notes = waitingNotes(waiting);
  toast(t("ui.next.shelf.made", { names: (created || []).map(function (row) { return row.name; }).join(", ") }));
  if (!notes.length) { closeMember(); refresh().then(function () { if (first) openChat(first.id); }); return; }
  shelf.made = { first: first ? first.id : "", names: (created || []).map(function (row) { return row.name; }).join(", "), notes: notes };
  renderMember(); refresh();
}

/** What a create left waiting, said in the panel: each agent, the connector it lacks, the routines that do not run yet, and the way to Settings. */
function madeNotice() {
  var made = shelf.made, box = el("div", "setting"), card = el("div", "needbox"), acts = el("div", "acts");
  var connect = el("button", "act-primary", t("ui.next.new.connect")), open = el("button", "act", t("ui.next.new.openChat"));
  box.id = "made-notice";
  card.appendChild(el("div", "card-head", t("ui.next.shelf.made", { names: made.names })));
  made.notes.forEach(function (note) {
    var one = el("div", "parts");
    one.appendChild(el("b", "", note.agent)); one.appendChild(el("div", "", note.lacks));
    if (note.idle) one.appendChild(el("div", "", note.idle));
    card.appendChild(one);
  });
  var mayConnect = settingsPanes().indexOf("doors") >= 0;
  var inAdmin = typeof inOrganisationApp === "function" && inOrganisationApp();
  if (inAdmin) connect.textContent = t("ui.org.console.open");
  card.appendChild(el("div", "why", inAdmin ? t("ui.next.apps.title") : t(mayConnect ? "ui.next.new.connectWhere" : "ui.next.new.connectAdmin")));
  var leave = function (then) { return function () { shelf.made = null; closeMember(); then(); }; };
  connect.addEventListener("click", leave(function () {
    if (inAdmin) location.assign("/admin?lang={{@locale}}#apps");
    else openSettingsPane("doors");
  }));
  open.addEventListener("click", leave(function () { if (made.first) openChat(made.first); }));
  if (mayConnect) acts.appendChild(connect);
  acts.appendChild(open); card.appendChild(acts); box.appendChild(card);
  return box;
}

/**
 * Arriving from a share page ("/?import=<id>"): the template is fetched for the person to read, and
 * nothing is added until they press Import themselves.
 */
function landSharedTemplate() {
  var shareId = new URLSearchParams(location.search).get("import");
  if (!shareId) return;
  history.replaceState(null, "", location.pathname);
  getJson("/api/templates/preview?shareId=" + encodeURIComponent(shareId)).then(function (got) {
    shelf.shared = { shareId: shareId, name: got.name || "", document: got.document || "", by: got.ownerName || "", about: got.description || "" };
    shelf.importName = null;
    openMember("");
  }, failed);
}

/** The three ways to make an agent, each with what it is: the first thing the plus shows. */
function newAgentChoices() {
  var box = el("div", "ways");
  var way = function (name, title, why) {
    var press = el("button", "way");
    press.dataset.way = name;
    press.appendChild(el("b", "", title)); press.appendChild(el("span", "why", why));
    press.addEventListener("click", function () { member.way = name; renderMember(); });
    box.appendChild(press);
  };
  way("blank", t("ui.next.new.blank"), t("ui.next.new.blankWhy"));
  way("template", t("ui.next.new.template"), t("ui.next.new.templateWhy"));
  way("import", t("ui.next.new.import"), t("ui.next.new.importWhy"));
  return box;
}

/** Back to the three ways, from any one of them. */
function newAgentBack() {
  var back = el("button", "way-back", t("ui.next.new.back"));
  back.addEventListener("click", function () { member.way = ""; readDrop(slotIn(shelf, "incomingRead")); shelf.reading = false; shelf.incoming = null; shelf.importError = ""; renderMember(); });
  return back;
}

/** The templates to pick from: found by a word, narrowed by field of work, each row saying what it brings. */
function templateList() {
  var box = el("div", "setting"), list = el("div", "shelf");
  if (shelf.error) { box.appendChild(el("p", "why", shelf.error)); return box; }
  if (shelf.data === null) {
    box.appendChild(el("p", "why", t("ui.next.auto.reading")));
    getJson("/api/templates/shelf").then(function (got) { shelf.data = got; }, function (error) { shelf.data = {}; shelf.error = error.message; })
      .then(function () { if (member.creating && member.way === "template" && !$("member").hidden) renderMember(); });
    return box;
  }
  var find = el("input"), rows = templateRows(shelf.data), chips = el("div", "chips"), domains = templateDomains(rows);
  find.id = "template-find"; find.placeholder = t("ui.next.shelf.find"); find.value = shelf.find;
  var draw = function () {
    list.replaceChildren();
    templatesFound(rows, shelf.find, shelf.domain).forEach(function (row) {
      var line = el("div", "template"), text = el("div", "about"), head = el("div", "head"), holds = templateHolds(row);
      var use = el("button", "act", row.team ? t("ui.next.new.createN", { n: row.team.length }) : t("ui.next.member.create"));
      head.appendChild(el("b", "", row.name));
      if (row.title) head.appendChild(el("span", "why", row.title));
      if (row.team) head.appendChild(el("span", "chip", t("ui.next.new.team")));
      text.appendChild(head);
      if (row.note) text.appendChild(el("div", "", clip(row.note, 140)));
      if (holds) text.appendChild(el("div", "why", holds));
      use.dataset.creates = "1"; use.disabled = !memberTargetReady();
      use.addEventListener("click", function () {
        use.disabled = true;
        postJson("/api/templates/stamp", Object.assign({ boxId: member.boxId }, row.send)).then(function (got) { shelfMade(got.created, got.waiting); }, function (error) {
          use.disabled = false; failed(error);
        });
      });
      line.appendChild(text); line.appendChild(use); list.appendChild(line);
    });
    if (!list.childNodes.length) list.appendChild(el("p", "why", t("ui.next.shelf.none")));
  };
  var chip = function (domain, label) {
    var press = el("button", shelf.domain === domain ? "chip on" : "chip", label);
    press.addEventListener("click", function () { shelf.domain = domain; renderMember(); });
    chips.appendChild(press);
  };
  find.addEventListener("input", function () { shelf.find = find.value; draw(); });
  box.appendChild(find);
  if (domains.length > 1) {
    chip("recommended", t("ui.next.new.recommended"));
    chip("", t("ui.next.new.all"));
    domains.forEach(function (domain) { chip(domain, t(MSG["ui.next.new.domain." + domain] ? "ui.next.new.domain." + domain : "ui.next.new.domain.other")); });
    box.appendChild(chips);
  }
  draw(); box.appendChild(list);
  return box;
}

/** A template file as the request that reads it: a zip goes as base64, anything else as its text. Refused by kind and by size before it is sent. */
function templateFileBody(name, size, text, base64) {
  var lower = String(name || "").toLowerCase(), zip = /\\.zip$/.test(lower);
  if (!zip && !/\\.json$/.test(lower)) return { problem: t("ui.next.new.wrongKind") };
  if (size > 700 * 1024) return { problem: t("ui.next.new.tooBig") };
  return zip ? { archive: base64 } : { template: text };
}

function previewOf(body) { return postJson("/api/templates/preview", body, undefined, { keepEdits: true }); }
/**
 * Shows what the chosen file or pasted text holds; nothing is made until Import is pressed. The request is everything
 * from the choice on (reading the file included), so the choice made last is the one shown whichever file was read first.
 */
function readIncoming(request) {
  shelf.reading = true; shelf.importName = null; shelf.importError = ""; renderMember();
  // What is shown and imported is the file chosen last (page-read.ts): an earlier file's preview arriving late is dropped.
  askLatest(slotIn(shelf, "incomingRead"), "preview", request,
    function (got) { shelf.incoming = got; }, function (error) { shelf.incoming = null; shelf.importError = error.message; })
    .then(function (outcome) { if (outcome === "old") return; shelf.reading = false; if (member.creating && member.way === "import") renderMember(); });
}

/** A template somebody sent: the file or its text, then what it holds, then Import. A shared link lands here already read. */
function importBlock() {
  var box = el("div", "setting"), shared = shelf.shared, got = shelf.incoming;
  if (shared || got) {
    var card = el("div", "needbox"), go = el("button", "act-primary", t("ui.next.new.importGo")), no = el("button", "act", t("ui.next.auto.cancel")), acts = el("div", "acts");
    var name = shared ? shared.name : got.name, about = shared ? shared.about : got.description;
    card.appendChild(el("div", "card-head", shared ? t("ui.next.shelf.shared", { name: name, by: shared.by || t("ui.next.shelf.someone") }) : name));
    if (shelf.importName === null) shelf.importName = name || "";
    var nameField = el("label", "", t("ui.page.name")), nameInput = el("input");
    nameInput.id = "template-import-name"; nameInput.required = true; nameInput.value = shelf.importName;
    nameInput.addEventListener("input", function () { shelf.importName = nameInput.value; });
    nameField.appendChild(nameInput); card.appendChild(nameField);
    if (about) card.appendChild(el("div", "", clip(about, 240)));
    if (got) {
      var holds = templateHolds({ holds: { skills: (got.skills || []).length, routines: (got.routines || []).length, needs: got.connectors || [] } });
      if (holds) card.appendChild(el("div", "why", holds));
    }
    go.dataset.creates = "1"; go.disabled = !memberTargetReady();
    go.addEventListener("click", function () {
      var importName = nameInput.value.trim();
      if (importName === "") {
        shelf.importName = ""; nameInput.value = ""; nameInput.reportValidity(); return;
      }
      shelf.importName = importName; nameInput.value = importName;
      go.disabled = true;
      var body = Object.assign({ template: shared ? shared.document : got.document, boxId: member.boxId, name: importName }, shared ? { shareId: shared.shareId } : {});
      postJson("/api/templates/import", body).then(function (made) {
        shelf.shared = null; shelf.incoming = null; shelf.importName = null;
        shelfMade([{ id: made.id, name: made.name }], made.waiting);
      }, function (error) { go.disabled = false; failed(error); });
    });
    no.addEventListener("click", function () { readDrop(slotIn(shelf, "incomingRead")); shelf.reading = false; shelf.shared = null; shelf.incoming = null; shelf.importName = null; renderMember(); });
    acts.appendChild(go); acts.appendChild(no); card.appendChild(acts); box.appendChild(card);
    return box;
  }
  var file = el("input"), text = el("textarea"), read = el("button", "act-primary", t("ui.next.new.read"));
  file.type = "file"; file.accept = ".json,.zip,application/json,application/zip"; file.id = "template-file";
  text.rows = 5; text.placeholder = t("ui.next.new.paste"); text.id = "template-text";
  file.addEventListener("change", function () {
    var chosen = file.files[0], reader = new FileReader();
    if (!chosen) return;
    readIncoming(new Promise(function (ready, refuse) {
      reader.onload = function () {
        var bytes = new Uint8Array(reader.result), binary = "", decoded = "";
        for (var i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
        try { decoded = new TextDecoder().decode(bytes); } catch (error) { decoded = ""; }
        var body = templateFileBody(chosen.name, chosen.size, decoded, btoa(binary));
        if (body.problem) refuse(new Error(body.problem)); else ready(body);
      };
      reader.onerror = function () { refuse(reader.error || new Error(chosen.name)); };
      reader.readAsArrayBuffer(chosen);
    }).then(previewOf));
  });
  read.disabled = shelf.reading;
  read.addEventListener("click", function () { if (!text.value.trim()) { text.focus(); return; } readIncoming(previewOf({ template: text.value })); });
  box.appendChild(el("p", "why", t("ui.next.new.choose")));
  [file, text, read].forEach(function (node) { box.appendChild(node); });
  if (shelf.reading) box.appendChild(el("p", "why", t("ui.next.auto.reading")));
  if (shelf.importError) box.appendChild(el("p", "needbox", shelf.importError));
  return box;
}
`;
