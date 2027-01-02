import { REQUEST_FAILURE_JS } from "./request-failure-ui.ts";
import { ADMIN_WORKSPACE_JS, CONSOLE_PAGES, WORKSPACES } from "./org-workspace-ui.ts";
import { isLoopbackHost } from "../egress/loopback.ts";
import { ORG_OPERATIONS_JS } from "./org-operations-ui.ts";
import { LUMEN_BASE, LUMEN_TYPE, LUMEN_BRAND, LUMEN_ACTIONS, LUMEN_THEME } from "./lumen-theme.ts";
import { NEXT_SETTINGS_WORKSPACE_CSS } from "./next-settings-workspace-ui.ts";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Rates } from "../host/spend.ts";
import { localizePage } from "./page-locale.ts";
import type { Locale } from "../i18n/locale.ts";
import { agentboxHome } from "../config.ts";
import { databaseAt } from "../host/org-db.ts";
import { ORG_SETTINGS_JS } from "./org-settings-ui.ts";
import { ADMIN_SCOPES, parseAdminScopes, type AdminScope, type Principals } from "../host/principals.ts";
import type { WriteAdminAct } from "../host/admin-ledger.ts";
import { leavesNoAdmin, rosterActs } from "./people-routes.ts";
import { unrecorded } from "./admin-act.ts";
import { apiError } from "./api-error.ts";

/** Change one role against the current roster. Never submit a stale copy of everybody else's identities. */
export function changeOrgRole(people: Principals, body: Record<string, unknown>, by: string, record: WriteAdminAct) {
  const role = body.role;
  const before = people.list();
  const person = before.find(row => row.id === body.id);
  if (!person || person.role !== body.previous) {
    return { status: 409, body: apiError("org-role-conflict") };
  }
  if (role !== "admin" && role !== "driver" && role !== "viewer") return { status: 400, body: apiError("activation-role-invalid") };
  const after = before.map(row => row === person ? { ...row, role: role as typeof person.role } : row);
  if (leavesNoAdmin(before, after)) return { status: 409, body: apiError("last-admin") };
  const refusal = unrecorded(record, ...rosterActs(before, after));
  if (refusal) return refusal;
  people.save(after, undefined, by);
  return { status: 200, body: { ok: true } };
}

export function changeDelegation(people: Principals, body: Record<string, unknown>, record: WriteAdminAct) {
  const previous = parseAdminScopes(body.previous), scopes = parseAdminScopes(body.scopes), person = body.id;
  if (typeof person !== "string" || !previous || !scopes) return { status: 400, body: apiError("activation-role-invalid") };
  let refusal: ReturnType<typeof unrecorded>;
  const saved = people.delegate(person, body.binding, previous, scopes, () => {
    const act = scopes.some(scope => !previous.includes(scope)) ? "people.delegate" : "people.undelegate";
    refusal = unrecorded(record, { act, person, before: previous.join(","), after: scopes.join(",") });
    return !refusal;
  });
  return refusal ?? (saved ? { status: 200, body: { ok: true } } : { status: 409, body: apiError("org-role-conflict") });
}

export function orgAdminPage(locale: Locale, scopes?: AdminScope[]): string {
  const mode = databaseAt(agentboxHome())?.config.backend;
  const zh = locale === "zh";
  const title = "{{ui.org.console.title}}";
  return localizePage(`<!doctype html><html lang="${locale}"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">

<title>${title} · {{@brand.title}}</title>{{@brand.meta}}
<script>${LUMEN_THEME}</script>
<style>
${LUMEN_BASE}${LUMEN_TYPE}${LUMEN_BRAND}${LUMEN_ACTIONS}${NEXT_SETTINGS_WORKSPACE_CSS}
.settings-nav{max-height:calc(100dvh - 90px);overflow:auto}
.nav-label{font-size:var(--set-fs-meta);color:var(--muted);margin:12px 10px 3px;font-weight:500}
iframe{display:block;width:100%;border:0;min-height:320px}
html[data-theme="dark"]{color-scheme:dark}
body{display:block;height:auto;padding:var(--set-shell-gap);font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
.settings-shell,.mast{margin:auto;max-width:var(--set-shell-max)}
.mast,.row,header{display:flex;align-items:center;gap:var(--set-card-gap);flex-wrap:wrap}
.mast{padding-bottom:var(--set-stage-gap);margin-bottom:var(--set-shell-gap);border-bottom:var(--set-border-card)}
.brand{padding:0;min-width:0}.brand .logo{flex:none}
.mast small{color:var(--muted);font-size:var(--set-fs-meta)}
.mast>a{margin-left:auto;font-size:var(--set-fs-body);color:var(--soft)}
a{text-decoration:none}a:focus-visible,button:focus-visible,input:focus-visible,select:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.settings-stage-head{align-items:center}
h1,h2,p{margin:0;font-weight:600}h1{font-size:var(--set-fs-stage)}h2{font-size:var(--set-fs-group);margin-top:var(--set-stage-gap)}
section,.usage-lines{display:grid;grid-template-columns:minmax(0,1fr);gap:var(--set-card-gap)}
.row{background:var(--set-surface-card);border:var(--set-border-card);border-radius:var(--set-radius-card);padding:var(--set-card-pad);font-size:var(--set-fs-nav)}
.confirm{display:flex;align-items:center;gap:var(--set-card-gap);flex-wrap:wrap;flex-basis:100%;padding:var(--set-inset-pad);border-radius:var(--set-radius-inset);background:var(--set-surface-inset)}
.row span{flex:1 1 160px;min-width:0}b{font-weight:600}
p,.grid a{color:var(--muted);font-size:var(--set-fs-meta);font-weight:400}
.row p.join-warn{color:var(--warn)}.confirm .field{flex:1 1 100%}
.row a,.mast>a:hover{color:var(--blue)}.row a:hover,.mast>a:hover{text-decoration:underline}
label{display:flex;align-items:center;gap:6px}.field{display:grid;flex:1 1 190px;min-width:0;color:var(--soft);font-size:var(--set-fs-meta)}
.field input{width:100%;min-width:0;font-size:var(--set-fs-body)}.row code{flex-basis:100%;color:var(--muted)}
.row.editor{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,240px),1fr));align-items:end}
.editor>span,.editor>code,.editor>.confirm,.editor>p,.editor>button{grid-column:1/-1}
.editor>button{justify-self:end}
.editor .field{grid-template-columns:minmax(0,1fr)}
.editor .field :is(select,input){width:100%;min-width:0;min-height:34px;font-size:var(--set-fs-body)}
.row[hidden],.row [hidden]{display:none}
.handover-preview>span{flex-basis:100%;display:grid;gap:6px;font-weight:600}
.handover-preview summary{cursor:pointer;font-weight:400;color:var(--blue)}
.handover-preview label{margin-right:auto;min-width:0;flex-wrap:wrap}
.handover-preview select{min-width:0}
input.quota{width:7em}input,select{font:inherit;max-width:100%;border:var(--set-border-strong);border-radius:var(--set-radius-control);padding:6px 8px;background:var(--surface);color:var(--text)}
.setting[inert]{opacity:.6}#notice:empty{display:none}#notice{background:var(--ok-soft);color:var(--ok);padding:var(--set-inset-pad);border-radius:var(--set-radius-inset);font-size:var(--set-fs-body)}
#notice[role=alert]{background:var(--bad-soft);color:var(--bad)}
.grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:var(--set-stage-gap)}
.grid a:hover{border-color:var(--accent);background:var(--accent-soft)}
@media(max-width:680px){body{padding:var(--set-stage-gap)}.grid{grid-template-columns:1fr}.grid a{flex-direction:row;align-items:center;justify-content:space-between}.row span{flex-basis:100%}}
</style>
<div class="mast"><div class="brand">{{@brand.home}}</div><b>${title}</b>
<small>${scopes && !scopes.includes("storage") ? "" : mode === "mysql" ? "MySQL" : mode === "postgres" ? "PostgreSQL" : mode === "sqlite" ? "SQLite" : "{{ui.org.console.files}}"}</small>
<a href="/">← {{ui.org.console.back}}</a></div>
<div class="settings-shell"><aside class="settings-nav"><select class="settings-compact" aria-label="${title}"></select>
<nav class="settings-group" aria-label="${title}"></nav></aside>
<main class="settings-stage"><header class="settings-stage-head"><h1></h1>
<a class="act-primary" id="review-join" href="#approvals" hidden></a>
<button class="act" id="refresh">{{ui.org.console.refresh}}</button></header>
<div id="notice" role="status"></div><section class="setting"></section></main></div>
<script>
const zh = ${zh};
const labels = {${Object.entries({ ...CONSOLE_PAGES, ...Object.fromEntries(Object.entries(WORKSPACES).map(([key, [, label]]) => [key, label])) })
    .map(([key, label]) => key+':"{{'+label+'}}"').join(",")}};
const dutyKeys=${JSON.stringify(ADMIN_SCOPES)},allowed=${JSON.stringify(scopes ?? null)};
const pages=Object.fromEntries(Object.entries(labels).filter(([key])=>allowed?allowed.includes(key):!["directory","selection"].includes(key)));
const panel=document.querySelector("section"), notice=document.querySelector("#notice");
function add(parent,tag,text,style){
  const node=document.createElement(tag); if(text!=null)node.textContent=text;if(style)node.className=style;parent.append(node);return node;
}
function link(parent,text,href){const a=add(parent,"a",text); a.href=href;return a}
const compact=document.querySelector(".settings-compact");
const groups=[
  ["{{ui.org.console.group.start}}",["home", "approvals", "organisation"]],
  ["{{ui.org.console.group.team}}",["join", "people", "sessions", "delegations", "identity", "access", "directory", "guests"]],
  ["{{ui.org.console.group.library}}",["skills", "drafts", "catalog", "knowledge", "knowledgeItems", "memory"]],
  ["{{ui.org.console.group.tools}}",["models", "advanced", "selection", "channels", "apps", "extensions", "connections", "credentials"]],
  ["{{ui.org.console.group.infra}}",["boxes", "tickets", "topology", "resources", "quotas", "work", "supervision", "budget"]],
  ["{{ui.org.console.group.ops}}",["assets", "audit", "events", "storage", "system"]],
];
const nav=document.querySelector("nav");
for(const [name,items] of groups){
  const keys=items.filter(k=>Object.hasOwn(pages,k));
  if(!keys.length)continue;
  const options=add(compact,"optgroup");options.label=name;
  if(!allowed)add(nav,"h2",name,"nav-label");
  for(const key of keys){
    link(nav,pages[key],"#"+key).className="settings-item";
    add(options,"option",pages[key]).value=key;
  }
}
compact.onchange=()=>location.hash=compact.value;
function row(text,detail){const r=add(panel,"div",null,"row");const s=add(r,"span");add(s,"b",text);if(detail)add(s,"p",detail);return r}
function pick(r,choices,label){const s=add(r,"select");s.setAttribute("aria-label",label);for(const [id,name] of choices)add(s,"option",name).value=id;return s}
function say(message,error=false){notice.setAttribute("role",error?"alert":"status");notice.textContent=message}
function action(r,label,run,style){
  const b=add(r,"button",label,style||"act");b.onclick=async()=>{
    b.disabled=true;say("");
    try{await run(b)}catch(e){say(e.message,true)}finally{b.disabled=false}
  };
  return b;
}
// A change on its way holds the pane (INV-3846): nothing else on it can be started until it is answered, so two
// answers never race for the notice and a field cannot offer a second save of what the first already changed.
let writing=0;
${REQUEST_FAILURE_JS}
async function api(path,body){
  if(body){writing++;panel.inert=true}
  try{
    const res=await fetch(path.startsWith("/api/")?path:"/api/"+path,{cache:"no-store",headers:{"content-type":"application/json","accept-language":zh?"zh":"en"},
      method:body?"POST":"GET",body:body?JSON.stringify(body):undefined}).catch(requestFailed);
    const data=await res.json().catch(()=>null);
    // Another Admin answered first, or the request changed: the page is read again and says so.
    if(!res.ok&&data?.reread){await draw();throw Error(data.error+(data.decided?" · "+moment(data.decided.at):""))}
    if(!res.ok&&data?.saved){await draw();throw Error(data.error||"{{ui.org.console.saved-only}}")}
    // Access gone: nothing stays on the page. A 403 that says something else, such as codes being off or a sign-in too old for this step, is said as it is.
    const gone=res.status===401||res.status===403&&(!data?.code||data.code==="role-needed");
    if(gone){panel.replaceChildren();throw Object.assign(new Error(String(res.status)),{denied:true})}
    if(!res.ok||!data)throw Error(data?.error||"{{ui.request.unreadable}}");
    return data
  }finally{if(body&&--writing===0)panel.inert=false}
}
const roles=[["driver","{{ui.org.console.member}}"],["viewer","{{ui.org.console.viewer}}"],["admin","{{ui.org.console.admin}}"]];
const moment=at=>new Date(at).toLocaleString(zh?"zh-CN":"en",{dateStyle:"medium",timeStyle:"short"});
let door="", dept="", generation=0;
/** The question beside the button. With a field, what was typed into it is the answer. */
function confirmAction(button,question,field){
  const r=button.parentElement;
  const controls=[...r.querySelectorAll("button,select,input")].filter(c=>!c.disabled);
  for(const c of controls)c.disabled=true;
  const bar=add(r,"div",null,"confirm");
  bar.setAttribute("role","group");bar.setAttribute("aria-label",question);
  add(bar,"span",question);
  let input;
  if(field){
    const box=add(bar,"label",field.label,"field");
    input=add(box,"input");input.maxLength=field.max;
  }
  return new Promise(resolve=>{
    function finish(ok){
      bar.remove();for(const c of controls)c.disabled=false;
      resolve(ok&&{said:input?.value.trim()||""});
    }
    const cancel=add(bar,"button","{{ui.org.console.cancel}}","act");
    cancel.onclick=()=>finish(false);
    bar.onkeydown=e=>{if(e.key==="Escape")finish(false)};
    const proceed=add(bar,"button","{{ui.org.console.confirm}}",button.classList.contains("act-danger")?"act-danger":"act-primary");
    proceed.onclick=()=>finish(true);(input||cancel).focus();
  });
}
async function change(button,path,body,question,field,done,untold){
  const sure=await confirmAction(button,question,field);
  if(!sure){button.disabled=false;button.focus();return}
  if(field&&sure.said)body={...body,[field.name]:sure.said};
  // What came of it is said on the pane it was done on: opened another meanwhile, that one is drawn without it.
  const at=location.hash,result=await api(path,body),told=message=>draw(location.hash===at?message:"");
  if(result.held)return told("{{ui.org.console.sync-needs-review}}"+(pages.approvals?" → "+pages.approvals:""));
  if(result.locked?.length)return told("{{ui.org.console.locked}} "+result.locked.join(", "));
  if(result.restartNeeded)return told("{{ui.org.console.restart}}");
  if(result.told===false&&untold)return told([done,untold].filter(Boolean).join(" "));
  await told(done||(result.asked?"{{ui.org.console.waiting-for-owner-consent}}":"{{ui.org.console.submitted-current-state-below}}"));
}
function peopleView(people,inventory){
  if(!people.length)return add(panel,"p","{{ui.org.console.emptyPeople}}");
  const apply=filterRows();
  for(const p of people){
    const owned=inventory.boxes.filter(b=>b.owner===p.id&&!b.orphaned);
    const r=row(p.name,p.id+" · "+owned.length+(owned.length===1?"{{ui.org.console.one-box}}":"{{ui.org.console.boxes}}"));
    r.dataset.search=p.name+" "+p.id;
    const role=pick(r,roles,p.name);role.value=p.role;
    const save=action(r,"{{ui.org.console.save-role}}",button=>change(button,"admin/role",{id:p.id,previous:p.role,role:role.value},p.name+" → "+role.selectedOptions[0].text+"?"));
    save.disabled=true;role.onchange=()=>{save.disabled=role.value===p.role};
    if(p.self)continue;
    action(r,"{{ui.org.console.sign-out}}",button=>change(button,"principals/logout",{principalId:p.id},p.name+" · "+"{{ui.org.console.end-all-sessions}}"));
    if(!p.lastAdmin)action(r,"{{ui.org.console.offboard}}",button=>offboard(button,p,owned,inventory.people),"act-danger");
  }
  apply();
}
function boxesView({boxes,people}){
  if(!boxes.length)add(panel,"p","{{ui.org.console.no-personal-boxes}}");
  for(const box of boxes){
    const pending=box.handedFrom?.clear==="pending";
    const state=pending?"{{ui.org.console.pending-clear}}":box.transferAsked?"{{ui.org.console.awaiting-consent}}":box.orphaned?"{{ui.org.console.retained}}":box.status;
    const r=row(box.displayName||box.name,box.ownerName+" · "+state);
    if(box.orphaned&&box.pendingRemoval&&box.retained){
      action(r,"{{ui.org.console.finish-retention}}",b=>change(b,"personal-boxes/admin",{action:"keep",id:box.id,expectedOwner:box.owner},box.name+" · {{ui.org.console.finish-retention}}?"));
    }
    if(!box.orphaned&&(box.dataRetained||box.status==="interrupted"||pending)){
      action(r,"{{ui.org.console.recover}}",button=>change(button,"personal-boxes/admin",{action:"recover",id:box.id,expectedOwner:box.owner},box.name+" · {{ui.org.console.recover}}?"));
    }
    if(pending||box.pendingRemoval||box.transferAsked||box.status==="provisioning")continue;
    const options=people.filter(p=>p.eligible&&!p.self&&p.id!==box.owner).map(p=>[p.id,p.name+" · "+p.id]);
    if(!options.length){add(r,"p","{{ui.org.console.no-eligible-recipient}}");continue}
    const select=pick(r,[["","{{ui.org.console.choose-recipient}}"],...options],"{{ui.org.console.recipient}}");
    const transfer=action(r,"{{ui.org.console.transfer}}",button=>change(button,"personal-boxes/admin",{id:box.id,recipient:select.value,action:"transfer",expectedOwner:box.owner},
      (box.ownerCanSignIn?"{{ui.org.console.request-consent}}":"{{ui.org.console.transfer-box}}")+" → "+select.selectedOptions[0].text+"?"));
    transfer.disabled=true;select.onchange=()=>{transfer.disabled=!select.value};
  }
}
const reviewJoin=document.querySelector("#review-join");
// What waits for an Admin, as the menu counts it: people asking to join, held syncs, and the other reviews once they were read.
const waiting={join:0,held:0,other:0,partial:false};
function showWaiting(){
  if(!pages.approvals)return;
  const mine=waiting.join+waiting.held,all=mine+waiting.other;
  const text=pages.approvals+(all?" · "+all:"")+(waiting.partial?" …":"");
  document.querySelector('nav a[href="#approvals"]').textContent=text;
  compact.querySelector('option[value="approvals"]').textContent=text;
  reviewJoin.hidden=compact.value!=="home"||!mine;
  reviewJoin.textContent=reviewJoin.hidden?"":"{{ui.org.console.reviewJoin}} · "+mine;
}
let countRead=0;
async function refreshWaiting(){
  if(document.hidden||writing||!pages.approvals)return;
  const id=generation,read=++countRead;
  try{
    const data=await api("activations?view=count");
    if(id===generation&&read===countRead&&!writing){waiting.join=data.count;waiting.held=data.held;showWaiting()}
  }catch(e){if(id===generation&&read===countRead&&e.denied){waiting.join=waiting.held=0;showWaiting()}}
}
/** On the pages that are about the same people: what waits, and the one page it is answered on. */
function requestsPointer(data){
  for(const [n,text] of [[data.requests.length,"{{ui.org.console.join.pointer}}"],[data.held.length,"{{ui.org.console.join.heldPointer}}"]])
    if(n)link(row(text.replace("{n}",n)),pages.approvals+" →","#approvals");
}
async function requestsView(id){
  const data=await api("activations?view=requests");
  if(id!==generation)return;
  waiting.join=data.requests.length;waiting.held=data.held.length;showWaiting();
  add(panel,"h2","{{ui.org.console.joinRequests}}"+(data.requests.length?" · "+data.requests.length:""));
  if(data.requests.length)data.requests.forEach(joinRequest);else add(panel,"p","{{ui.org.console.join.none}}");
  if(data.held.length){
    add(panel,"h2","{{ui.org.console.join.held}} · "+data.held.length);
    data.held.forEach(heldSync);
  }
  add(panel,"h2","{{ui.org.console.join.others}}");
  await approvalCenter(id,false);
}
/** A sync that was not believed: who it would sign out. Nobody was changed, so anybody who has left still gets in until an Admin answers. */
function heldSync(held){
  const reasons={empty:"{{ui.next.directory.held.empty}}",halved:"{{ui.next.directory.held.halved}}",many:"{{ui.next.directory.held.many}}"};
  const roleNames=Object.fromEntries(roles),n=held.people.length,words=text=>text.replace("{n}",n).replace("{channel}",()=>held.channel);
  const item=row(words("{{ui.org.console.join.held-title}}")),facts=item.firstChild;
  item.dataset.heldSync="1";
  add(facts,"p",moment(held.at)+" · "+reasons[held.reason]);
  add(facts,"p","{{ui.org.console.join.held-means}}","join-warn");
  const named=p=>p.name+(p.role?" ("+roleNames[p.role]+")":"");
  add(facts,"p",held.people.slice(0,8).map(named).join(zh?"、":", "));
  if(n>8){const more=add(facts,"details");add(more,"summary","{{ui.org.console.join.held-more}}".replace("{n}",n-8));add(more,"p",held.people.slice(8).map(named).join(zh?"、":", "))}
  const body={channelId:held.channelId,previousHold:held.at,subjects:held.people.map(x=>x.subject)};
  action(item,"{{ui.next.directory.heldDismiss}}",b=>change(b,"activations/held/dismiss",body,"{{ui.org.console.join.held-keep-sure}}",null,"{{ui.org.console.join.held-kept}}"));
  action(item,"{{ui.next.directory.heldConfirm}}",b=>change(b,"activations/held/confirm",body,words("{{ui.org.console.join.held-sure}}"),null,words("{{ui.org.console.join.held-ended}}")),"act-danger");
}
const gives={now:"{{ui.org.console.join.sandbox-now}}","first-use":"{{ui.org.console.join.sandbox-first-use}}",self:"{{ui.org.console.join.sandbox-self}}",kept:"{{ui.org.console.join.sandbox-kept}}",
  unlisted:"{{ui.org.console.join.sandbox-unlisted}}",none:"{{ui.org.console.join.sandbox-none}}"};
/** One request with what there is to decide it by: who they are, whether the directory knows them, and what became of them here before. */
function joinRequest(p){
  const name=p.name||p.subject,past=p.earlier||{};
  const item=row(name),facts=item.firstChild,level=pick(item,roles.slice(0,2),"{{ui.org.console.join.role}} · "+name);
  item.dataset.joinRequest="1";
  const place=[...(p.departments||[]),p.title].filter(Boolean).join(" · ");
  if(place)add(facts,"p",place);
  if(p.namesake)add(facts,"p","{{ui.org.console.join.namesake}}".replace("{id}",()=>p.subject),"join-warn");
  add(facts,"p","{{ui.org.console.join.asked}}".replace("{channel}",p.channel).replace("{when}",moment(p.at)));
  const warn=text=>add(facts,"p",text,"join-warn"),untold="{{ui.org.console.join.not-told}}".replace("{channel}",()=>p.channel);
  if(p.adminsTold===false)add(facts,"p","{{ui.org.console.join.admins-not-told}}");
  if(!p.directory)add(facts,"p","{{ui.org.console.join.no-directory}}");
  else if(!p.listed)warn("{{ui.org.console.join.not-listed}}");
  const by=x=>x.by?"{{ui.org.console.join.by}}".replace("{by}",x.by):"";
  if(past.removed)warn((past.removed.at?"{{ui.org.console.join.removed}}".replace("{when}",moment(past.removed.at)):"{{ui.org.console.join.removed-before}}")+by(past.removed));
  if(past.left)warn("{{ui.org.console.join.left}}".replace("{when}",moment(past.left.at)));
  if(past.refused){
    const often=past.refused.times>1?"{{ui.org.console.join.refused-times}}".replace("{n}",past.refused.times):"{{ui.org.console.join.refused}}";
    warn(often.replace("{when}",moment(past.refused.at))+by(past.refused)+(past.refused.reason?"{{ui.org.console.join.reason}}".replace("{reason}",()=>past.refused.reason):""));
  }
  const target={channelId:p.channelId,subject:p.subject,requestedAt:p.at};
  const means=()=>level.value==="viewer"?"{{ui.org.console.join.viewer}}":[gives[p.gives?.sandbox],p.gives?.team?"{{ui.org.console.join.team}}":""].filter(Boolean).join(" ");
  const words=text=>text.replace("{role}",level.selectedOptions[0].text).replace("{name}",()=>name);
  action(item,"{{ui.org.console.approve}}",b=>change(b,"activations/person",{...target,role:level.value},
    [words("{{ui.org.console.join.approve-sure}}"),means()].filter(Boolean).join(" "),null,words("{{ui.org.console.join.approved}}"),untold),"act-primary");
  action(item,"{{ui.org.console.join.decline}}",b=>change(b,"activations/dismiss",target,words("{{ui.org.console.join.decline-sure}}"),
    {name:"reason",label:"{{ui.org.console.join.decline-reason}}",max:300},words("{{ui.org.console.join.declined}}"),untold));
}
function onboard(d,list,invites){
  const r=row("{{ui.org.console.invite-a-member}}",invites?"{{ui.org.console.one-time-code-valid-for-minutes}}":"{{ui.org.console.invites-off}}");
  if(invites){
    const role=pick(r,roles.slice(0,2),"{{ui.org.console.role}}");
    action(r,"{{ui.org.console.create-invite}}",async()=>{
      const data=await api("channels/invite",{role:role.value,minutes:15});
      const out=add(r,"code",data.code);setTimeout(()=>out.remove(),60000);
    },"act-primary");
  }else if(pages.access)link(r,pages.access+" →","#access");
  add(panel,"h2","{{ui.org.console.company-directory}}");
  const dir=row("{{ui.org.console.identity-provider}}");link(dir,pages.identity,"#identity");
  if(!d.channelId)return;
  const source=pick(dir,d.doors.map(x=>[x.channelId,x.name]),"{{ui.org.console.directory}}");source.value=d.channelId;
  source.onchange=()=>{door=source.value;dept="";draw()};
  action(dir,"{{ui.org.console.sync}}",button=>change(button,"directories/sync",{channelId:d.channelId},"{{ui.org.console.apply-directory-changes}}"));
  const branch=pick(dir,[["","{{ui.org.console.department}}"],...d.departments.map(x=>[x.vendorId,x.name])],"{{ui.org.console.department-label}}");branch.value=dept;
  branch.onchange=()=>{dept=branch.value;draw()};
  for(const p of list||[]){
    if(p.state==="asked")continue;
    const item=row(p.name||p.subject,p.state||"{{ui.org.console.requested}}");
    if(p.state==="active")continue;
    const level=pick(item,roles.slice(0,2),p.name);
    action(item,"{{ui.org.console.activate}}",button=>change(button,"activations/person",{channelId:d.channelId,subject:p.subject,role:level.value},(p.name||p.subject)+" → "+level.selectedOptions[0].text+"?"));
  }
}
function storageView(data){
  const name={legacy:"{{ui.org.console.files}}",sqlite:"SQLite",postgres:"PostgreSQL",mysql:"MySQL"}[data.backend];
  row("{{ui.org.console.backend}}",name);
  if(data.counts){
    row("{{ui.org.console.schema}}",data.schema);
    for(const [key,label] of [["members","{{ui.org.console.member-count}}"],["boxes","{{ui.org.console.sandbox-count}}"],["epochs","{{ui.org.console.epochs}}"],["provisions","{{ui.org.console.provisions}}"]]){
      add(row(label),"b",String(data.counts[key]),"gateway-kpi");
    }
    for(const [key,label] of [
      ["org_usage","{{ui.org.console.usage-rows}}"],["org_usage_history","{{ui.org.console.history-rows}}"],
      ["org_budget_events","{{ui.org.console.budget-rows}}"],["org_security_events","{{ui.org.console.security-rows}}"],
      ["org_asset_events","{{ui.org.console.asset-rows}}"],["org_config_events","{{ui.org.console.config-rows}}"],
      ["org_channels","{{ui.org.console.channel-rows}}"],["org_model_settings","{{ui.org.console.model-rows}}"],
      ["org_box_quotas","{{ui.org.console.quota-rows}}"]
    ])if(key in data.counts)add(row(label),"b",String(data.counts[key]),"gateway-kpi");
  }else add(panel,"p","{{ui.org.console.legacy-note}}");
  add(panel,"h2","{{ui.org.console.maintenance}}");
  add(panel,"p","{{ui.org.console.storage-note}}");
  add(panel,"code","lumenbox org-db status");
}
let filter="";
function filterRows(){
  const input=add(panel,"input",null,"settings-nav-search");
  input.type="search";input.placeholder="{{ui.org.console.search}}";input.value=filter;
  input.setAttribute("aria-label",input.placeholder);
  const empty=add(panel,"p","{{ui.org.console.no-results}}");
  input.oninput=()=>{
    filter=input.value;
    const key=filter.trim().toLowerCase();
    let visible=0;
    for(const r of panel.querySelectorAll("[data-search]")){
      r.hidden=!r.dataset.search.toLowerCase().includes(key);
      if(!r.hidden)visible++;
    }
    empty.hidden=visible>0;
  };
  return input.oninput;
}
function quotasView(data){
  const unlimited="{{ui.org.console.unlimited}}",inherit="{{ui.org.console.inherit}}";
  function editor(label,detail,old,field,id){
    const r=row(label,detail),input=add(r,"input",null,"quota");
    input.inputMode="numeric";input.value=old===null?"":String(old);
    input.placeholder=id===undefined?unlimited:inherit;
    input.setAttribute("aria-label",label);
    const value=()=>input.value.trim()===""?null:Number(input.value.trim());
    const save=action(r,"{{ui.next.settings.save}}",button=>{
      if(!/^[0-9]{0,2}$/.test(input.value.trim())){input.focus();say("{{ui.next.boxset.quotaRange}}",true);return}
      const next=value(),body={previousQuota:old,[field]:id===undefined?next:{[id]:next}};
      return change(button,"quotas",body,label+" · "+(old??input.placeholder)+" → "+(next??input.placeholder)+"?");
    });
    save.disabled=true;input.oninput=()=>{save.disabled=value()===old};
    return r;
  }
  add(panel,"p","{{ui.next.boxset.quotasNote}}");
  editor("{{ui.next.boxset.quotaAll}}","{{ui.org.console.default-note}}",data.personalBoxQuota,"personalBoxQuota");
  if(!data.departments.length&&!data.people.length)return add(panel,"p","{{ui.org.console.emptyQuotas}}");
  if(data.departments.some(d=>d.retained))add(panel,"p","{{ui.org.console.retainedDepartments}}");
  const apply=filterRows();
  for(const d of data.departments){
    const detail=["{{ui.next.boxset.quota.department}}",d.channelId,d.vendorId].filter(Boolean).join(" · ");
    const r=editor(d.name,detail,d.override,"departmentBoxQuotas",d.key);
    r.dataset.search=d.name+" "+detail;
  }
  for(const p of data.people){
    const detail=p.id+" · {{ui.org.console.held}} "+p.held+" · {{ui.org.console.effective}} "+(p.quota??unlimited);
    const r=editor(p.name,detail,p.override,"personBoxQuotas",p.id);
    r.dataset.search=p.name+" "+p.id;
  }
  apply();
}
${ORG_SETTINGS_JS}
${ORG_OPERATIONS_JS}
${ADMIN_WORKSPACE_JS}
async function draw(message=""){
  const moved=movedPages[location.hash.slice(1)];
  if(moved&&pages[moved])history.replaceState(null,"","#"+moved);
  const id=++generation,key=Object.hasOwn(pages,location.hash.slice(1))?location.hash.slice(1):Object.keys(pages)[0];
  compact.value=key;
  reviewJoin.hidden=true;
  showWaiting();
  document.querySelector("h1").textContent=pages[key];
  for(const a of document.querySelectorAll("nav a"))if(a.hash==="#"+key)a.setAttribute("aria-current","page");else a.removeAttribute("aria-current");
  panel.replaceChildren();say(message);
  try{
    if(workspaces.includes(key))return openEditor(key);
    if(key==="approvals")return await requestsView(id);
    if(!["home","join"].includes(key))refreshWaiting();
    if(key==="knowledge")return await knowledgeView(id);
    if(key==="join"){
      const data=await api("activations?view=requests");
      if(id!==generation)return;
      waiting.join=data.requests.length;waiting.held=data.held.length;showWaiting();
      requestsPointer(data);
    }
    if(key==="home"){add(panel,"h2",pages.approvals);await approvalCenter(id,true);}
    if(id!==generation)return;
    const settings={tickets:["admin/handovers",ticketsView],sessions:["admin/sessions",sessionsView],directory:["directories",directoryView],selection:["admin/selection",selectionView],
      delegations:["admin/delegations",delegationView],identity:["admin/identity",identityView],models:["config",modelsView]};
    if(settings[key]){
      const [path,show]=settings[key],data=await api(path);
      if(id===generation){
        if(key==="identity"&&pages.channels)link(panel,pages.channels+" →","#channels");
        if(key==="models"&&pages.advanced)link(panel,pages.advanced+" →","#advanced");
        show(data);
        // Below who signs in and where: the code phones scan, and the company's directory with who in it may come in.
        if(key==="identity"){add(panel,"h2","{{ui.org.console.directoryAndCode}}");openEditor("enrol","{{ui.org.console.directoryAndCode}}")}
      }
      return;
    }
    if(key==="quotas"||key==="storage"){
      const data=await api(key==="storage"?"admin/storage":"quotas");
      if(id===generation)(key==="storage"?storageView:quotasView)(data);
      return;
    }
    if(key==="organisation"){
      const [got,roster]=await Promise.all([api("installation"),api("people")]);
      if(id===generation)organisationView(got.identity,roster.people.length);
      return;
    }
    const related={people:"access",join:"identity",assets:"skills",boxes:"resources",budget:"access"};
    if(pages[related[key]])link(panel,pages[related[key]]+" →","#"+related[key]);
    if(key==="budget")return await budgetView(id);
    if(key==="assets")return await assetView(id);
    if(key==="work")return await workView(id);
    if(key==="join"){
      const [d,team]=await Promise.all([api("activations?channelId="+encodeURIComponent(door)),api("people")]);
      const list=[];
      if(dept)for(;;){
        const page=await api("activations/people?channelId="+encodeURIComponent(d.channelId)+"&department="+encodeURIComponent(dept)+"&offset="+list.length);
        list.push(...page.people);if(!page.people.length||list.length>=page.total||id!==generation)break;
      }
      if(id===generation)onboard(d,dept?list:null,team.invitesEnabled);return
    }
    const [roster,inventory]=await Promise.all([api("people"),api("personal-boxes/admin")]);if(id!==generation)return;
    if(key==="people")return peopleView(roster.people,inventory);
    if(key==="boxes")return boxesView(inventory);
    const grid=add(panel,"div",null,"grid");
    for(const [key,label,count] of [
      ["people",pages.people,roster.people.length],
      ["boxes","{{ui.org.console.sandbox-count}}",inventory.boxes.length],
      ["boxes","{{ui.org.console.retained}}",inventory.boxes.filter(b=>b.orphaned).length],
    ]){
      const card=link(grid,label,"#"+key);card.className="gateway-card";
      add(card,"b",count,"gateway-kpi");
    }
    if(roster.disk)row(pages.storage,roster.disk.percent+"% · "+new Date(roster.disk.checkedAt).toLocaleString());
    if(roster.ledger?.failing||roster.ledger?.pending||roster.ledger?.lost)
      row("{{ui.org.console.health}}",[roster.ledger.failing?.reason,"{{ui.org.console.pending}} "+roster.ledger.pending,"{{ui.org.console.lost}} "+roster.ledger.lost].filter(Boolean).join(" · "));
    const attention=inventory.boxes.filter(b=>b.orphaned||b.handedFrom?.clear==="pending"||b.pendingRemoval);
    link(row(pages.tickets,attention.length+" {{ui.org.console.review}}"),pages.tickets,"#tickets");
    const operations=row(pages.work);
    link(operations,pages.work,"#work");link(operations,pages.budget,"#budget");link(operations,pages.assets,"#assets");
    add(panel,"h2","{{ui.org.console.getting-started}}");
    link(row("{{ui.org.console.identity-and-sign-in}}"),"{{ui.org.console.open-settings}}","#identity");
    link(row("{{ui.org.console.models-and-providers}}"),"{{ui.org.console.open-settings}}","#models");
    link(row("{{ui.org.console.boxes-and-quotas}}"),pages.quotas,"#quotas");
    link(row("{{ui.org.console.enrol-your-team}}"),pages.join,"#join");
    link(row("{{ui.org.console.check-ownership}}"),pages.boxes,"#boxes");
  }catch(e){if(id===generation)say(e.message,true)}
}
if(pages.approvals){
  window.addEventListener("focus",refreshWaiting);
  setInterval(refreshWaiting,30000);
  document.querySelector('nav a[href="#approvals"]').onclick=()=>{if(location.hash==="#approvals"&&!writing)draw()};
}
document.querySelector("#refresh").onclick=()=>draw();window.onhashchange=()=>{filter="";draw()};draw();
</script></html>`, locale);
}

export function readyStatus() {
  databaseAt(agentboxHome())?.checkReady();
  return { ready: true };
}

export function readConfiguredRates(home: string): Rates {
  try { return JSON.parse(readFileSync(join(home, "config.json"), "utf8")).rates ?? {}; }
  catch { return {}; }
}

export function adminIdentity(
  address: { publicUrl: string; publicUrlLocked: boolean; feishuCallbackTemplate?: string },
  records: readonly { id: string; type: string; name?: string }[],
  credentialsSet: (record: { id: string; type: string }) => boolean,
  channels: readonly { name: string; connection?: string }[] = [],
) {
  // A channel goes by its record's id; one that was started and is still trying is not connected.
  const connected = (r: { id: string }) => channels.some(c => c.name === r.id && c.connection === "connected");
  return {
    ...address,
    publicUrlLocal: isLoopbackHost(URL.parse(address.publicUrl)?.hostname, { subdomains: true }),
    records: records.map(r => ({ id: r.id, type: r.type, name: r.name, credentialsSet: credentialsSet(r), connected: credentialsSet(r) && connected(r) })),
  };
}
