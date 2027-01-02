/** Admin owns navigation. Shared editors run in a same-origin document with no chat boot or event stream. */
export const WORKSPACES = {
  skills: ["skills", "ui.org.console.library"],
  catalog: ["organisation","ui.next.shcat.adminTitle"],
  memory: ["team","ui.org.console.teamMemory"],
  knowledgeItems: ["memory","ui.next.memory.tab.org"],
  enrol: ["organisation","ui.org.console.panel.enrol"],
  access: ["team","ui.org.console.panel.access"],
  credentials: ["vault","ui.org.console.panel.credentials"],
  apps: ["doors","ui.next.apps.title"],
  channels: ["doors","ui.org.console.panel.channels"],
  connections: ["organisation","ui.org.console.panel.connections"],
  advanced: ["model","ui.org.console.panel.advanced"],
  resources: ["boxes","ui.org.console.panel.resources"],
  topology: ["topology","ui.org.console.panel.topology"],
  supervision: ["supervision","ui.org.console.panel.supervision"],
  guests: ["guests","ui.org.console.panel.guests"],
  extensions: ["skills","ui.org.console.panel.extensions"],
  diagnostics: ["system","ui.org.console.panel.diagnostics"],
  audit: ["audit","ui.org.console.audit"],
  events: ["audit","ui.org.console.panel.events"],
} as const;

export const ADMIN_WORKSPACE_JS = `
const workspaces=${JSON.stringify(Object.keys(WORKSPACES))};
function openEditor(key){
  const url=new URL("/",location.origin);
  url.searchParams.set("adminPanel",key);
  url.searchParams.set("lang",zh?"zh":"en");
  if(key==="skills"){
    const q=new URLSearchParams(location.search);
    for(const k of ["orgOffer","digest"])if(q.has(k))url.searchParams.set(k,q.get(k));
  }
  const frame=add(panel,"iframe");
  frame.title=pages[key];frame.name="org-editor";frame.src=url.href;
  frame.onload=()=>{
    const doc=frame.contentDocument;
    if(!doc?.querySelector("[data-admin-editor]"))return;
    const size=()=>frame.style.height=Math.ceil(doc.body.getBoundingClientRect().height+12)+"px";
    new ResizeObserver(size).observe(doc.body);size();
  };
}
const queues=[
  ["skills","org-skills","waiting"],
  ["catalog","org-catalog","pending"],
  ["memory","memory/team-review","pending"],
  ["knowledge","/api/org-knowledge/review","pending"]
];
/** What waits for an Admin, a line each. On the Overview also the people asking to join and the held syncs, which the Requests page answers itself. */
async function approvalCenter(id,overview){
  const results=await Promise.allSettled([...queues.map(([,path])=>api(path)),...(overview?[api("activations?view=count")]:[])]);
  if(id!==generation)return;
  if(results.some(r=>r.status==="rejected"&&r.reason?.denied))throw new Error("{{ui.next.set.adminOnly}}");
  const line=(name,key,n)=>link(row(name,typeof n==="number"?"{{ui.org.console.waiting}} · "+n:"{{ui.next.ask.retry}}"),pages[key]+" →","#"+key);
  if(overview){
    const mine=results[queues.length].value;
    if(mine){waiting.join=mine.count;waiting.held=mine.held}
    line("{{ui.org.console.joinRequests}}","approvals",mine?.count);
    line("{{ui.org.console.join.held}}","approvals",mine?.held);
  }
  waiting.other=0;waiting.partial=false;
  queues.forEach(([key,,field],index)=>{
    const value=results[index].value?.[field],n=Array.isArray(value)?value.length:value;
    if(typeof n==="number")waiting.other+=n;else waiting.partial=true;
    line(pages[key],key,n);
  });
  showWaiting();
}
`;

export const SETTING_EDITOR_JS = `
var orgEditor="";
function inOrganisationApp(){
  return !orgEditor && isOrganisation() && canOperateInstallation();
}
function adminDestination(key,tab){
  if(!inOrganisationApp())return "";
  var place={organisation:"home",team:"access",model:"advanced",audit:"audit",guests:"guests",topology:"topology"}[key];
  if(key==="boxes" && tab==="environment")place="resources";
  var oldTarget=location.hash.slice(1);
  if(key==="team" || key==="organisation"){
    var aliases={"org-admin-people":"people","org-admin-skills":"skills","org-admin-tokens":"access","org-access":"topology","org-admin-audit":"audit","org-admin-boxes":"resources"};
    if(Object.hasOwn(aliases,oldTarget))place=aliases[oldTarget];
  }
  var params=new URLSearchParams(location.search),q=new URLSearchParams();
  if(params.has("orgOffer") && (key==="organisation" || key==="team" || key==="skills")){
    place="skills";q.set("orgOffer",params.get("orgOffer"));
    if(params.has("digest"))q.set("digest",params.get("digest"));
  }
  if(!place)return "";
  if(params.has("lang"))q.set("lang",params.get("lang"));
  return "/admin"+(q.toString()?"?"+q.toString():"")+"#"+place;
}
function adminShortcut(view,key){
  var a=el("a","act",t("ui.org.console.open"));
  a.href="/admin#"+key;a.target="_blank";a.rel="noopener";view.appendChild(a);
}
function renderReviewDraft(view,params){
  if(!canOperateInstallation())return;
  if(orgSkills.offers===null){
    if(!orgSkills.loading)loadOrgSkills();
    view.appendChild(el("p","why",t("ui.next.auto.reading")));return;
  }
  if(!orgSkills.offers){view.appendChild(orgSkillsRetry());return;}
  var offer=orgSkills.offers.find(function (o){return o.id===params.get("reviewDraft")&&o.digest===params.get("digest");});
  if(offer && offer.check.ok)view.appendChild(offerReviewBlock(offer));
  else view.appendChild(el("p","why",t("ui.next.orgSkills.reviewGone")));
}

function startOrgEditor(){
  if(window.parent===window || window.frameElement?.name!=="org-editor")return false;
  var key=new URLSearchParams(location.search).get("adminPanel");
  var routes=${JSON.stringify(Object.fromEntries(Object.entries(WORKSPACES).map(([k,[pane]])=>[k,pane])))};
  if(!Object.hasOwn(routes,key))return false;
  var view=$("view");
  document.body.dataset.adminEditor=key;
  document.body.appendChild(view);
  view.textContent=t("ui.next.auto.reading");
  Promise.all([getJson("/api/me"),getJson("/api/setup")]).then(function (got) {
    settings.me=got[0];settings.setup=got[1];
    // Audit is also read by a member given that duty; what of it they get is the server's to say.
    var mayOpen=canOperateInstallation() || (key==="audit" && settings.me.delegatedAdmin);
    if(!mayOpen || !isOrganisation())throw new Error(t("ui.next.orgSkills.reviewPermission"));
    orgEditor=key;selectView("settings",routes[key]);
    editsStart();
    if(key==="memory")loadLimits();
    if(key==="apps")appsUi.installation=true;
    if(key==="channels")doorsTab="chat";
    if(key==="resources")boxSet.tab="overview";
    if(key==="supervision")supervision.tab="watchdog";
    if(key==="events")auditView.tab="sandbox";
    if(key==="extensions")skillsUi.tab="extensions";
    if(key==="knowledgeItems")memory.tab="org";
    return Promise.all([sliceRead("state"),sliceRead("boxes")]);
  }).then(function(){render();},function(error){view.textContent=error.message;});
  return true;
}
function renderOrgEditor(){
  var view=$("view"), kept=keepEdits(view);
  view.replaceChildren();
  if(orgEditor==="skills")view.appendChild(orgSkillsBlock() || el("p","empty",t("ui.next.auto.reading")));
  else if(orgEditor==="catalog")renderOrgCatalogAdminBlock(view);
  else if(orgEditor==="memory")view.appendChild(memoryReviewBlock() || el("p","empty",limits.error || t("ui.next.auto.reading")));
  else if(orgEditor==="channels" && doors.data) {
    [knocksBlock(),contactsBlock(),channelsBlock(chatChanUi.summary?.channels)].forEach(function (b){if(b)view.appendChild(b);});
  }
  else if(orgEditor==="connections")renderOrgConnectorsAdminBlock(view);
  else if(orgEditor==="diagnostics")view.appendChild(diagnosticsBlock() || el("p","empty",t("ui.next.auto.reading")));
  else renderSettingsPaneContent(view,settings.pane,true);
  restoreEdits(view,kept);
  if(typeof focusOrganisationTarget==="function")focusOrganisationTarget(view);
}
`;
export const SETTING_EDITOR_CSS = `
html:has(body[data-admin-editor]),body[data-admin-editor]{display:block;min-height:0;height:auto;overflow:auto}
body[data-admin-editor]>:not(#view,#toast,dialog){display:none}
body[data-admin-editor]>#view{display:block;overflow:visible;height:auto;min-height:0;padding:0}
body[data-admin-editor] .setting{margin:0 auto 12px;max-width:none}
body[data-admin-editor] pre,[data-org-skills] pre{white-space:pre-wrap;overflow-wrap:anywhere;max-height:24rem;overflow:auto}
`;
