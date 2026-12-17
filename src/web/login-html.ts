/**
 * The sign-in page (`/login`), in its own module (INV-2352).
 *
 * It is served whichever page `/` serves, so it does not belong to the classic page it was
 * written beside; `page-locale.ts` fills it once per language, with and without the
 * first-administrator banner. Its words are keys in the bundle, like every page's.
 */

/**
 * The door, for somebody who has an invite code and no session yet.
 *
 * Its own page rather than a mode of the app, because it is reached *before*
 * authentication and must therefore be the one place the token gate lets through.
 * Redeeming a code hands out the installation's UI token as well as the identity
 * cookie: the code is the credential that admits a person, and their role — what
 * they may actually do once inside — comes from the roster, checked per request.
 * Removing somebody from the roster drops them to viewer; rotating the token ends
 * every session at once. Both are said plainly here rather than discovered later.
 */
export const LOGIN_HTML = `<!doctype html>
<html lang="{{@lang}}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>{{@brand.loginTitle}}</title>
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
</style>
</head>
<body>
<div class="card">
  <div class="top">{{@brand.home}}</div>
  <h1>{{@brand.signIn}}</h1>
  <p class="sub">{{ui.login.an-admin-gives-you-a}}</p>
  <!--bootstrap-setup--><p class="setup-banner"><a href="/bootstrap">{{ui.login.set-up-the-first-administrator}}</a> {{ui.login.on-a-new-installation}}</p><!--/bootstrap-setup--><!--sign-in-doors-->
  <label for="code">{{ui.login.invite-code}}</label>
  <input id="code" autocomplete="off" spellcheck="false" placeholder="4F7KQZ" autofocus>
  <label for="name">{{ui.login.your-name}}</label>
  <input id="name" autocomplete="name" placeholder="{{ui.login.how-your-work-should-be}}">
  <button id="go">{{ui.login.sign-in}}</button>
  <div class="err" id="err"></div>
  <div class="note">{{ui.login.codes-last-15-minutes-and}}</div>
</div>
<script>
var go = document.getElementById("go");
// an invite link, /login?code=… (INV-1690)
var invited = /^[A-Za-z0-9]{4,16}$/.test(new URLSearchParams(location.search).get("code") || "") ? new URLSearchParams(location.search).get("code") : "";
if (invited) document.getElementById("code").value = invited;
function submit() {
  var code = document.getElementById("code").value.trim();
  var name = document.getElementById("name").value.trim();
  if (!code) { document.getElementById("err").textContent = "{{ui.login.enter-the-code-you-were}}"; return; }
  go.disabled = true;
  document.getElementById("err").textContent = "";
  fetch("/api/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ code: code, name: name })
  })
    .then(function (r) { return r.json().then(function (d) { if (!r.ok) throw new Error(d.error || "{{ui.login.sign-in-failed}}"); return d; }); })
    .then(function () { location.href = "/"; })
    .catch(function (error) { go.disabled = false; document.getElementById("err").textContent = error.message; });
}
go.onclick = submit;
document.addEventListener("keydown", function (e) { if (e.key === "Enter") submit(); });
</script>
</body>
</html>`;
