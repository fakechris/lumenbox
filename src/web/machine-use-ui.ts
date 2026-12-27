/**
 * What this machine is for (INV-1696, docs/96 §3): the first-run choice, and Settings → This
 * machine (本机) afterwards. The uses, the record and the allowed changes are electron/machine-use.cjs;
 * this file is only what a person reads and clicks.
 *
 * The first-run page is shown by the shell before anything is started — an organisation node has
 * no personal installation, so the personal server cannot be the one to ask. The shell renders it
 * with `firstRunPage` (through first-run-page.ts, a child process, since the shell does not load
 * TypeScript) and talks to it through the preload bridge (`window.lumenboxShell.machine`). The
 * organisation node choice goes on to its own step: the organisation's address, then an Admin
 * signs in to it and the organisation enrols the node (INV-1697, electron/organisation-node.cjs).
 *
 * The Settings pane lives in next-set-shell-ui.ts, only in the desktop app: in a browser
 * there is no bridge and no pane, because the use is the machine's, not the installation's.
 */
import { resolveLocale } from "../i18n/locale.ts";
import { localizePage } from "./page-locale.ts";

export const FIRST_RUN_CSS = `
  :root { color-scheme: light dark; --bg:#f7f6f2; --text:#1d1d1b; --muted:#6b6b66; --border:#e3e3df; --accent:#2f6f4f; --pick:#eef5f0; }
  @media (prefers-color-scheme: dark) { :root { --bg:#0a0e16; --text:#eceae4; --muted:#9a9a92; --border:#2c2c2a; --accent:#7fbf9a; --pick:#14241b; } }
  body { margin:0; min-height:100vh; display:flex; align-items:center; justify-content:center; background:var(--bg); color:var(--text);
         font:15px/1.55 ui-sans-serif,-apple-system,"Segoe UI",system-ui,sans-serif; -webkit-app-region:drag; }
  .card { width:min(620px,92vw); padding:30px 32px; border:1px solid var(--border); border-radius:14px; -webkit-app-region:no-drag; }
  h1 { margin:0 0 6px; font-size:21px; font-weight:600; }
  p.sub { margin:0 0 20px; color:var(--muted); font-size:13px; }
  label.use { display:flex; gap:12px; align-items:flex-start; padding:14px 16px; border:1px solid var(--border); border-radius:11px; margin-top:10px; cursor:pointer; }
  label.use:has(input:checked) { border-color:var(--accent); background:var(--pick); }
  label.use input { margin-top:4px; }
  .name { font-weight:600; }
  .about { font-size:13px; color:var(--muted); }
  .row { display:flex; gap:10px; justify-content:flex-end; margin-top:20px; }
  button { padding:9px 18px; font:inherit; font-weight:500; cursor:pointer; border:0; border-radius:9px; background:var(--accent); color:#fff; }
  button.ghost { background:transparent; color:var(--text); border:1px solid var(--border); }
  button:disabled { opacity:.5; cursor:default; }
  .line { margin-top:14px; font-size:13px; color:var(--muted); min-height:18px; }
  .off { display:none; }
  label.field { display:block; margin-top:12px; font-size:13px; color:var(--muted); }
  label.field input { display:block; width:100%; box-sizing:border-box; margin-top:4px; padding:8px 10px; font:inherit; color:var(--text); background:transparent; border:1px solid var(--border); border-radius:8px; }
`;

export const FIRST_RUN_HTML = `<!doctype html>
<html lang="{{@lang}}">
<head>
<meta charset="utf-8">
<title>{{ui.machine.title}}</title>
<style>/*css*/</style>
</head>
<body>
<div class="card" id="choose">
  <h1>{{ui.machine.title}}</h1>
  <p class="sub">{{ui.machine.lead}}</p>
  <label class="use"><input type="radio" name="use" value="personal" checked><span><div class="name">{{ui.machine.use.personal}}</div><div class="about">{{ui.machine.use.personal-about}}</div></span></label>
  <label class="use"><input type="radio" name="use" value="personal-organisation"><span><div class="name">{{ui.machine.use.personal-organisation}}</div><div class="about">{{ui.machine.use.personal-organisation-about}}</div></span></label>
  <label class="use"><input type="radio" name="use" value="organisation-node"><span><div class="name">{{ui.machine.use.organisation-node}}</div><div class="about">{{ui.machine.use.organisation-node-about}}</div></span></label>
  <p class="sub" style="margin-top:14px">{{ui.machine.only-personal-changes}}</p>
  <div class="row"><button id="go" type="button">{{ui.machine.continue}}</button></div>
  <div class="line" id="line"></div>
</div>
<div class="card off" id="node">
  <h1>{{ui.machine.node-title}}</h1>
  <p class="sub" id="nodepending">{{ui.machine.node-pending}}</p>
  <div id="nodeform">
    <label class="field">{{ui.machine.node-address}}<input id="nodeaddress" type="url" spellcheck="false" placeholder="{{ui.machine.node-address-example}}"></label>
    <label class="field">{{ui.machine.node-name}}<input id="nodename" type="text" spellcheck="false" maxlength="40"></label>
  </div>
  <p class="sub off" id="nodeis">{{ui.machine.node-is}}</p>
  <p class="sub off" id="nodeof"></p>
  <p class="sub off" id="noderevoked">{{ui.machine.node-revoked}}</p>
  <div class="row"><button class="ghost" id="back" type="button">{{ui.machine.back}}</button><button id="nodesignin" type="button">{{ui.machine.node-sign-in}}</button></div>
  <div class="line" id="nodeline"></div>
</div>
<script>
(function () {
  var shell = window.lumenboxShell && window.lumenboxShell.machine;
  var WHY = { reinstall: "{{ui.machine.why-reinstall}}", unknown: "{{ui.machine.why-failed}}", refused: "{{ui.machine.why-failed}}", failed: "{{ui.machine.why-failed}}",
    "not-admin": "{{ui.machine.why-not-admin}}", cancelled: "{{ui.machine.why-cancelled}}", "no-address": "{{ui.machine.why-no-address}}", "bad-address": "{{ui.machine.why-bad-address}}", "not-https": "{{ui.machine.why-not-https}}",
    unreachable: "{{ui.machine.why-unreachable}}", "not-lumenbox": "{{ui.machine.why-unreachable}}", "not-signed-in": "{{ui.machine.why-cancelled}}", "personal-installation": "{{ui.machine.why-personal-installation}}", "enrol-refused": "{{ui.machine.why-enrol-refused}}", "bad-name": "{{ui.machine.why-enrol-refused}}" };
  function $(id) { return document.getElementById(id); }
  function show(id) { $("choose").classList.toggle("off", id !== "choose"); $("node").classList.toggle("off", id !== "node"); }
  // This machine is a node: which organisation, which node, and whether the organisation revoked it (INV-1697).
  function nodeIs(n) {
    show("node");
    ["nodepending", "nodeform", "back", "nodesignin"].forEach(function (id) { $(id).classList.add("off"); });
    $("nodeis").classList.remove("off");
    if (n) { $("nodeof").textContent = "{{ui.machine.node-of}} " + n.organisation + " · " + n.name; $("nodeof").classList.remove("off"); $("noderevoked").classList.toggle("off", !n.revoked); }
  }
  if (location.hash === "#node") { nodeIs(); if (shell) shell.get().then(function (a) { if (a && a.node) nodeIs(a.node); }); return; }
  $("back").onclick = function () { show("choose"); $("line").textContent = ""; $("nodeline").textContent = ""; };
  $("nodesignin").onclick = function () {
    $("nodesignin").disabled = true;
    $("nodeline").textContent = "{{ui.machine.node-signing-in}}";
    shell.choose("organisation-node", { address: $("nodeaddress").value, name: $("nodename").value }).then(function (a) {
      $("nodesignin").disabled = false;
      if (a.error) { $("nodeline").textContent = WHY[a.error] || WHY.failed; return; }
      $("nodeline").textContent = "";
      if (a.use === "organisation-node") nodeIs({ organisation: a.organisation.name, name: a.node ? a.node.name : "", revoked: false });
    });
  };
  $("go").onclick = function () {
    var picked = document.querySelector("input[name=use]:checked");
    if (!shell || !picked) { $("line").textContent = WHY.failed; return; }
    $("go").disabled = true;
    $("line").textContent = "{{ui.machine.starting}}";
    shell.choose(picked.value).then(function (a) {
      $("go").disabled = false;
      if (a.error) { $("line").textContent = WHY[a.error] || WHY.failed; return; }
      if (a.step === "node") { $("line").textContent = ""; show("node"); }
    });
  };
})();
</script>
</body>
</html>
`;

/** The first-run page in the language the system asks for (`zh-CN,en` — an Accept-Language list). */
export function firstRunPage(languages: string | undefined): string {
  const locale = resolveLocale(languages ? { acceptLanguage: languages } : {});
  return localizePage(FIRST_RUN_HTML.replace("/*css*/", FIRST_RUN_CSS), locale);
}
