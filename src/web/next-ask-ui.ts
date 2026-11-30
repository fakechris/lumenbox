/**
 * One card for what an agent needs from the person to set something up (INV-2496, INV-2103): secrets and settings it
 * asked for in one AskSecret call, each with a field, and for a secret where it may be used.
 *
 * Conventions it follows, and nothing it invents: a form with one field per thing asked and one Save, as a sign-up or a
 * settings sheet is; a password field for a secret, a plain one for a setting; a select for a choice of two; "Not now"
 * as the secondary button beside Save. Typing in the box below never answers it (INV-2491): a secret is entered here.
 *
 * In the waiting entry (INV-2422) the fields stay visible folded — they are what is being asked — and the entry may then
 * stand taller than other cards, up to half the window, the conversation keeping the other half; more items than fit
 * scroll inside. The steps and links, and what the vault does, are one "Show more" away.
 *
 * Where a secret may be used is the person's choice, preselected from what the agent said it needs it for. Each choice says
 * in one line what it means, and when the agent has nothing that could use it there, the line says so before Save.
 * A setting goes to the agent as written; a secret's value goes to the vault and is never left in the page once sent.
 */
export const NEXT_ASK_CSS = `
.card-ask .ask-items { display: flex; flex-direction: column; gap: 6px; min-height: 0; overflow: auto; flex: 0 1 auto; }
.card-ask .ask-item { display: flex; flex-direction: column; gap: 2px; }
.card-ask .ask-top { display: flex; gap: 8px; align-items: baseline; min-width: 0; }
.card-ask .ask-top code { font-weight: 600; flex: none; }
.card-ask .ask-kind { flex: none; font-size: 12px; opacity: .7; }
.card-ask .ask-what { min-width: 0; flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.card-ask .ask-fields { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; }
.card-ask .ask-fields input { flex: 1 1 200px; min-width: 0; padding-top: 3px; padding-bottom: 3px; }
.card-ask .ask-fields select { flex: none; max-width: 100%; }
.card-ask .ask-fields .act { padding: 2px 10px; }
.card-ask .ask-means { font-size: 12.5px; line-height: 1.35; }
.card-ask .ask-means[data-warn] { color: var(--warn); font-weight: 600; }
.card-ask .ask-item[data-skipped] .ask-top, .card-ask .ask-item[data-skipped] input { opacity: .5; }
.card-ask .ask-how ol { margin: 4px 0; padding-left: 20px; }
.card-ask .ask-how a { overflow-wrap: anywhere; }
.needdock:has(> .card-ask) { max-height: 50vh; }
/* Opened, the whole card scrolls with Save kept in view: the fields keep their height rather than squeezing under the details. */
.needdock[data-open] .card-ask .ask-items { flex: none; overflow: visible; }
/* Settings → Team → Secrets (INV-2496): who holds a secret, where, and its last use wrap inside the panel. */
.setting.secrets > .why { white-space: normal; } .setting .fact.secret-row { align-items: flex-start; }
.setting .fact.secret-row > .act, .setting .fact.secret-row > .act-danger { flex: none; } .setting .fact.secret-row > span { flex: 1; min-width: 0; } .setting .fact.secret-row .why { white-space: normal; overflow-wrap: anywhere; }
`;

export const NEXT_ASK_JS = `
var secretAsks = { inputs: {}, scope: {}, skip: {}, nodes: {} };

/** One card per AskSecret call (its group), in the order they came; an item from before cards had groups is its own card. */
function secretAskCards(agent) {
  var groups = {}, order = [];
  cards.secrets.filter(function (row) { return row.agentId === agent.id; }).forEach(function (row) {
    var key = row.group || row.id;
    if (!groups[key]) { groups[key] = []; order.push(key); }
    groups[key].push(row);
  });
  return order.map(function (key) { return secretAskCard(key, groups[key], agent); });
}

/** One agent's item in one ask: what is typed for one agent never fills another's card. */
function secretAskKey(row) { return row.agentId + "/" + (row.group || "") + "/" + row.id; }

/** Made once per item and kept: a redraw, or another item withdrawn, must not empty a field somebody is typing into. */
function secretAskInput(row) {
  var input = secretAsks.inputs[secretAskKey(row)];
  if (input) return input;
  input = secretAsks.inputs[secretAskKey(row)] = el("input");
  input.type = row.kind === "value" ? "text" : "password"; input.autocomplete = "off"; input.spellcheck = false;
  input.setAttribute("aria-label", row.id);
  if (row.kind === "value" && row.example) input.placeholder = t("ui.next.ask.example", { example: row.example });
  return input;
}

function secretAskScope(row) { return secretAsks.scope[secretAskKey(row)] || (row.use === "sandbox" ? "sandbox" : "host"); }

/** What the chosen place means, or that the agent could not use it there; for a setting nothing. */
function secretAskMeans(row, agent) {
  if (secretAsks.skip[secretAskKey(row)]) return { text: t("ui.next.ask.skipped") };
  if (row.kind === "value") return { text: "" };
  var scope = secretAskScope(row), usable = row.usable || {};
  if (usable[scope] === false) return { text: t("ui.next.ask.unusable." + scope, { name: agent.name }), warn: true };
  return { text: t("ui.next.ask.means." + scope) };
}

function secretAskRow(row, agent, redraw) {
  var line = el("div", "ask-item"), top = el("div", "ask-top"), fields = el("div", "ask-fields");
  line.dataset.ask = row.id;
  top.appendChild(el("code", "", row.id));
  top.appendChild(el("span", "ask-kind", t(row.kind === "value" ? "ui.next.ask.value" : "ui.next.ask.secret")));
  var what = el("span", "ask-what", row.description); what.title = row.description; top.appendChild(what);
  fields.appendChild(secretAskInput(row));
  if (row.kind !== "value") {
    var pick = el("select");
    pick.setAttribute("aria-label", t("ui.next.ask.scope"));
    ["host", "sandbox"].forEach(function (scope) { var option = el("option", "", t("ui.next.ask.scope." + scope)); option.value = scope; pick.appendChild(option); });
    pick.value = secretAskScope(row);
    pick.addEventListener("change", function () { secretAsks.scope[secretAskKey(row)] = pick.value; redraw(); });
    fields.appendChild(pick);
  }
  var skip = el("button", "act");
  skip.addEventListener("click", function () { secretAsks.skip[secretAskKey(row)] = !secretAsks.skip[secretAskKey(row)]; redraw(); });
  fields.appendChild(skip);
  var means = el("div", "why");
  means.classList.add("ask-means");
  line.appendChild(top); line.appendChild(fields); line.appendChild(means);
  line.paint = function () {
    var said = secretAskMeans(row, agent), skipped = !!secretAsks.skip[secretAskKey(row)];
    skip.textContent = t(skipped ? "ui.next.ask.give" : "ui.next.ask.notNow");
    secretAskInput(row).disabled = skipped;
    if (skipped) line.dataset.skipped = "1"; else delete line.dataset.skipped;
    means.textContent = said.text; means.hidden = !said.text;
    if (said.warn) means.dataset.warn = "1"; else delete means.dataset.warn;
  };
  return line;
}

/** How to get it: the agent's steps, and its link with the whole address shown, never words standing in for it. */
function secretAskHow(row) {
  if (!(row.steps && row.steps.length) && !row.link) return null;
  var how = el("div", "ask-how");
  how.appendChild(el("b", "", t("ui.next.ask.steps", { id: row.id })));
  if (row.steps && row.steps.length) { var list = el("ol"); row.steps.forEach(function (step) { list.appendChild(el("li", "", step)); }); how.appendChild(list); }
  if (row.link) {
    var host = ""; try { host = new URL(row.link).host; } catch (error) { host = row.link; }
    var link = el("a", "", t("ui.next.ask.open", { host: host }) + " — " + row.link);
    link.href = row.link; link.target = "_blank"; link.rel = "noopener noreferrer";
    how.appendChild(link);
  }
  return how;
}

function secretAskForget(key, rows) {
  rows.forEach(function (row) { delete secretAsks.inputs[secretAskKey(row)]; delete secretAsks.scope[secretAskKey(row)]; delete secretAsks.skip[secretAskKey(row)]; });
  delete secretAsks.nodes[key];
}

function secretAskCard(key, rows, agent) {
  var ids = rows.map(function (row) { return row.id; }), held = secretAsks.nodes[key];
  if (held && held.dataset.ids === ids.join(",")) return held;
  var box = cardBox("need", t("ui.next.ask.head", { name: agent.name })), list = el("div", "ask-items"), acts = el("div", "acts");
  box.classList.add("card-ask"); box.dataset.held = "ask-" + key; box.dataset.ids = ids.join(",");
  var lines = [], redraw = function () { lines.forEach(function (line) { line.paint(); }); };
  rows.forEach(function (row) { var line = secretAskRow(row, agent, redraw); lines.push(line); list.appendChild(line); });
  box.appendChild(list);
  var more = cardMore(box);
  rows.forEach(function (row) { var how = secretAskHow(row); if (how) more.appendChild(how); });
  if (rows.some(function (row) { return row.kind === "value"; })) more.appendChild(el("div", "why", t("ui.next.ask.settingNote")));
  if (rows.some(function (row) { return row.kind !== "value"; })) more.appendChild(el("div", "why", t("ui.next.ask.vaultNote", { name: agent.name })));
  var save = el("button", "act-primary", t("ui.next.ask.save")), later = el("button", "act", t("ui.next.ask.notNowAll"));
  save.addEventListener("click", function () {
    var answers = [], skip = [], missing = null;
    rows.forEach(function (row) {
      if (secretAsks.skip[secretAskKey(row)]) { skip.push(row.id); return; }
      var input = secretAskInput(row);
      if (!input.value) { missing = missing || input; return; }
      var answer = { id: row.id, value: input.value };
      if (row.kind !== "value") answer.scope = secretAskScope(row);
      answers.push(answer);
    });
    if (missing) { missing.focus(); toast(t("ui.next.ask.empty")); return; }
    rows.forEach(function (row) { secretAskInput(row).value = ""; }); // never left on the page once it is on its way
    postJson("/api/secrets/requests/answer", { answers: answers, skip: skip }).then(function () {
      secretAskForget(key, rows); toast(t(answers.length ? "ui.next.ask.saved" : "ui.next.ask.putOff")); loadCards();
    }, failed);
  });
  later.addEventListener("click", function () {
    rows.forEach(function (row) { secretAskInput(row).value = ""; });
    postJson("/api/secrets/requests/answer", { answers: [], skip: ids }).then(function () { secretAskForget(key, rows); toast(t("ui.next.ask.putOff")); loadCards(); }, failed);
  });
  acts.appendChild(save); acts.appendChild(later); box.appendChild(acts);
  redraw();
  secretAsks.nodes[key] = box;
  return box;
}
`;
