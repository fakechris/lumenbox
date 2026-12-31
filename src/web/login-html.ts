import { REQUEST_FAILURE_JS } from "./request-failure-ui.ts";
/**
 * The sign-in page (`/login`), in its own module (INV-2352).
 *
 * It is served whichever page `/` serves, so it does not belong to the classic page it was
 * written beside; `page-locale.ts` fills it once per language, with and without the
 * first-administrator banner. Its words are keys in the bundle, like every page's.
 */
import { DRAFTS_FORGET_JS } from "./next-draft-ui.ts";

/**
 * The public sign-in page. The server removes the invite form and submission code
 * when the organisation only accepts its configured channels. Saved accounts and
 * channel callbacks work independently of invitations.
 */
export const LOGIN_HTML = `<!doctype html>
<html lang="{{@lang}}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>{{@brand.loginTitle}}</title>{{@brand.meta}}
<style>
  :root { color-scheme:light dark; --bg:#f7f6f2; --surface:#fffdfa; --text:#1f1a17; --soft:#443a32; --muted:#71675d;
          --border:#e7e1d8; --strong:#cdc4b6; --accent:#9f4f24; --accent-soft:#f4dfd2; --accent-fg:#fff; --bad:#b04545; }
  @media (prefers-color-scheme:dark) { :root { --bg:#0f1218; --surface:#161b24; --text:#e6edf5; --soft:#c2cfde; --muted:#8492a6;
          --border:#232b38; --strong:#364357; --accent:#e08a5b; --accent-soft:rgba(224,138,91,.16); --accent-fg:#0f1218; --bad:#f08a8a; } }
  body { margin:0; min-height:100vh; display:flex; align-items:center; justify-content:center; padding:28px 16px; box-sizing:border-box;
         background:var(--bg); color:var(--text); font:15px/1.55 "IBM Plex Sans","PingFang SC",-apple-system,"Segoe UI",system-ui,sans-serif; }
  .card { width:min(440px,100%); box-sizing:border-box; padding:28px 30px; background:var(--surface); border:1px solid var(--border); border-radius:18px; box-shadow:0 12px 36px rgba(31,26,23,.06); }
  .top { display:flex; align-items:center; gap:10px; margin-bottom:18px; padding-bottom:14px; border-bottom:1px solid var(--border); font-weight:600; font-size:15px; }
  .logo { width:26px; height:26px; border-radius:7px; background:var(--text); color:var(--bg); display:grid; place-items:center; font-weight:700; font-size:13px; }
  .brand-home { display:flex; align-items:center; gap:10px; color:inherit; text-decoration:none; }
  h1 { margin:0 0 6px; font-size:21px; font-weight:650; letter-spacing:-.01em; } p.sub { margin:0 0 18px; color:var(--muted); font-size:13.5px; }
  .setup-banner { margin:0 0 16px; padding:12px 14px; border-radius:11px; background:var(--accent-soft); color:var(--text); font-size:13px; line-height:1.5; }
  .setup-banner a { color:var(--accent); font-weight:600; text-decoration:underline; } label { display:block; font-size:12.5px; font-weight:600; color:var(--soft); margin:14px 0 6px; }
  input { width:100%; box-sizing:border-box; padding:10px 12px; font:inherit; border-radius:10px; border:1px solid var(--strong); background:var(--bg); color:var(--text); }
  input:focus { outline:2px solid var(--accent); outline-offset:1px; border-color:var(--accent); } #code { font-family:ui-monospace,SFMono-Regular,Menlo,monospace; letter-spacing:2px; text-transform:uppercase; }
  button { margin-top:18px; width:100%; padding:10.5px; font:600 14.5px/1.3 inherit; cursor:pointer; border:0; border-radius:10px; background:var(--accent); color:var(--accent-fg); }
  .note { margin-top:16px; font-size:12.5px; color:var(--muted); line-height:1.5; } .err { margin-top:12px; font-size:13px; color:var(--bad); min-height:18px; }
  .doors a.door { display:block; margin-top:10px; padding:10.5px 14px; text-align:center; border:1px solid var(--accent); border-radius:10px; background:var(--accent-soft); color:var(--accent); font-weight:600; text-decoration:none; }
  .saved { margin:0 0 18px; padding:14px; border:1px solid var(--border); border-radius:12px; background:var(--bg); }
  .saved[hidden] { display:none; }
  .saved-head { display:flex; align-items:center; justify-content:space-between; gap:8px; margin-bottom:10px; font-size:12.5px; font-weight:600; color:var(--soft); }
  .saved-list { display:flex; flex-direction:column; gap:8px; }
  .saved-row { display:flex; align-items:center; gap:6px; }
  .saved-pick { flex:1; margin:0; padding:8px 10px; display:flex; align-items:center; gap:10px; text-align:left;
                background:var(--surface); color:var(--text); border:1px solid var(--border); border-radius:10px; font:inherit; cursor:pointer; }
  .saved-pick:hover { border-color:var(--accent); }
  .saved-pick[data-active="1"] { border-color:var(--accent); background:var(--accent-soft); }
  .saved-av { width:28px; height:28px; border-radius:50%; background:var(--accent); color:var(--accent-fg); display:grid; place-items:center; font-size:12.5px; font-weight:700; flex:none; }
  .saved-meta { min-width:0; flex:1; }
  .saved-name { display:block; font-size:13.5px; font-weight:600; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
  .saved-role { display:block; font-size:12px; color:var(--muted); }
  .saved-tag { font-size:11px; font-weight:600; color:var(--accent); flex:none; }
  .saved-rm { width:auto; margin:0; padding:6px 9px; background:transparent; color:var(--muted); border:1px solid var(--border); border-radius:8px; font-size:13px; cursor:pointer; }
  .saved-rm:hover { color:var(--bad); border-color:var(--bad); }
  .saved-foot { display:flex; align-items:center; justify-content:space-between; gap:8px; margin-top:10px; padding-top:8px; border-top:1px solid var(--border); font-size:12.5px; }
  .saved-foot a { color:var(--accent); text-decoration:none; font-weight:600; }
  .saved-foot a:hover { text-decoration:underline; }
  .saved-clear { width:auto; margin:0; padding:0; background:transparent; color:var(--muted); border:0; font:inherit; font-size:12px; cursor:pointer; }
  .saved-clear:hover { color:var(--bad); text-decoration:underline; }
  .add-hint { margin:0 0 14px; padding:10px 12px; border-radius:10px; background:var(--accent-soft); color:var(--text); font-size:12.5px; line-height:1.45; }
  .add-hint[hidden] { display:none; }
</style>
</head>
<body>
<div class="card">
  <div class="top">{{@brand.home}}</div>
  <h1>{{@brand.signIn}}</h1>
  <!--invite-->
  <p class="sub">{{ui.login.an-admin-gives-you-a}}</p>
  <p class="add-hint" id="add-hint" hidden>{{ui.login.add-another-account-hint}}</p>
  <!--/invite-->
  <section class="saved" id="saved" hidden>
    <div class="saved-head"><span>{{ui.login.saved-accounts}}</span></div>
    <div class="saved-list" id="saved-list"></div>
    <div class="saved-foot">
      <a href="/" id="back-app" hidden>{{ui.login.back-to-app}}</a>
      <button type="button" class="saved-clear" id="clear-all">{{ui.account.sign-out-all}}</button>
    </div>
  </section>
  <!--bootstrap-setup--><p class="setup-banner"><a href="/bootstrap">{{ui.login.set-up-the-first-administrator}}</a> {{ui.login.on-a-new-installation}}</p><!--/bootstrap-setup--><!--sign-in-doors-->
  <!--invite-->
  <label for="code">{{ui.login.invite-code}}</label>
  <input id="code" autocomplete="off" spellcheck="false" placeholder="4F7KQZ" autofocus>
  <label for="name">{{ui.login.your-name}}</label>
  <input id="name" autocomplete="name" placeholder="{{ui.login.how-your-work-should-be}}">
  <button id="go">{{ui.login.sign-in}}</button>
  <div class="note">{{ui.login.codes-last-15-minutes-and}}</div>
  <!--/invite-->
  <div class="err" id="err" data-next=""></div>
</div>
<script>
${REQUEST_FAILURE_JS}

var qs = new URLSearchParams(location.search);
var lang = qs.get("lang");
var homeUrl = document.getElementById("err").getAttribute("data-next") || (lang === "zh" || lang === "en" ? "/?lang=" + lang : "/");
var ROLE = { owner: "{{ui.installation.owner}}", admin: "{{ui.role.admin}}", driver: "{{ui.role.driver}}", viewer: "{{ui.role.viewer}}" };
/*invite*/
// an invite link, /login?code=… (INV-1690)
var invited = /^[A-Za-z0-9]{4,16}$/.test(qs.get("code") || "") ? qs.get("code") : "";
if (invited) document.getElementById("code").value = invited;
if (qs.get("add") === "1") document.getElementById("add-hint").hidden = false;
/*/invite*/
${DRAFTS_FORGET_JS}
function loadSaved() {
  fetch("/api/accounts").then(function (r) { return r.ok ? r.json() : null; }).then(function (d) {
    var box = document.getElementById("saved");
    var list = document.getElementById("saved-list");
    var back = document.getElementById("back-app");
    if (!d || !Array.isArray(d.accounts) || d.accounts.length === 0) { box.hidden = true; return; }
    list.textContent = "";
    back.href = homeUrl;
    back.hidden = !d.activePrincipalId;
    d.accounts.forEach(function (a) {
      var row = document.createElement("div"); row.className = "saved-row";
      var pick = document.createElement("button"); pick.type = "button"; pick.className = "saved-pick";
      pick.setAttribute("data-switch-account", a.principalId);
      if (a.active) pick.setAttribute("data-active", "1");
      var av = document.createElement("span"); av.className = "saved-av";
      av.textContent = (a.name || "?").slice(0, 1).toUpperCase();
      var meta = document.createElement("span"); meta.className = "saved-meta";
      var nm = document.createElement("span"); nm.className = "saved-name"; nm.textContent = a.name;
      var rk = a.label || a.role || "";
      var rl = document.createElement("span"); rl.className = "saved-role"; rl.textContent = ROLE[rk] || rk;
      meta.appendChild(nm); meta.appendChild(rl);
      pick.appendChild(av); pick.appendChild(meta);
      if (a.active) {
        var tag = document.createElement("span"); tag.className = "saved-tag";
        tag.textContent = "{{ui.account.active}}"; pick.appendChild(tag);
      }
      pick.onclick = function () {
        document.getElementById("err").textContent = "";
        fetch("/api/accounts/switch", {
          method: "POST", headers: { "content-type": "application/json", "accept-language": "{{@locale}}" },
          body: JSON.stringify({ principalId: a.principalId })
        }).catch(requestFailed).then(function (r) {
          if (!r.ok) throw new Error("{{ui.login.sign-in-failed}}");
          try { localStorage.setItem("lumenbox_acct_change", String(Date.now())); } catch {}
          location.href = homeUrl;
        })
          .catch(function (e) { document.getElementById("err").textContent = e.message; loadSaved(); });
      };
      var rm = document.createElement("button"); rm.type = "button"; rm.className = "saved-rm";
      rm.setAttribute("data-remove-account", a.principalId);
      rm.title = "{{ui.account.sign-out}}"; rm.setAttribute("aria-label", "{{ui.account.sign-out}}");
      rm.textContent = "×";
      rm.onclick = function () {
        fetch("/api/logout", {
          method: "POST", headers: { "content-type": "application/json", "accept-language": "{{@locale}}" },
          body: JSON.stringify({ principalId: a.principalId })
        }).then(function (r) { if (r.ok) draftsForget(a.principalId); loadSaved(); });
      };
      row.appendChild(pick); row.appendChild(rm); list.appendChild(row);
    });
    box.hidden = false;
  }).catch(function () {});
}
document.getElementById("clear-all").onclick = function () {
  fetch("/api/logout", {
    method: "POST", headers: { "content-type": "application/json", "accept-language": "{{@locale}}" },
    body: JSON.stringify({ scope: "all" })
  }).then(function (r) { if (r.ok) draftsForget(""); loadSaved(); });
};
loadSaved();
/*invite*/
var go = document.getElementById("go");
function submit() {
  var code = document.getElementById("code").value.trim();
  var name = document.getElementById("name").value.trim();
  if (!code) { document.getElementById("err").textContent = "{{ui.login.enter-the-code-you-were}}"; return; }
  go.disabled = true;
  document.getElementById("err").textContent = "";
  fetch("/api/login", {
    method: "POST",
    headers: { "content-type": "application/json", "accept-language": "{{@locale}}" },
    body: JSON.stringify({ code: code, name: name })
  })
    .catch(requestFailed).then(function (r) { return r.json().catch(unreadableResponse).then(function (d) { if (!r.ok) throw new Error(d.error || "{{ui.login.sign-in-failed}}"); return d; }); })
    .then(function () {
      try { localStorage.setItem("lumenbox_acct_change", String(Date.now())); } catch {}
      location.href = homeUrl;
    })
    .catch(function (error) { go.disabled = false; document.getElementById("err").textContent = error.message; });
}
go.onclick = submit;
document.addEventListener("keydown", function (e) {
  if (e.key === "Enter" && e.target && (e.target.id === "code" || e.target.id === "name")) submit();
});
/*/invite*/
</script>
</body>
</html>`;
