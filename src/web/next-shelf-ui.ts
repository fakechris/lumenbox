/**
 * Making an agent on the rebuilt page (INV-2370): three ways, said first — a blank agent, one from
 * a template, or a template file somebody sent — and then the one chosen.
 *
 * One word for what an agent is made from: a template. A template makes one agent; a team template
 * makes several, which are then an ordinary team. Where a template comes from (built in, or made
 * from one of the person's own agents) is a line on its row, not another name for it. Each row says
 * what pressing it brings — its skills, its routines, what it needs connected, or who is on the team
 * — and a template file is read and shown before anything is made from it.
 */
export const NEXT_SHELF_JS = `
var shelf = { data: null, error: "", find: "", domain: "", shared: null, incoming: null, importError: "", reading: false };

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
      holds: team ? null : { skills: (row.skills || []).length, routines: 0, needs: [] }, team: team ? row.team || [] : null, send: { catalogSlug: row.slug } });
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
    if (domain && row.domain !== domain) return false;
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

/** What a press on the row brings, as one line: who is on the team, or the skills, routines and connections of one agent. */
function templateHolds(row) {
  if (row.team) return row.team.map(function (one) { return one.title ? one.name + "（" + one.title + "）" : one.name; }).join(" · ");
  if (row.own) return t("ui.next.new.yours", { agent: row.own.agent, version: row.own.version });
  var parts = [], holds = row.holds || {};
  if (holds.skills) parts.push(t("ui.next.new.skills", { n: holds.skills }));
  if (holds.routines) parts.push(t("ui.next.new.routines", { n: holds.routines }));
  if ((holds.needs || []).length) parts.push(t("ui.next.new.needs", { list: holds.needs.join(", ") }));
  return parts.join(" · ");
}

function shelfMade(created) {
  var first = (created || [])[0];
  toast(t("ui.next.shelf.made", { names: (created || []).map(function (row) { return row.name; }).join(", ") }));
  closeMember();
  refresh().then(function () { if (first) openChat(first.id); });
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
  back.addEventListener("click", function () { member.way = ""; shelf.incoming = null; shelf.importError = ""; renderMember(); });
  return back;
}

/** The templates to pick from: found by a word, narrowed by field of work, each row saying what it brings. */
function templateList() {
  var box = el("div", "setting"), list = el("div", "shelf");
  box.appendChild(memberBoxField());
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
      use.disabled = !member.boxId;
      use.addEventListener("click", function () {
        use.disabled = true;
        postJson("/api/templates/stamp", Object.assign({ boxId: member.boxId }, row.send)).then(function (got) { shelfMade(got.created); }, function (error) {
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

/** Reads what was chosen or pasted and shows what it holds; nothing is made until Import is pressed. */
function readIncoming(body) {
  shelf.reading = true; shelf.importError = ""; renderMember();
  postJson("/api/templates/preview", body).then(function (got) { shelf.incoming = got; }, function (error) { shelf.incoming = null; shelf.importError = error.message; })
    .then(function () { shelf.reading = false; if (member.creating && member.way === "import") renderMember(); });
}

/** A template somebody sent: the file or its text, then what it holds, then Import. A shared link lands here already read. */
function importBlock() {
  var box = el("div", "setting"), shared = shelf.shared, got = shelf.incoming;
  box.appendChild(memberBoxField());
  if (shared || got) {
    var card = el("div", "needbox"), go = el("button", "act-primary", t("ui.next.new.importGo")), no = el("button", "act", t("ui.next.auto.cancel")), acts = el("div", "acts");
    var name = shared ? shared.name : got.name, about = shared ? shared.about : got.description;
    card.appendChild(el("div", "card-head", shared ? t("ui.next.shelf.shared", { name: name, by: shared.by || t("ui.next.shelf.someone") }) : name));
    if (about) card.appendChild(el("div", "", clip(about, 240)));
    if (got) {
      var holds = templateHolds({ holds: { skills: (got.skills || []).length, routines: (got.routines || []).length, needs: got.connectors || [] } });
      if (holds) card.appendChild(el("div", "why", holds));
    }
    go.disabled = !member.boxId;
    go.addEventListener("click", function () {
      go.disabled = true;
      var body = Object.assign({ template: shared ? shared.document : got.document, boxId: member.boxId }, shared ? { shareId: shared.shareId } : {}, shared && shared.name ? { name: shared.name } : {});
      postJson("/api/templates/import", body).then(function (made) { shelf.shared = null; shelf.incoming = null; shelfMade([{ id: made.id, name: made.name }]); }, function (error) { go.disabled = false; failed(error); });
    });
    no.addEventListener("click", function () { shelf.shared = null; shelf.incoming = null; renderMember(); });
    acts.appendChild(go); acts.appendChild(no); card.appendChild(acts); box.appendChild(card);
    return box;
  }
  var file = el("input"), text = el("textarea"), read = el("button", "act-primary", t("ui.next.new.read"));
  file.type = "file"; file.accept = ".json,.zip,application/json,application/zip"; file.id = "template-file";
  text.rows = 5; text.placeholder = t("ui.next.new.paste"); text.id = "template-text";
  file.addEventListener("change", function () {
    var chosen = file.files[0], reader = new FileReader();
    if (!chosen) return;
    reader.onload = function () {
      var bytes = new Uint8Array(reader.result), binary = "", decoded = "";
      for (var i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
      try { decoded = new TextDecoder().decode(bytes); } catch (error) { decoded = ""; }
      var body = templateFileBody(chosen.name, chosen.size, decoded, btoa(binary));
      if (body.problem) { shelf.importError = body.problem; renderMember(); return; }
      readIncoming(body);
    };
    reader.readAsArrayBuffer(chosen);
  });
  read.disabled = shelf.reading;
  read.addEventListener("click", function () { if (!text.value.trim()) { text.focus(); return; } readIncoming({ template: text.value }); });
  box.appendChild(el("p", "why", t("ui.next.new.choose")));
  [file, text, read].forEach(function (node) { box.appendChild(node); });
  if (shelf.reading) box.appendChild(el("p", "why", t("ui.next.auto.reading")));
  if (shelf.importError) box.appendChild(el("p", "needbox", shelf.importError));
  return box;
}
`;
