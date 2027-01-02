export const ORG_OPERATIONS_JS = `
function routineKindLabel(kind){
  return ({once:"{{ui.org.console.once}}",schedule:"{{ui.next.auto.kind.schedule}}",message:"{{ui.next.auto.kind.message}}",webhook:"{{ui.next.auto.kind.webhook}}"})[kind]||kind;
}
function agentNames(boxes,agents=[]){
  const names=new Map(),counts=new Map();
  for(const b of boxes)for(const [i,id] of (b.agentIds||[]).entries()){
    const label=[b.agents?.[i],b.name,b.ownerName].filter(Boolean).join(" · ");
    names.set(id,label);
  }
  for(const a of agents)if(a.name&&!names.has(a.id))names.set(a.id,a.name);
  for(const label of names.values())counts.set(label,(counts.get(label)||0)+1);
  return id=>counts.get(names.get(id))>1?names.get(id)+" · "+id:names.get(id)||id;
}
async function offboard(button,p,owned,people){
  const id=generation, boxes=owned.map(b=>b.id);
  const data=await api("admin/operations").catch(()=>null);
  if(id!==generation)return;
  const agents=data?.agents.filter(a=>boxes.includes(a.box));
  const routines=data?.routines.filter(a=>boxes.includes(a.box));
  const ok=confirmAction(button,p.name+" · {{ui.org.console.confirm-removal}}");
  const bar=button.parentElement.querySelector(".confirm"),info=bar.firstChild;
  bar.classList.add("handover-preview");
  const counts=(...pairs)=>pairs.map(([label,n])=>label+" "+n).join(" · ");
  add(info,"p",counts(["{{ui.org.console.logins}}",p.identities.length],["{{ui.org.console.credentials}}",p.credentials],["{{ui.org.console.devices}}",p.devices]));
  if(owned.length)add(info,"p","{{ui.org.console.sandbox-count}} · "+owned.map(b=>b.name).join(", "));
  if(data){
    const more=add(info,"details");
    add(more,"summary",counts(["{{ui.org.console.agents}}",agents.length],["{{ui.org.console.routines}}",routines.length],
      ["{{ui.org.console.in-flight}}",agents.flatMap(a=>a.turns).length]));
    const name=agentNames(owned);
    for(const a of agents)add(more,"p",name(a.id)+" · {{ui.org.console.in-flight}} "+a.turns.length);
    for(const x of routines)add(more,"p",[x.slug,routineKindLabel(x.kind),name(x.runner),x.paused?"{{ui.org.console.paused}}":""].filter(Boolean).join(" · "));
  }else add(info,"p","{{ui.org.console.unknown-work}}");
  add(info,"p","{{ui.org.console.review-access}}");
  const options=people.filter(x=>x.eligible&&!x.self&&x.id!==p.id).map(x=>[x.id,x.name+" · "+x.id]);
  const target=boxes.length?add(bar,"label","{{ui.org.console.recipient}}"):null;
  const to=target?pick(target,[["","{{ui.org.console.retain}}"],...options],"{{ui.org.console.recipient}}"):null;
  if(target)bar.insertBefore(target,bar.querySelector("button"));
  if(!await ok){
    button.disabled=false;button.focus();return;
  }
  if(id!==generation)return;
  const recipient=to?.value;
  try{
    await api("principals/remove",{principalId:p.id,previousRole:p.role,previousIdentities:p.identities,handover:true,
      disposition:{action:recipient?"transfer":"keep",recipient,boxIds:boxes}});
  }catch(e){if(id===generation)await draw();throw e}
  if(id===generation)await draw("{{ui.org.console.access-ended}}");
}
function ticketsView(tickets){
  const state={missing:"{{ui.org.console.missing}}",retained:"{{ui.org.console.retained}}",pending:"{{ui.org.console.pending-clear}}",
    cleared:"{{ui.org.console.cleared}}",review:"{{ui.org.console.review}}"};
  if(!tickets.length)add(panel,"p","{{ui.org.console.no-records}}");
  for(const t of tickets){
    const r=row(t.person+" · "+(t.complete?"{{ui.org.console.completed}}":t.revoked?"{{ui.org.console.revoked}}":state.review),
      [new Date(t.at).toLocaleString(),t.by,t.to,t.id].filter(Boolean).join(" · "));
    for(const a of t.assets)add(r.firstChild,"p",a.id+" → "+(a.owner||"—")+" · "+state[a.state]);
    if(!t.complete)link(r,pages.boxes,"#boxes");
    link(r,pages.audit,"#audit");
  }
}
let auditFilters={};
function auditView(){
  const head=row("{{ui.org.console.find-events}}");
  const person=field(head,"{{ui.org.console.person-id}}"),box=field(head,"{{ui.org.console.box-id}}"),kind=field(head,"{{ui.org.console.event-kind}}");
  const from=field(head,"{{ui.org.console.from}}"),to=field(head,"{{ui.org.console.until}}");
  from.type=to.type="datetime-local";
  for(const [key,input] of Object.entries({person,box,kind,from,to})){
    input.value=auditFilters[key]||"";
    input.oninput=()=>{auditFilters[key]=input.value};
  }
  const range=()=>({from:from.value?new Date(from.value).toISOString():"",to:to.value?new Date(to.value).toISOString():""});
  let seq=0;
  async function search(){
    const n=++seq;
    panel.replaceChildren(head);
    const q=new URLSearchParams({person:person.value.trim(),box:box.value.trim(),kind:kind.value.trim(),...range(),limit:"200"});
    const {rows}=await api("audit?"+q);
    if(!head.isConnected||n!==seq)return;
    if(!rows.length)add(panel,"p","{{ui.org.console.no-records}}");
    for(const x of rows){
      const change=x.before||x.after?[x.before||"—",x.after||"—"].join(" → "):x.requestedMode;
      const phase=x.phase==="requested"?"{{ui.next.audit.phase.requested}}":x.phase==="completed"?"{{ui.next.audit.phase.completed}}":"";
      row(x.act,[phase,new Date(x.at).toLocaleString(),x.by,x.person,x.subject,x.boxName||x.box,change,x.act==="activation.dismiss"?x.note:"",x.requestId].filter(Boolean).join(" · "));
    }
    if(rows.length===200)add(panel,"p","{{ui.org.console.narrow}}");
  }
  action(head,"{{ui.next.search.go}}",search);
  if(!allowed)action(head,"{{ui.org.console.export}}",async b=>{
    const windowRange=range();
    if(!windowRange.from||!windowRange.to||from.value>to.value)throw Error("{{ui.org.console.dates}}");
    if(await confirmAction(b,"{{ui.org.console.export-note}}"))
      location.assign((await api("audit/export",windowRange)).url);
  });
  return search();
}
async function workView(id){
  const [data,inventory,{paused}]=await Promise.all([api("admin/operations"),api("personal-boxes/admin"),api("agents/pauses")]);
  if(id!==generation)return;
  const boxes=new Map(inventory.boxes.map(b=>[b.id,b]));
  const name=agentNames(inventory.boxes,data.agents);
  const place=box=>[boxes.get(box)?.ownerName,boxes.get(box)?.name||box].filter(Boolean).join(" · ");
  const pause="{{ui.org.console.pause}}",resume="{{ui.org.console.resume}}";
  const turns=data.agents.flatMap(a=>a.turns.map(t=>({...t,agent:a.id,box:a.box}))).sort((a,b)=>a.at.localeCompare(b.at));
  const turnsByKind={routine:"{{ui.org.console.routines}}",user:"{{ui.org.console.user-turn}}",background:"{{ui.org.console.background-turn}}"};
  const delivery={silent:"{{ui.org.console.quiet}}",attach_next:"{{ui.org.console.attach-next}}",push_now:"{{ui.org.console.push-now}}",pending:"{{ui.org.console.evaluating}}"};
  const review=t=>t.overlap||Date.now()-Date.parse(t.at)>=30*60000;
  const summary=row(turns.length+" {{ui.org.console.in-flight}}",turns.filter(review).length+" {{ui.org.console.review}} · {{ui.org.console.duration}}");
  link(summary,pages.boxes,"#boxes");
  const filterWork=filterRows();
  for(const t of turns){
    const mins=Math.floor((Date.now()-Date.parse(t.at))/60000);
    const r=row(name(t.agent)+" · "+(turnsByKind[t.kind]||t.kind)+" · "+mins+" {{ui.org.console.minutes}} · "+t.tokens.toLocaleString()+" {{ui.org.console.tokens}}",place(t.box));
    if(review(t))add(r.firstChild,"p",t.overlap?"{{ui.org.console.overlap}}":"{{ui.org.console.review}}");
    r.dataset.search=r.textContent+" "+t.agent;
    if(t.stop)action(r,"{{ui.org.console.stop}}",b=>change(b,"admin/stop",t.stop,name(t.agent)+" · "+new Date(t.at).toLocaleString()+" · {{ui.org.console.stop-check}}"),"act-danger");
  }
  add(panel,"h2","{{ui.org.console.routines}} · "+data.routines.length);
  for(const x of data.routines){
    const detail=[place(x.box),name(x.runner),routineKindLabel(x.kind),x.running?"{{ui.org.console.in-flight}}":"",x.paused?"{{ui.org.console.paused}}":"",
      x.last?"{{ui.org.console.last-run}} "+new Date(x.last).toLocaleString():"",x.next?"{{ui.org.console.next-run}} "+new Date(x.next).toLocaleString():"",
      delivery[x.verdict]||x.verdict,x.delivered===false?"{{ui.org.console.failed-send}}":x.delivered?"{{ui.org.console.sent}}":"",
      x.pending?"{{ui.org.console.queued}} "+x.pending:"",x.failures?"{{ui.org.console.failed}} "+x.failures:"",x.unavailable?"{{ui.org.console.review}}":""];
    const r=row(x.slug||routineKindLabel(x.kind),detail.filter(Boolean).join(" · "));
    r.dataset.search=r.textContent+" "+(x.runner||"");
    if(!x.slug)continue;
    const body={slug:x.slug,boxId:x.box},label=x.paused?resume:pause;
    action(r,label,b=>change(b,x.paused?"schedules/resume":"schedules/pause",body,x.slug+" · "+label+"?"));
    const choices=data.agents.filter(a=>a.box===x.box&&a.assignable&&a.id!==x.runner).map(a=>[a.id,name(a.id)]);
    if(!choices.length)continue;
    const to=pick(r,choices,"{{ui.org.console.runner}}");
    action(r,"{{ui.org.console.assign}}",b=>change(b,"schedules/runner",{...body,agentId:to.value},x.slug+" → "+name(to.value)+"?"));
  }
  add(panel,"h2","{{ui.org.console.agents}} · "+data.agents.length);
  for(const a of data.agents){
    const r=row(name(a.id),place(a.box)+" · "+a.turns.length+" {{ui.org.console.in-flight}}");
    const held=Object.hasOwn(paused,a.id);
    const label=held?"{{ui.org.console.resume-agent}}":"{{ui.org.console.pause-agent}}";
    if(held)add(r.firstChild,"p","{{ui.org.console.paused}}");
    r.dataset.search=r.textContent+" "+a.id;link(r,pages.budget,"#budget");
    action(r,label,b=>change(b,held?"agents/resume":"agents/pause",{id:a.id},name(a.id)+" · "+(held?label:"{{ui.org.console.pause-check}}")),held?"act":"act-danger");
  }
  filterWork();
}
async function budgetView(id){
  const [budgets,limits,inventory]=await Promise.all([api("admin/budgets"),api("agents/spend-limits"),api("personal-boxes/admin")]);
  const name=agentNames(inventory.boxes,Object.entries(limits.agents).map(([id,x])=>({id,name:x.name})));
  if(id!==generation)return;
  add(panel,"p","{{ui.org.console.daily-note}}");
  if(budgets.some(x=>x.retained))add(panel,"p","{{ui.org.console.retainedBudgets}}");
  const modes=[["alert","{{ui.org.console.notify}}"],["stop","{{ui.org.console.deny}}"]];
  const save="{{ui.next.settings.save}}",apply=filterRows();
  for(const x of budgets){
    const label=x.name||"{{ui.org.console.organisation}}";
    const percent=x.rule?Math.floor(x.used/x.rule.tokens*100)+"%":"{{ui.org.console.unlimited}}";
    const scope=x.scope.startsWith("person:")?x.scope.slice(7):x.scope.startsWith("department:")?"{{ui.org.console.department-label}}":"";
    const r=row(label,(scope?scope+" · ":"")+x.used.toLocaleString()+" {{ui.org.console.tokens}} · "+percent);
    r.dataset.search=label+" "+x.scope;
    const input=field(r,"{{ui.org.console.daily}}",x.rule?.tokens);
    input.inputMode="numeric";input.placeholder="{{ui.org.console.unlimited}}";
    const mode=pick(r,modes,label);mode.value=x.rule?.mode||"alert";
    const button=action(r,save,b=>{
      const value=input.value.trim(),tokens=Number(value);
      if(value&&(!/^[0-9]+$/.test(value)||!Number.isSafeInteger(tokens)||tokens<=0))throw Error("{{ui.org.console.positive}}");
      const rule=value?{tokens,mode:mode.value}:null;
      return change(b,"admin/budgets",{scope:x.scope,previous:x.rule,rule},
        label+" · "+(x.rule?.tokens??input.placeholder)+" → "+(value?value+" · "+mode.selectedOptions[0].text:input.placeholder)+"?");
    });
    button.disabled=true;
    input.oninput=mode.onchange=()=>{button.disabled=input.value.trim()===String(x.rule?.tokens??"")&&(!x.rule||x.rule.mode===mode.value)};
  }
  const groupRow=row("{{ui.org.console.breakdown}}");
  const group=pick(groupRow,[["model","{{ui.org.console.model}}"],["agent","{{ui.org.console.agents}}"],["work","{{ui.org.console.by-work}}"]],"{{ui.org.console.budget}}");
  const detail=add(panel,"div",null,"usage-lines");
  let read=0;
  async function report(){
    const n=++read;
    detail.replaceChildren();
    try{
      const data=await api("usage-report?group="+group.value+"&from="+(Date.now()-86400000));
      if(n!==read||id!==generation)return;
      if(!data.groups.length)add(detail,"p","{{ui.org.console.no-records}}");
      for(const x of data.groups)add(detail,"p",(x.name||x.value)+" · "+x.tokens.toLocaleString()+" {{ui.org.console.tokens}}");
      if(data.groupsRest?.n)add(detail,"p","{{ui.org.console.others}} · "+data.groupsRest.tokens.toLocaleString()+" {{ui.org.console.tokens}}");
    }catch(e){if(id===generation&&n===read)say(e.message,true)}
  }
  group.onchange=report;
  void report();
  add(panel,"h2","{{ui.org.console.agent-policy}}");
  for(const [agent,x] of Object.entries(limits.agents)){
    const r=row(name(agent),"USD "+x.spent.toFixed(2)+" / "+x.limits.perDay+" · "+x.unpricedTokens+" / "+x.limits.perDayTokens+" {{ui.org.console.unpriced}}");
    r.dataset.search=name(agent)+" "+agent;
    const mode=pick(r,modes,name(agent));mode.value=x.budgetMode;
    const button=action(r,save,b=>change(b,"agents/spend-limits",{id:agent,budgetMode:mode.value},name(agent)+" → "+mode.selectedOptions[0].text+"?"));
    button.disabled=true;mode.onchange=()=>{button.disabled=mode.value===x.budgetMode};
  }
  if(limits.notices?.targets?.length)add(panel,"h2","{{ui.org.console.alerts}}");
  for(const t of limits.notices?.targets||[]){
    const r=row(t.person,t.door);
    r.dataset.search=r.textContent;
    const level=pick(r,[["all","{{ui.org.console.all-notices}}"],["limits","{{ui.org.console.limits-only}}"],["off","{{ui.org.console.off}}"]],t.person);
    level.value=t.level;
    const button=action(r,save,b=>change(b,"agents/spend-limits",{notice:{key:t.key,level:level.value}},t.person+" → "+level.selectedOptions[0].text+"?"));
    button.disabled=true;level.onchange=()=>{button.disabled=level.value===t.level};
  }
  apply();
}
async function assetView(id){
  const [nodes,links,library,knowledge,clients]=await Promise.all([
    api("nodes"),api("org-connectors"),api("org-skills"),api("org-knowledge/review"),api("client-tokens")
  ]);
  if(id!==generation)return;
  const sync=row("{{ui.org.console.library}} · "+library.skills.length,
    "{{ui.org.console.behind}} "+library.boxes.behind+" · {{ui.org.console.offline}} "+library.boxes.offline+" · {{ui.org.console.waiting}} "+library.waiting);
  link(sync,pages.skills+" →","#skills");
  for(const s of library.skills)row(s.name||s.slug,[s.slug,s.version,s.byName].filter(Boolean).join(" · "));
  link(row(pages.knowledge,knowledge.pending.length),pages.knowledge+" →","#knowledge");
  add(panel,"h2","{{ui.org.console.nodes}} · "+nodes.nodes.length);
  const nodeState={connected:"{{ui.nodes.connected}}",offline:"{{ui.nodes.offline}}",revoked:"{{ui.nodes.revoked}}",failed:"{{ui.nodes.failed}}"};
  for(const n of nodes.nodes)row(n.name,n.boxes.map(b=>b.name+" · "+(nodeState[b.state]||b.state)).join(" / "));
  add(panel,"h2","{{ui.org.console.connectors}} · "+links.items.length);
  for(const x of links.items)row(x.name,[x.provider,x.mode,x.secretNeeded?"{{ui.org.console.review}}":""].filter(Boolean).join(" · "));
  add(panel,"h2","{{ui.org.console.clients}} · "+clients.tokens.length);
  for(const t of clients.tokens){
    const r=row(t.label,[t.kind,t.principalId,t.expiresAt].join(" · "));
    action(r,"{{ui.org.console.revoke-credential}}",b=>change(b,"/api/client-tokens/revoke",{id:t.id},t.principalId+" · "+t.label+" · {{ui.org.console.revoke-credential}}?"),"act-danger");
  }
}
async function knowledgeView(id){
  const knowledge=await api("org-knowledge/review");
  if(id!==generation)return;
  link(panel,pages.knowledgeItems+" →","#knowledgeItems");
  add(panel,"h2","{{ui.org.console.knowledge}} · "+knowledge.pending.length);
  for(const item of knowledge.pending){
    const audience=item.readers;
    const scope=audience.kind==="org"?"{{ui.org-knowledge.scope-org}}":audience.kind==="box"?
      audience.boxName+" · "+(audience.members==="everyone"?"{{ui.org-knowledge.scope-org}}":audience.members.join(", ")):"{{ui.org.console.review}}";
    const r=row(item.text,[scope,item.ownerName,item.proposedBy,item.source].filter(Boolean).join(" · "));
    if(item.replaces)add(r.firstChild,"p","{{ui.org.console.replaces}} · "+item.replaces.text);
    for(const [decision,label] of [["approved","{{ui.org.console.approve}}"],["rejected","{{ui.org.console.reject}}"]]){
      if(decision==="approved"&&audience.kind==="nobody")continue;
      action(r,label,b=>change(b,"/api/org-knowledge/review/decide",{version:item.version,decision},label+" · "+scope+"?"));
    }
  }
}
`;
