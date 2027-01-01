/**
 * Sidebar account card, multi-account identity switcher, and logout controls for the rebuilt page.
 *
 * Reads the active person and all signed-in accounts held by this browser from `settings.me`
 * (returned by `GET /api/me`). Switching calls `POST /api/accounts/switch` and reloads the page
 * so every role-gated view and stream reflects the chosen identity; logging out calls
 * `POST /api/logout` and lands on `/login`. Beside the card, the icon that connects a phone
 * (next-phone-code-ui.ts). `me.signOut` is the server's answer to whether there is anything to sign out
 * of: a personal installation opened on its own computer has nobody else to be, so neither is offered.
 *
 * In the desktop app the accounts are the installations the app is signed in to. The personal page lists them from the
 * first level (installations-ui.ts) and adds one in Settings; an organisation's page knows of itself alone, so it offers
 * signing out of itself, and the first level beside it is where another is chosen. Signing out there is the same
 * `POST /api/logout`: the organisation's server ends the session in that view, and the app, which sees the server do it
 * (electron/installation-views.cjs), forgets the connection. An app from before it did that says nothing of it in its
 * name, and is not offered it.
 *
 * Signing out asks first only where something goes with it: an organisation in the app, or drafts kept in this browser.
 */
import { NEXT_PHONE_CODE_BUTTON, NEXT_PHONE_CODE_CSS, NEXT_PHONE_CODE_JS } from "./next-phone-code-ui.ts";

export const NEXT_ACCOUNT_CSS = `
.acct { position: relative; margin: 4px 0 6px; }
.acct-btn { width: 100%; display: flex; align-items: center; gap: 9px; padding: 7px 9px; border-radius: 10px;
  border: 1px solid var(--border); background: var(--surface); color: var(--text); text-align: left; cursor: pointer; }
.acct-btn:hover, .acct-btn[aria-expanded="true"] { border-color: var(--accent); background: var(--accent-soft); }
.acct-av { width: 28px; height: 28px; border-radius: 50%; background: var(--accent); color: #fff;
  display: grid; place-items: center; font-size: 12px; font-weight: 700; flex: none; }
html[data-theme="dark"] .acct-av { color: #0f1218; }
.acct-meta { min-width: 0; flex: 1; display: flex; flex-direction: column; gap: 1px; }
.acct-name { font-size: 13px; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.acct-role { font-size: 11.5px; color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.acct-chev { font-size: 11px; color: var(--muted); flex: none; }
.acct-menu { position: absolute; left: 0; right: 0; bottom: calc(100% + 6px); z-index: 30; min-width: 224px;
  max-height: calc(100dvh - 160px); overflow-y: auto;
  padding: 8px; border-radius: 12px; border: 1px solid var(--border-strong); background: var(--surface);
  box-shadow: 0 10px 28px rgba(0, 0, 0, .14); display: flex; flex-direction: column; gap: 4px; }
.acct-menu[hidden] { display: none; }
.acct-sec { font-size: 11px; font-weight: 600; color: var(--muted); padding: 4px 8px 2px; }
.acct-item { display: flex; align-items: center; gap: 6px; }
.acct-pick { flex: 1; min-width: 0; display: flex; align-items: center; gap: 8px; padding: 6px 8px; border-radius: 8px;
  border: 0; background: transparent; color: var(--text); text-align: left; cursor: pointer; font: inherit; }
.acct-pick:hover { background: var(--rail); }
.acct-pick[data-active="1"] { background: var(--accent-soft); }
.acct-pick .acct-av { width: 24px; height: 24px; font-size: 11px; }
.acct-check { font-size: 12px; color: var(--accent); font-weight: 700; flex: none; }
.acct-rm { padding: 4px 7px; border-radius: 6px; border: 0; background: transparent; color: var(--muted); cursor: pointer; font-size: 13px; }
.acct-rm:hover { color: var(--bad); background: var(--rail); }
.acct-sep { height: 1px; background: var(--border); margin: 4px 2px; }
.acct-act { width: 100%; text-align: left; padding: 7px 10px; border-radius: 8px; border: 0; background: transparent;
  color: var(--text); font: inherit; font-size: 13px; cursor: pointer; }
.acct-act:hover { background: var(--rail); }
.acct-act.danger { color: var(--bad); }
.acct-act.danger:hover { background: var(--bad-soft); }
.acct-ask { width: min(340px, calc(100vw - 32px)); box-sizing: border-box; padding: 18px; border: 1px solid var(--border);
  border-radius: 14px; background: var(--surface); color: var(--text); }
.acct-ask::backdrop { background: rgba(0, 0, 0, .18); }
.acct-ask h2 { margin: 0 0 8px; font-size: 15px; font-weight: 650; }
.acct-ask p { margin: 0 0 8px; font-size: 13.5px; line-height: 1.55; overflow-wrap: anywhere; }
.acct-ask .acts { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 8px; margin-top: 14px; }
@media (min-width: 721px) {
body[data-side-collapsed="1"] .acct-btn { justify-content: center; padding: 6px; }
body[data-side-collapsed="1"] .acct-btn .acct-meta, body[data-side-collapsed="1"] .acct-btn .acct-chev { display: none; }
body[data-side-collapsed="1"] .acct-menu { left: 0; right: auto; width: 236px; }
}
${NEXT_PHONE_CODE_CSS}`;

export const NEXT_ACCOUNT_HTML = `
    <div class="acct" id="acct" hidden>
      <div class="acct-row"><button type="button" class="acct-btn" id="acct-btn" aria-haspopup="menu" aria-expanded="false">
        <span class="acct-av" id="acct-av"></span>
        <span class="acct-meta">
          <span class="acct-name" id="acct-name"></span>
          <span class="acct-role" id="acct-role"></span>
        </span>
        <span class="acct-chev" aria-hidden="true">▾</span>
      </button>${NEXT_PHONE_CODE_BUTTON}</div>
      <div class="acct-menu" id="acct-menu" role="menu" hidden></div>
    </div>
`;

export const NEXT_ACCOUNT_JS = `
function accountRoleText(acct) {
  var roles = {
    owner: "{{ui.installation.owner}}",
    admin: "{{ui.role.admin}}",
    driver: "{{ui.role.driver}}",
    viewer: "{{ui.role.viewer}}",
  };
  var key = acct && (acct.label || acct.role || "");
  return roles[key] || key;
}

function accountLoginUrl(extra) {
  var q = new URLSearchParams(location.search).get("lang");
  var parts = [];
  if (extra) parts.push(extra);
  if (q === "zh" || q === "en") parts.push("lang=" + q);
  return "/login" + (parts.length ? "?" + parts.join("&") : "");
}

function closeAccountMenu() {
  var menu = $("acct-menu"), btn = $("acct-btn");
  if (!menu || !btn) return;
  menu.hidden = true;
  btn.setAttribute("aria-expanded", "false");
}

function notifyAccountChange() {
  try { localStorage.setItem("lumenbox_acct_change", String(Date.now())); } catch {}
}

function accountSwitch(principalId) {
  closeAccountMenu();
  postJson("/api/accounts/switch", { principalId: principalId }).then(function () {
    notifyAccountChange();
    location.reload();
  }).catch(function (error) {
    toast(error && error.message ? error.message : "{{ui.account.switch-failed}}");
  });
}

/** An organisation's page in the desktop app, and whether that app takes signing out there as leaving the organisation. */
function inOrganisationView() { return navigator.userAgent.indexOf("LumenBoxOrgView/") !== -1; }
function appLeaves() { return navigator.userAgent.indexOf("LumenBoxLeave/") !== -1; }

/** Whose drafts go with a sign-out: that person's, or "" for everybody's. */
function accountLeaving(payload) {
  var me = settings.me || {};
  return payload.scope === "current" ? me.principalId || me.identity || "operator" : payload.principalId || "";
}

/** Signing out as it is asked for: at once where nothing goes with it, and otherwise after saying what does. */
function accountSignOut(payload) {
  closeAccountMenu();
  var app = inOrganisationView(), drafts = typeof draftSlotsHeld === "function" ? draftSlotsHeld(draftSlots(accountLeaving(payload))).length : 0;
  if (!app && !drafts) { accountLogout(payload); return; }
  var dialog = el("dialog", "acct-ask"), title = el("h2", "", app ? "{{ui.account.leave-ask}}" : "{{ui.account.sign-out-ask}}");
  var acts = el("div", "acts"), keep = el("button", "act", "{{ui.next.act.cancel}}"), out = el("button", "act-danger", "{{ui.account.sign-out}}");
  dialog.id = "acct-ask"; title.id = "acct-ask-title"; dialog.setAttribute("aria-labelledby", title.id);
  dialog.appendChild(title);
  if (app) dialog.appendChild(el("p", "", "{{ui.account.leave-note}}"));
  if (drafts) dialog.appendChild(el("p", "", t("ui.account.drafts-lost", { n: drafts })));
  keep.type = "button"; out.type = "button"; out.setAttribute("data-acct-confirm", "1");
  keep.addEventListener("click", function () { dialog.close(); });
  out.addEventListener("click", function () { dialog.close(); accountLogout(payload); });
  dialog.addEventListener("click", function (event) { if (event.target === dialog) dialog.close(); });
  dialog.addEventListener("close", function () { dialog.remove(); });
  acts.appendChild(keep); acts.appendChild(out); dialog.appendChild(acts);
  document.body.appendChild(dialog);
  dialog.showModal();
}

function accountLogout(payload) {
  var leaving = accountLeaving(payload);
  postJson("/api/logout", payload).then(function (res) {
    if (typeof draftsForget === "function") draftsForget(leaving);
    // The app has seen the server end this session, and takes this page away itself: the sign-in page would open a window.
    if (res && res.signedOut && inOrganisationView()) return;
    if (res && res.signedOut) {
      notifyAccountChange();
      location.href = res.redirect && res.redirect.indexOf("/gateway/") === 0 ? res.redirect : accountLoginUrl("");
      return;
    }
    if (settings.me && res && Array.isArray(res.remaining)) {
      settings.me.accounts = res.remaining;
      renderAccount();
    }
  }).catch(function (error) {
    toast(error && error.message ? error.message : "{{ui.account.logout-failed}}");
  });
}

/** In the desktop app's personal page: the installations it is signed in to, and adding one. Nothing in a browser. */
function appAccounts(menu) {
  if (!(window.lumenboxShell || {}).organisations) return;
  var held = window.installRail ? window.installRail.entries() : [];
  menu.appendChild(el("div", "acct-sec", "{{ui.account.signed-in-accounts}}"));
  held.forEach(function (one) {
    var row = el("div", "acct-item"), pick = el("button", "acct-pick"), meta = el("span", "acct-meta"), name = one.kind === "personal" ? "{{ui.installations.personal}}" : one.name;
    pick.type = "button"; pick.setAttribute("role", "menuitem"); pick.setAttribute("data-install-account", one.id); pick.setAttribute("data-active", one.selected ? "1" : "0");
    pick.appendChild(el("span", "acct-av", name.slice(0, 1).toUpperCase()));
    meta.appendChild(el("span", "acct-name", name));
    meta.appendChild(el("span", "acct-role", (one.person ? one.person + " · " : "") + accountRoleText(one)));
    pick.appendChild(meta);
    if (one.selected) { var check = el("span", "acct-check", "✓"); check.setAttribute("aria-hidden", "true"); pick.appendChild(check); }
    pick.addEventListener("click", function () { closeAccountMenu(); if (!one.selected) window.installRail.choose(one.id); });
    row.appendChild(pick); menu.appendChild(row);
  });
  var add = el("button", "acct-act", "{{ui.account.add-organisation}}");
  add.type = "button"; add.setAttribute("role", "menuitem"); add.setAttribute("data-acct-add-organisation", "1");
  add.addEventListener("click", function () { closeAccountMenu(); openSettingsPane("organisations"); });
  menu.appendChild(add); menu.appendChild(el("div", "acct-sep"));
}

function renderAccount() {
  var wrap = $("acct"), btn = $("acct-btn"), menu = $("acct-menu");
  if (!wrap || !btn || !menu) return;
  var me = settings.me;
  if (!me || (!me.name && !me.role && !me.identity)) { wrap.hidden = true; return; }
  wrap.hidden = false;
  var who = me.name || "{{ui.account.operator}}";
  var roleText = accountRoleText(me);
  $("acct-av").textContent = who.slice(0, 1).toUpperCase();
  $("acct-name").textContent = who;
  $("acct-role").textContent = roleText;
  btn.title = roleText ? who + " · " + roleText : who;

  var accounts = Array.isArray(me.accounts) ? me.accounts : [];
  menu.textContent = "";
  var inApp = inOrganisationView(), signsOut = me.signOut !== false && (!inApp || (appLeaves() && me.authMode !== "gateway"));
  appAccounts(menu);
  if (accounts.length > 0 && !inApp) {
    menu.appendChild(el("div", "acct-sec", "{{ui.account.signed-in-accounts}}"));
    accounts.forEach(function (acct) {
      var row = el("div", "acct-item");
      var pick = el("button", "acct-pick");
      pick.type = "button";
      pick.setAttribute("role", "menuitem");
      pick.setAttribute("data-switch-account", acct.principalId);
      pick.setAttribute("data-active", acct.active ? "1" : "0");
      pick.appendChild(el("span", "acct-av", (acct.name || "?").slice(0, 1).toUpperCase()));
      var meta = el("span", "acct-meta");
      meta.appendChild(el("span", "acct-name", acct.name || ""));
      meta.appendChild(el("span", "acct-role", accountRoleText(acct)));
      pick.appendChild(meta);
      if (acct.active) {
        var check = el("span", "acct-check", "✓");
        check.setAttribute("aria-hidden", "true");
        pick.appendChild(check);
      }
      pick.addEventListener("click", function () {
        if (acct.active) { closeAccountMenu(); return; }
        accountSwitch(acct.principalId);
      });
      row.appendChild(pick);
      if (!acct.active) {
        var rm = el("button", "acct-rm", "×");
        rm.type = "button";
        rm.setAttribute("data-remove-account", acct.principalId);
        rm.title = "{{ui.account.sign-out}}";
        rm.setAttribute("aria-label", "{{ui.account.sign-out}}");
        rm.addEventListener("click", function (event) {
          event.stopPropagation();
          accountSignOut({ principalId: acct.principalId });
        });
        row.appendChild(rm);
      }
      menu.appendChild(row);
    });
    menu.appendChild(el("div", "acct-sep"));
  }

  if (me.delegatedAdmin) {
    var consoleLink = el("a", "acct-act", "{{ui.org.console.title}}");
    consoleLink.href = "/admin"; consoleLink.target = "_blank"; consoleLink.rel = "noopener";
    consoleLink.setAttribute("role", "menuitem");
    menu.appendChild(consoleLink);
  }
  [["{{ui.next.mine.connectPhone}}", openPhoneCode], ["{{ui.next.mine.tab.devices}}", function () {
    mine.tab = "devices"; openSettingsPane("mine");
  }]].slice(0, settingsPanes().indexOf("mine") < 0 ? 1 : 2).forEach(function (entry) {
    var item = el("button", "acct-act", entry[0]);
    item.type = "button"; item.setAttribute("role", "menuitem");
    item.addEventListener("click", function () { closeAccountMenu(); entry[1](); });
    menu.appendChild(item);
  });
  if (!signsOut) return;
  menu.appendChild(el("div", "acct-sep"));
  if (!inApp) {
    var addBtn = el("button", "acct-act", "{{ui.account.add}}");
    addBtn.type = "button";
    addBtn.setAttribute("role", "menuitem");
    addBtn.setAttribute("data-acct-add", "1");
    addBtn.addEventListener("click", function () {
      closeAccountMenu();
      location.href = me.authMode === "gateway" ? "/gateway/logout" : accountLoginUrl("add=1");
    });
    menu.appendChild(addBtn);
  }

  var outBtn = el("button", "acct-act danger", "{{ui.account.sign-out}}");
  outBtn.type = "button";
  outBtn.setAttribute("role", "menuitem");
  outBtn.setAttribute("data-acct-logout", "1");
  outBtn.addEventListener("click", function () { accountSignOut({ scope: "current" }); });
  menu.appendChild(outBtn);

  if (accounts.length > 1) {
    var outAll = el("button", "acct-act danger", "{{ui.account.sign-out-all}}");
    outAll.type = "button";
    outAll.setAttribute("role", "menuitem");
    outAll.setAttribute("data-acct-logout-all", "1");
    outAll.addEventListener("click", function () { accountSignOut({ scope: "all" }); });
    menu.appendChild(outAll);
  }
}

(function wireAccountMenu() {
  if (typeof render === "function") {
    var baseRender = render;
    render = function () { baseRender(); renderAccount(); };
  }
  var btn = $("acct-btn"), menu = $("acct-menu");
  if (!btn || !menu) return;
  btn.addEventListener("click", function () {
    var open = menu.hidden;
    if (open) renderAccount();
    menu.hidden = !open;
    btn.setAttribute("aria-expanded", open ? "true" : "false");
  });
  document.addEventListener("click", function (event) {
    if (!menu.hidden && !$("acct").contains(event.target)) closeAccountMenu();
  }, true);
  document.addEventListener("keydown", function (event) {
    if (event.key === "Escape" && !menu.hidden) {
      event.stopPropagation();
      closeAccountMenu();
      btn.focus();
    }
  }, true);
  window.addEventListener("storage", function (event) {
    if (event.key === "lumenbox_acct_change") location.reload();
  });
})();
${NEXT_PHONE_CODE_JS}`;
