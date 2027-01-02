/**
 * The client API's tokens on the rebuilt page (INV-2316, docs/106 §4.3): minted and revoked through the
 * routes INV-2213 built (`GET|POST /api/client-tokens`, `POST /api/client-tokens/revoke`, client-token-routes.ts),
 * which decide who may do what; the page only asks.
 *
 * - Settings → Mine: a person's own personal tokens, for their scripts — the list, a form (name, scopes,
 *   days, at most a year) and revoking one.
 * - Settings → Team, for an Admin (on an organisation the console's Secrets and tokens, and only there): service tokens for a named integration — read scopes only, and a view
 *   naming which agents and which work it reads and whether conversation text is included (not, unless
 *   ticked) — and every token anybody holds, each revocable.
 *
 * A token's value is in the answer to its mint and nowhere else: it is shown once, above the list, until
 * the person says they have copied it; the list never has it. A mint from a sign-in that is too old is
 * told to sign in again (INV-2318).
 */
export const NEXT_SET_CLIENT_TOKENS_CSS = `
.tok-checks { display: flex; flex-direction: column; gap: 4px; margin: 8px 0; }
.setting .tok-checks label { flex-direction: row; align-items: baseline; gap: 6px; width: auto; }
.setting .tok-checks input[type="checkbox"] { width: auto; }
.tok-options { max-height: 14rem; overflow: auto; padding: var(--set-inset-pad); background: var(--set-surface-inset); border-radius: var(--set-radius-inset); overflow-wrap: anywhere; }
.tok-line { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; padding: 6px 0; border-top: 1px solid var(--border); }
.tok-line .body { flex: 1; min-width: 200px; } [data-tokens] .why { white-space: normal; }
`;

export const NEXT_SET_CLIENT_TOKENS_JS = `
var clientTokens = { list: null, scopes: [], serviceScopes: [], maxDays: 365, failed: "", issued: null, again: "", form: {} };
var CLIENT_TOKEN_FORMS = {
  personal: function () { return { label: "", scopes: ["agents:read", "work:read"], days: 90 }; },
  service: function () { return { label: "", scopes: ["agents:read", "work:read"], days: 90, allAgents: false, agentIds: [], allWork: false, workIds: [], conversationText: false }; },
};
function clientTokenForm(kind) { return clientTokens.form[kind] || (clientTokens.form[kind] = CLIENT_TOKEN_FORMS[kind]()); }

function loadClientTokens() {
  // A list that could not be read says so: never "no token" when it does not know.
  readLatest(slotIn(clientTokens, "slot"), "/api/client-tokens", function (got) {
    clientTokens.list = got.tokens || []; clientTokens.scopes = got.scopes || []; clientTokens.serviceScopes = got.serviceScopes || [];
    clientTokens.maxDays = got.maxDays || 365; clientTokens.failed = "";
  }, function (error) { clientTokens.list = []; clientTokens.failed = error.message || String(error); })
    .then(function () { if (next.view === "settings") render(); });
}

/** A scope's words, or the scope as written when this page has none for it. */
function clientScopeWords(scope) { var words = t("ui.next.apitok.scope." + scope); return words.indexOf("ui.next.apitok") === 0 ? scope : words; }

function clientCheck(words, checked, onChange) {
  var label = el("label"), box = el("input");
  box.type = "checkbox"; box.checked = checked;
  box.addEventListener("change", function () { onChange(box.checked); });
  label.appendChild(box); label.appendChild(document.createTextNode(words));
  return label;
}

/** Ticks for a list held in \`form[key]\`: one per choice, each adding or removing its id. */
function clientChecks(form, key, choices) {
  var box = el("div", "tok-checks");
  choices.forEach(function (choice) {
    box.appendChild(clientCheck(choice.name, form[key].indexOf(choice.id) >= 0, function (on) {
      form[key] = form[key].filter(function (id) { return id !== choice.id; }).concat(on ? [choice.id] : []);
    }));
  });
  return box;
}

/** What a service token's view lets it read, in a line. */
function clientViewWords(view) {
  if (!view) return "";
  var agents = view.allAgents ? t("ui.next.apitok.view.allAgents") : t("ui.next.apitok.view.agents", { n: view.agentIds.length });
  var work = view.allWork ? t("ui.next.apitok.view.allWork") : t("ui.next.apitok.view.work", { n: view.workIds.length });
  return agents + " · " + work + " · " + t(view.conversationText ? "ui.next.apitok.view.withText" : "ui.next.apitok.view.noText");
}

function clientHolder(token) {
  var person = (team.people || []).find(function (one) { return one.id === token.principalId; });
  return person ? person.name : token.principalId;
}

/** A token as listed: its name, kind, scopes and dates — never its value, which the list does not have. */
function clientTokenLine(token, withHolder) {
  var line = el("div", "tok-line"), body = el("div", "body"), revoke = el("button", "act", t("ui.next.apitok.revoke"));
  var expired = Date.parse(token.expiresAt) <= Date.now();
  var head = (token.label || t("ui.next.apitok.unnamed")) + " · " + t("ui.next.apitok.kind." + token.kind) + (withHolder ? " · " + clientHolder(token) : "");
  body.appendChild(el("div", "", head));
  body.appendChild(el("div", "why", token.scopes.map(clientScopeWords).join(t("ui.next.apitok.and"))));
  var dates = [t("ui.next.apitok.created", { when: new Date(token.createdAt).toLocaleDateString() }),
    t(expired ? "ui.next.apitok.expired" : "ui.next.apitok.expires", { when: new Date(token.expiresAt).toLocaleDateString() }),
    token.lastUsedAt ? t("ui.next.mine.lastUsed", { when: new Date(token.lastUsedAt).toLocaleString() }) : t("ui.next.apitok.neverUsed")];
  body.appendChild(el("div", "why", dates.join(" · ")));
  if (token.view) body.appendChild(el("div", "why", clientViewWords(token.view)));
  // Another person's token, or one a whole integration runs on, ends for them: asked for twice, with whose it is.
  if (withHolder) revoke.addEventListener("click", function () {
    var sure = el("button", "act-danger", t("ui.next.apitok.revokeSure", { name: clientHolder(token) }));
    sure.addEventListener("click", end);
    revoke.replaceWith(sure);
  });
  else revoke.addEventListener("click", end);
  function end() {
    postJson("/api/client-tokens/revoke", { id: token.id }).then(function () {
      if (clientTokens.issued && clientTokens.issued.id === token.id) clientTokens.issued = null;
      toast(t("ui.next.apitok.revoked")); loadClientTokens();
    }, failed);
  }
  line.appendChild(body); line.appendChild(revoke);
  return line;
}

/** The value of the token just minted: shown this once, with a copy button, until the person is done with it. */
function clientIssuedBlock(kind) {
  var issued = clientTokens.issued;
  if (!issued || issued.kind !== kind) return null;
  var once = el("div", "needbox"), acts = el("div", "acts"), copy = el("button", "act", t("ui.next.msg.copy")), done = el("button", "act", t("ui.next.apitok.copied"));
  once.setAttribute("role", "status");
  once.appendChild(el("div", "", t("ui.next.mine.once"))); once.appendChild(el("code", "card-code", issued.token));
  copy.addEventListener("click", function () { navigator.clipboard.writeText(issued.token).then(function () { toast(t("ui.next.msg.copied")); }, failed); });
  done.addEventListener("click", function () { clientTokens.issued = null; render(); });
  acts.appendChild(copy); acts.appendChild(done); once.appendChild(acts);
  return once;
}

/** What the form would send, or the words saying why it cannot be sent yet. */
function clientTokenRequest(kind) {
  var form = clientTokenForm(kind), days = Number(form.days);
  if (kind === "service" && !form.label.trim()) return t("ui.next.apitok.needName");
  if (!form.scopes.length) return t("ui.next.apitok.needScope");
  if (!Number.isInteger(days) || days < 1 || days > clientTokens.maxDays) return t("ui.next.apitok.badDays", { max: clientTokens.maxDays });
  var body = { kind: kind, label: form.label.trim(), scopes: form.scopes.slice(), expiresInDays: days };
  if (kind === "service") {
    body.view = { allAgents: form.allAgents, agentIds: form.allAgents ? [] : form.agentIds.slice(), allWork: form.allWork, workIds: form.allWork ? [] : form.workIds.slice(), conversationText: form.conversationText };
  }
  return body;
}

function issueClientToken(kind) {
  var body = clientTokenRequest(kind);
  if (typeof body === "string") { toast(body); return; }
  // One token per press (INV-3853): the second of two would be live and its value never shown.
  var request = sendOnce(clientTokens, "issuing:" + kind, function () { return postJson("/api/client-tokens", body); });
  if (request) request.then(function (got) {
    clientTokens.issued = { kind: kind, id: got.credential.id, token: got.token }; clientTokens.again = "";
    clientTokens.form[kind] = CLIENT_TOKEN_FORMS[kind]();
    loadClientTokens();
  }, function (error) {
    if (error.data && error.data.code === "sign-in-again") { clientTokens.again = error.message; render(); return; }
    failed(error);
  });
}

/** The form's name, scopes and days; a service token's view is added by its own block. */
function clientTokenFields(box, kind, scopes) {
  var form = clientTokenForm(kind), name = el("label", "", t("ui.next.apitok.name." + kind)), label = el("input");
  var days = numberField(t("ui.next.apitok.days", { max: clientTokens.maxDays }), form.days, 1, clientTokens.maxDays);
  label.value = form.label; label.placeholder = t("ui.next.apitok.namePlaceholder." + kind);
  label.addEventListener("input", function () { form.label = label.value; });
  days.input.addEventListener("input", function () { form.days = days.input.value; });
  name.appendChild(label); box.appendChild(name);
  box.appendChild(el("h2", "group", t("ui.next.apitok.scopes")));
  box.appendChild(clientChecks(form, "scopes", scopes.map(function (scope) { return { id: scope, name: clientScopeWords(scope) }; })));
  box.appendChild(days.label);
}

function clientTokenList(box, tokens, withHolder) {
  if (clientTokens.failed) box.appendChild(el("p", "why", t("ui.next.apitok.failed", { error: clientTokens.failed })));
  else if (!tokens.length) box.appendChild(el("p", "empty", t("ui.next.apitok.none")));
  tokens.forEach(function (token) { box.appendChild(clientTokenLine(token, withHolder)); });
}

/** Settings → Mine: the person's own personal tokens. */
function personalTokensBlock() {
  if (clientTokens.list === null) { clientTokens.list = []; loadClientTokens(); }
  var box = el("section", "setting"), head = el("div", "setting-head"), left = el("div", "setting-head-left");
  var own = clientTokens.list.filter(function (token) { return token.mine && token.kind === "personal"; });
  var acts = el("div", "acts"), issue = el("button", "act-primary", t("ui.next.mine.issue"));
  box.setAttribute("data-tokens", "");
  left.appendChild(el("h2", "group", t("ui.next.apitok.personal")));
  if (!clientTokens.failed) left.appendChild(el("span", "chip", t("ui.next.mine.tokenCount", { n: own.length })));
  head.appendChild(left); box.appendChild(head);
  box.appendChild(el("p", "why", t("ui.next.apitok.personalNote")));
  if (clientTokens.again) box.appendChild(signInAgainNotice(clientTokens.again));
  var once = clientIssuedBlock("personal"); if (once) box.appendChild(once);
  clientTokenList(box, own, false);
  clientTokenFields(box, "personal", clientTokens.scopes);
  issue.addEventListener("click", function () { issueClientToken("personal"); });
  acts.appendChild(issue); box.appendChild(acts);
  return box;
}

/** A service token's view: which agents, which top-level work, and whether conversation text. Nothing ticked is nothing seen. */
function serviceViewFields(box) {
  var form = clientTokenForm("service");
  var agents = Object.keys(next.agents).map(function (id) { return { id: id, name: next.agents[id].name || id }; });
  var work = taskRows().filter(function (row) { return !(row.origin && row.origin.parentId); }).slice(0, 50).map(function (row) { return { id: row.id, name: row.title || row.id }; });
  box.appendChild(el("h2", "group", t("ui.next.apitok.view")));
  box.appendChild(el("p", "why", t("ui.next.apitok.viewNote")));
  var all = el("div", "tok-checks");
  all.appendChild(clientCheck(t("ui.next.apitok.view.allAgents"), form.allAgents, function (on) { form.allAgents = on; render(); }));
  box.appendChild(all);
  if (!form.allAgents) box.appendChild(agents.length ? clientChecks(form, "agentIds", agents) : el("p", "empty", t("ui.next.apitok.noAgents")));
  var allWork = el("div", "tok-checks");
  allWork.appendChild(clientCheck(t("ui.next.apitok.view.allWork"), form.allWork, function (on) { form.allWork = on; render(); }));
  box.appendChild(allWork);
  if (!form.allWork) {
    var options = el("details", "fold");
    options.appendChild(el("summary", "", t("ui.next.apitok.pickWork")));
    if (work.length) {
      var choices = clientChecks(form, "workIds", work);
      choices.className += " tok-options";
      options.appendChild(choices);
    }
    box.appendChild(work.length ? options : el("p", "empty", t("ui.next.apitok.noWork")));
  }
  var text = el("div", "tok-checks");
  text.appendChild(clientCheck(t("ui.next.apitok.view.includeText"), form.conversationText, function (on) { form.conversationText = on; }));
  box.appendChild(text);
  var summary = el("p", "guidance");
  function updateSummary() { summary.textContent = t("ui.next.apitok.selected", { view: clientViewWords(form) }); }
  box.addEventListener("change", updateSummary);
  updateSummary(); box.appendChild(summary);
}

/** Settings → Team, for an Admin: service tokens, and every token anybody holds, to revoke. */
function serviceTokensBlock() {
  if (!canOperateInstallation()) return null;
  if (clientTokens.list === null) { clientTokens.list = []; loadClientTokens(); }
  var box = el("section", "setting"), head = el("div", "setting-head"), left = el("div", "setting-head-left"), acts = el("div", "acts"), issue = el("button", "act-primary", t("ui.next.apitok.issueService"));
  box.id = "org-admin-tokens"; box.setAttribute("tabindex", "-1");
  box.setAttribute("data-tokens", "");
  left.appendChild(el("h2", "group", t("ui.next.apitok.service")));
  head.appendChild(left); box.appendChild(head);
  box.appendChild(el("p", "why", t("ui.next.apitok.serviceNote")));
  if (clientTokens.again) box.appendChild(signInAgainNotice(clientTokens.again));
  var once = clientIssuedBlock("service"); if (once) box.appendChild(once);
  clientTokenList(box, clientTokens.list.filter(function (token) { return token.kind === "service" || !token.mine; }), true);
  clientTokenFields(box, "service", clientTokens.serviceScopes);
  serviceViewFields(box);
  issue.addEventListener("click", function () { issueClientToken("service"); });
  acts.appendChild(issue); box.appendChild(acts);
  return box;
}
`;
