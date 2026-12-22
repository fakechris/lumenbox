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
 * A setting goes to the agent as written; a secret goes to the vault. Values clear while sending and return only if the answer fails.
 */
export const NEXT_ASK_CSS = `
.card-ask .ask-items { display: flex; flex-direction: column; gap: 6px; min-height: 0; overflow: auto; flex: 0 1 auto; }
.card-ask .ask-item { display: flex; flex-direction: column; gap: 2px; }
/* Scrolled, an item's name stays above its fields until the item itself has gone by (INV-2499): no field is seen without it. */
.card-ask .ask-top { display: flex; gap: 8px; align-items: baseline; min-width: 0; position: sticky; top: 0; z-index: 1; background: var(--surface); }
.card-need.card-ask .ask-top { background: linear-gradient(var(--warn-soft), var(--warn-soft)), var(--surface); }
.need-focus-body .card-ask .ask-top { background: var(--surface); }
/* What is still below what can be seen: said where the scrolling hides it, and pressed, brought into view. */
.card-ask .ask-below { position: sticky; bottom: 0; z-index: 1; align-self: stretch; border: 0; border-radius: 8px; padding: 4px 10px; font: inherit; font-size: 12.5px; font-weight: 600;
  color: var(--warn); background: var(--surface); box-shadow: 0 -10px 12px -4px var(--surface); cursor: pointer; text-align: center; }
.card-ask .ask-top code { font-weight: 600; flex: none; }
.card-ask .ask-kind { flex: none; font-size: 12px; opacity: .7; }
.card-ask .ask-what { min-width: 0; flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.card-ask .ask-fields { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; }
.card-ask .ask-fields input { flex: 1 1 200px; min-width: 0; padding-top: 3px; padding-bottom: 3px; }
.card-ask .ask-fields select { flex: none; max-width: 100%; }
.card-ask .ask-fields .act { padding: 2px 10px; }
.card-ask .ask-means { white-space: normal; font-size: 12.5px; line-height: 1.35; }
.card-ask .ask-means[data-warn] { color: var(--warn); font-weight: 600; }
.card-ask .ask-status[data-error] { color: var(--warn); font-weight: 600; }
.card-ask .ask-item[data-skipped] .ask-top, .card-ask .ask-item[data-skipped] input { opacity: .5; }
.card-ask .ask-how ol { margin: 4px 0; padding-left: 20px; }
.card-ask .ask-how a { overflow-wrap: anywhere; }
.needdock:has(> .card-ask) { max-height: 50vh; }
/* In the focus dialog the dialog scrolls, not the list: the names stay up against the dialog's edge. */
.need-focus-body .card-ask .ask-items { overflow: visible; }
/* Opened, the whole card scrolls with Save kept in view: the fields keep their height rather than squeezing under the details. */
.needdock[data-open] .card-ask .ask-items { flex: none; overflow: visible; }
/* Settings → Team → Secrets (INV-2496): who holds a secret, where, and its last use wrap inside the panel. */
.setting.secrets > .why { white-space: normal; } .setting .fact.secret-row { align-items: flex-start; }
.setting .fact.secret-row > .act, .setting .fact.secret-row > .act-danger { flex: none; } .setting .fact.secret-row > span { flex: 1; min-width: 0; } .setting .fact.secret-row .why { white-space: normal; overflow-wrap: anywhere; }
`;

export const NEXT_ASK_JS = `
var secretAsks = { inputs: {}, aliases: {}, scope: {}, skip: {}, nodes: {}, completed: {}, saving: {}, errors: {}, statuses: {}, buttons: {}, redraw: {}, preserved: [] };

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
function secretAskKey(row) { return row.agentId + "/" + (row.group || row.at || "") + "/" + row.id; }
function secretAskCardKey(row) { return row.group || row.id; }
function secretAskWasCompleted(row) { return !!secretAsks.completed[secretAskKey(row)]; }
function secretAskClearCompleted() { secretAsks.completed = {}; }

function secretAskUpdateStatus(key) {
  var status = secretAsks.statuses[key], busy = !!secretAsks.saving[key];
  (secretAsks.buttons[key] || []).forEach(function (button) { button.disabled = busy; });
  if (!status) return;
  var text = busy ? t("ui.next.ask.saving") : secretAsks.errors[key] ? secretAsks.errors[key] : secretListError ? t("ui.next.ask.refreshFailed") : "";
  status.textContent = text; status.hidden = !text;
  if (secretAsks.errors[key] || secretListError) status.dataset.error = "1"; else delete status.dataset.error;
}

function secretAskRefreshStatus() { Object.keys(secretAsks.statuses).forEach(secretAskUpdateStatus); }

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
  skip.addEventListener("click", function () { if (secretAsks.saving[secretAskCardKey(row)]) return; secretAsks.skip[secretAskKey(row)] = !secretAsks.skip[secretAskKey(row)]; redraw(); });
  fields.appendChild(skip);
  var means = el("div", "why");
  means.classList.add("ask-means");
  line.appendChild(top); line.appendChild(fields); line.appendChild(means);
  line.paint = function () {
    var said = secretAskMeans(row, agent), skipped = !!secretAsks.skip[secretAskKey(row)];
    skip.textContent = t(skipped ? "ui.next.ask.give" : "ui.next.ask.notNow");
    var busy = !!secretAsks.saving[secretAskCardKey(row)];
    secretAskInput(row).disabled = skipped || busy;
    if (typeof pick !== "undefined") pick.disabled = busy;
    skip.disabled = busy;
    if (skipped) line.dataset.skipped = "1"; else delete line.dataset.skipped;
    var alias = !skipped && secretAsks.aliases[secretAskKey(row)];
    means.textContent = (alias ? t("ui.next.ask.alias", { id: alias }) + " " : "") + said.text; means.hidden = !means.textContent;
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

function secretAskCleanupCard(key) {
  delete secretAsks.nodes[key];
  if (cards.secrets.some(function (row) { return secretAskCardKey(row) === key; })) { secretAskUpdateStatus(key); return; }
  delete secretAsks.statuses[key]; delete secretAsks.buttons[key]; delete secretAsks.redraw[key]; delete secretAsks.saving[key]; delete secretAsks.errors[key];
}

function secretAskClearRows(rows) {
  rows.forEach(function (row) {
    var item = secretAskKey(row), input = secretAsks.inputs[item];
    secretAsks.completed[item] = true;
    if (input) input.value = "";
    delete secretAsks.aliases[item]; delete secretAsks.inputs[item]; delete secretAsks.scope[item]; delete secretAsks.skip[item];
  });
}

function secretAskForget(key, rows) {
  secretAskClearRows(rows);
  // Answered here: off the cards, and its wait never comes back with a read (page-store.ts).
  storeSecretsAnswered(store, function (row) { return rows.some(function (done) { return secretAskKey(done) === secretAskKey(row); }); });
  secretAskCleanupCard(key);
  if (next.view === "chat") render();
}

function secretAskForgetGone(previous, current) {
  previous.forEach(function (row) {
    if (current.some(function (pending) { return secretAskKey(pending) === secretAskKey(row); })) return;
    secretAskClearRows([row]); secretAskCleanupCard(secretAskCardKey(row));
  });
  secretAsks.preserved.forEach(function (batch) {
    batch.values.forEach(function (item) {
      var pending = current.find(function (row) { return secretAskKey(row) === secretAskKey(item.row); });
      if (pending) secretAskInput(pending).value = item.value;
      else secretAskClearRows([item.row]);
    });
    delete secretAsks.saving[batch.key];
  });
  secretAsks.preserved = [];
}

function secretAskDiscardPreserved() {
  secretAsks.preserved.forEach(function (batch) { delete secretAsks.saving[batch.key]; });
  secretAsks.preserved = [];
}

function secretAskSend(key, rows, body, values, saved) {
  if (secretAsks.saving[key]) return;
  secretAsks.saving[key] = true; delete secretAsks.errors[key];
  values.forEach(function (item) { secretAskInput(item.row).value = ""; });
  if (secretAsks.redraw[key]) secretAsks.redraw[key]();
  secretAskUpdateStatus(key);
  postJson("/api/secrets/requests/answer", body).then(function () {
    secretAskForget(key, rows); toast(t(saved ? "ui.next.ask.saved" : "ui.next.ask.putOff")); loadCards(true);
  }, function (error) {
    var data = error && error.data || {};
    if (error && error.status === 409 && (!data.code || data.code === "request-changed")) {
      toast(t("ui.next.ask.requestChanged"));
      if (!secretAsks.saving[key]) return;
      secretAsks.preserved.push({ key: key, values: values.filter(function (item) { return item.value !== ""; }) });
      loadCards(true);
      return;
    }
    if (!secretAsks.saving[key]) return;
    delete secretAsks.saving[key];
    secretAsks.errors[key] = data.code === "security-secret-denied" ? t("ui.next.ask.denied") : t("ui.next.ask.answerFailed");
    if (data.code === "secret-name-conflict" && data.saveAs) {
      rows.forEach(function (row) {
        if (row.id === data.id && cards.secrets.some(function (pending) { return secretAskKey(pending) === secretAskKey(row); })) {
          secretAsks.aliases[secretAskKey(row)] = data.saveAs;
          secretAsks.errors[key] = t("ui.next.ask.conflict");
        }
      });
    }
    values.forEach(function (item) {
      if (cards.secrets.some(function (row) { return secretAskKey(row) === secretAskKey(item.row); })) secretAskInput(item.row).value = item.value;
    });
    if (secretAsks.redraw[key]) secretAsks.redraw[key]();
    secretAskRefreshStatus(); if (data.code !== "secret-name-conflict") loadCards(true);
  });
}

/**
 * How many items of a card are below what the person can see of it (INV-2499): an item counts when its fields end past the
 * nearest edge that cuts the card off — the list's own, the dialog's or the window's. Several scroll it depending on where it
 * is shown, so each edge is read rather than one assumed.
 */
function secretAskBelow(box) {
  var list = box.querySelector(".ask-items"), hint = box.querySelector(".ask-below");
  if (!list || !list.getBoundingClientRect) return 0;
  var edge = typeof window !== "undefined" && window.innerHeight ? window.innerHeight : Infinity;
  for (var at = list; at && at.getBoundingClientRect; at = at.parentElement) {
    var style = typeof getComputedStyle === "function" ? getComputedStyle(at) : null;
    if (style && /auto|scroll|hidden/.test(style.overflowY)) edge = Math.min(edge, at.getBoundingClientRect().bottom);
  }
  if (hint && !hint.hidden) edge = Math.min(edge, hint.getBoundingClientRect().top); // held at that edge, the line covers what is under it
  return Array.prototype.filter.call(list.querySelectorAll(".ask-item .ask-fields"), function (fields) { return fields.getBoundingClientRect().bottom > edge + 1; }).length;
}

function secretAskPaintBelow() {
  Object.keys(secretAsks.nodes).forEach(function (key) {
    var box = secretAsks.nodes[key], hint = box && box.querySelector && box.querySelector(".ask-below");
    if (!hint || !box.isConnected) return;
    hint.hidden = false; // measured as it would stand, so showing it never changes what it counts
    var n = secretAskBelow(box);
    hint.hidden = n === 0;
    if (n) hint.textContent = "↓ " + tCount("ui.next.ask.below", n);
  });
}

/** Read again whenever anything that holds a card scrolls or the window changes: once for the page, for every card. */
function secretAskWatchBelow() {
  if (secretAsks.watching || typeof document === "undefined" || !document.addEventListener) return;
  secretAsks.watching = true;
  document.addEventListener("scroll", secretAskPaintBelow, true);
  if (typeof window !== "undefined" && window.addEventListener) window.addEventListener("resize", secretAskPaintBelow);
}

function secretAskCard(key, rows, agent) {
  var ids = rows.map(function (row) { return row.id; }), held = secretAsks.nodes[key];
  secretAskWatchBelow();
  if (typeof requestAnimationFrame === "function") requestAnimationFrame(secretAskPaintBelow); // once the card stands where it is shown
  if (held && held.dataset.ids === ids.join(",")) { secretAskUpdateStatus(key); return held; }
  var box = cardBox("need", t("ui.next.ask.head", { name: agent.name })), list = el("div", "ask-items"), acts = el("div", "acts");
  box.classList.add("card-ask"); box.dataset.held = "ask-" + key; box.dataset.ids = ids.join(",");
  var lines = [], redraw = function () {
    lines.forEach(function (line) { line.paint(); });
    if (typeof requestAnimationFrame === "function") requestAnimationFrame(secretAskPaintBelow); // a line said or skipped moves the ones below
  };
  rows.forEach(function (row) { var line = secretAskRow(row, agent, redraw); lines.push(line); list.appendChild(line); });
  var below = el("button", "ask-below");
  below.type = "button"; below.hidden = true;
  below.addEventListener("click", function () {
    var edge = below.getBoundingClientRect().top;
    var first = lines.filter(function (line) { return line.querySelector(".ask-fields").getBoundingClientRect().bottom > edge + 1; })[0]; // as secretAskBelow counts
    if (first && first.scrollIntoView) first.scrollIntoView({ block: "center" });
  });
  list.appendChild(below);
  box.appendChild(list);
  var more = cardMore(box);
  rows.forEach(function (row) { var how = secretAskHow(row); if (how) more.appendChild(how); });
  if (rows.some(function (row) { return row.kind === "value"; })) more.appendChild(el("div", "why", t("ui.next.ask.settingNote")));
  if (rows.some(function (row) { return row.kind !== "value"; })) more.appendChild(el("div", "why", t("ui.next.ask.vaultNote", { name: agent.name })));
  var status = el("div", "ask-status"), save = el("button", "act-primary", t("ui.next.ask.save")), later = el("button", "act", t("ui.next.ask.notNowAll"));
  status.setAttribute("role", "status"); status.setAttribute("aria-live", "polite"); status.hidden = true;
  box.appendChild(status); secretAsks.statuses[key] = status; secretAsks.buttons[key] = [save, later]; secretAsks.redraw[key] = redraw;
  save.addEventListener("click", function () {
    if (secretAsks.saving[key]) return;
    var answers = [], skip = [], missing = null;
    rows.forEach(function (row) {
      if (secretAsks.skip[secretAskKey(row)]) { skip.push({ id: row.id, group: row.group }); return; }
      var input = secretAskInput(row);
      if (!input.value) { missing = missing || input; return; }
      var answer = { id: row.id, value: input.value, group: row.group };
      if (row.kind !== "value") answer.scope = secretAskScope(row);
      if (secretAsks.aliases[secretAskKey(row)]) answer.saveAs = secretAsks.aliases[secretAskKey(row)];
      answers.push(answer);
    });
    if (missing) { missing.focus(); toast(t("ui.next.ask.empty")); return; }
    var values = rows.map(function (row) { return { row: row, value: secretAskInput(row).value }; });
    secretAskSend(key, rows, { answers: answers, skip: skip }, values, answers.length > 0);
  });
  later.addEventListener("click", function () {
    if (secretAsks.saving[key]) return;
    var values = rows.map(function (row) { return { row: row, value: secretAskInput(row).value }; });
    secretAskSend(key, rows, { answers: [], skip: rows.map(function (row) { return { id: row.id, group: row.group }; }) }, values, false);
  });
  acts.appendChild(save); acts.appendChild(later); box.appendChild(acts);
  redraw();
  secretAsks.nodes[key] = box;
  secretAskUpdateStatus(key);
  return box;
}

function secretAskRefreshCard() {
  var box = cardBox("need", t("ui.next.ask.refreshTitle")), status = el("div", "ask-status"), retry = el("button", "act", t("ui.next.ask.retry")), acts = el("div", "acts");
  box.classList.add("card-ask"); box.dataset.held = "secret-refresh";
  status.textContent = t("ui.next.ask.refreshFailed"); status.dataset.error = "1"; status.setAttribute("role", "status"); status.setAttribute("aria-live", "polite"); box.appendChild(status);
  retry.addEventListener("click", loadCards); acts.appendChild(retry); box.appendChild(acts);
  return box;
}
`;
