/** Uses the same write paths as the app. Credential values are write-only. */
export const ORG_SETTINGS_JS = `
function delegationView({people}){
  add(panel,"p","{{ui.org.console.duty-note}}");
  if(!people.length)return add(panel,"p","{{ui.org.console.emptyPeople}}");
  const filter=filterRows();
  for(const p of people){
    const r=row(p.name,p.id);
    r.dataset.search=p.name+" "+p.id;
    const checks=dutyKeys.map(key=>{
      const label=add(r,"label"),c=add(label,"input");c.type="checkbox";c.value=key;c.checked=p.scopes.includes(key);
      label.append(labels[key]);
      return c;
    });
    const selected=()=>checks.filter(c=>c.checked).map(c=>c.value);
    const save=action(r,"{{ui.next.settings.save}}",button=>{
      const scopes=selected();
      return change(button,"admin/delegations",{id:p.id,binding:p.binding,previous:p.scopes,scopes},p.name+" → "+(scopes.map(k=>labels[k]).join(", ")||"{{ui.org.console.revoke}}")+"?");
    });
    save.disabled=true;
    for(const c of checks)c.onchange=()=>{save.disabled=selected().join()===p.scopes.join()};
  }
  filter();
}
function sessionsView({people}){
  if(!people.length)return add(panel,"p","{{ui.org.console.emptyPeople}}");
  const filter=filterRows();
  for(const p of people){
    const r=row(p.name,p.id);
    r.dataset.search=p.name+" "+p.id;
    action(r,"{{ui.org.console.sign-out}}",b=>change(b,"principals/logout",{principalId:p.id},p.name+" · {{ui.org.console.end-all-sessions}}"));
  }
  filter();
}
function directoryView({directories}){
  if(!directories.length)return add(panel,"p","{{ui.org.console.emptyDirectory}}");
  for(const d of directories){
    const when=d.syncedAt?new Date(d.syncedAt).toLocaleString():"";
    const r=row(d.channelId,[when,"{{ui.org.console.member-count}} "+d.people,"{{ui.org.console.department-label}} "+d.departments].filter(Boolean).join(" · "));
    if(d.status==="credentials-missing")add(r,"p","{{ui.org.console.missing}}");
    else action(r,"{{ui.org.console.sync}}",b=>change(b,"directories/sync",{channelId:d.channelId},"{{ui.org.console.apply-directory-changes}}"));
  }
}
function selectionView({provider,current,models}){
  if(!models.length)return add(panel,"p","{{ui.org.console.no-models}}");
  const r=row(provider,"{{ui.org.console.running}} · "+current);
  const menu=pick(r,[...new Set([current,...models])].map(id=>[id,id]),"{{ui.org.console.model}}");
  const save=action(r,"{{ui.next.settings.save}}",b=>change(b,"admin/selection",{provider,previous:current,model:menu.value},current+" → "+menu.value+"?"));
  save.disabled=true;menu.onchange=()=>{save.disabled=menu.value===current};
}
function field(r,title,value="",secret=false){
  const label=add(r,"label",title,"field"),input=add(label,"input");
  input.type=secret?"password":"text";input.autocomplete=secret?"new-password":"off";
  input.spellcheck=false;input.value=value||"";
  return input;
}
function editorRow(title,note){
  const r=row(title,note);r.classList.add("editor");return r;
}
function editorPick(r,choices,label){
  return pick(add(r,"label",label,"field"),choices,label);
}
/** What belongs to the organisation as a whole, and to nobody's own Settings: its name, and how many people see it. */
function organisationView(identity,people){
  const r=row("{{ui.org.console.org-name}}","{{ui.org.console.org-name-note}}".replace("{n}",people));
  const name=field(r,"{{ui.next.mine.nameLabel}}",identity.name);name.maxLength=60;
  const rename=(button,value,shown)=>change(button,"installation/name",{name:value,previous:identity.name},
    "{{ui.org.console.org-name-sure}}".replace("{before}",()=>identity.name).replace("{after}",()=>shown).replace("{n}",people),null,"{{ui.org.console.org-name-done}}");
  const save=action(r,"{{ui.next.mine.saveName}}",b=>rename(b,name.value.trim(),name.value.trim()),"act-primary");
  save.disabled=true;name.oninput=()=>{save.disabled=!name.value.trim()||name.value.trim()===identity.name};
  if(identity.named)action(r,"{{ui.next.mine.defaultName}}",b=>rename(b,null,"{{ui.org.console.org-name-default}}"));
  link(row(pages.identity,"{{ui.org.console.org-identity-note}}"),pages.identity+" →","#identity");
}
function identityView(data){
  const r=row("{{ui.org.console.public-url}}",data.publicUrlLocked?"{{ui.org.console.locked}}":"{{ui.next.doors.publicUrlHint}}");
  const url=field(r,"URL",data.publicUrl);url.disabled=data.publicUrlLocked;url.placeholder=location.origin;
  if(!data.publicUrl&&!url.disabled)action(r,"{{ui.next.doors.publicUrlUseOrigin}}",()=>{url.value=location.origin;url.focus();checkAddress()});
  const warning=add(panel,"p","{{ui.org.console.local-url}}");
  warning.setAttribute("role","status");
  function checkAddress(){
    warning.hidden=!data.publicUrlLocal||url.value.trim()!==data.publicUrl;
  }
  url.addEventListener("input",checkAddress);checkAddress();
  if(!url.disabled)action(r,"{{ui.next.settings.save}}",b=>change(b,"channels/public-url",{publicUrl:url.value.trim()},"{{ui.org.console.public-url}} → "+url.value.trim()+"?"));
  add(panel,"h2","{{ui.org.console.identity-provider}}");
  add(panel,"p","{{ui.org.console.identity-note}}");
  function editor(d){
    const title=d?d.name||d.id:"{{ui.org.console.add-door}}";
    const status=d?.credentialsSet?"{{ui.org.console.present}}":"{{ui.org.console.missing}}";
    const r=editorRow(title,d?status+" · "+(d.connected?"{{ui.org.state.connected}}":"{{ui.org.state.notConnected}}"):"");
    const type=editorPick(r,[["feishu","{{ui.org.console.feishu}}"],["dingtalk","{{ui.org.console.dingtalk}}"]],"{{ui.org.console.identity-provider}}");
    const id=field(r,"ID",d?.id),name=field(r,"{{ui.org.console.name}}",d?.name);
    if(d){type.value=d.type;type.disabled=id.disabled=true}
    const appId=field(r,"{{ui.org.console.app-id}}"),appSecret=field(r,"{{ui.org.console.app-secret}}","",true);
    action(r,"{{ui.next.settings.save}}",async b=>{
      const key=id.value.trim();
      if(!key||(!d&&data.records.some(x=>x.id===key))){say("{{ui.org.console.unique}}",true);id.focus();return}
      const body={id:key,type:type.value,expectedType:d?.type??null,name:name.value.trim(),appId:appId.value.trim(),appSecret:appSecret.value.trim()};
      await change(b,"channels/records",body,type.selectedOptions[0].text+" · "+key+"?");
    });
    if(d&&data.feishuCallbackTemplate)add(r,"code",data.feishuCallbackTemplate.replace("CHANNEL_ID",encodeURIComponent(d.id)));
  }
  for(const d of data.records)if(["feishu","dingtalk"].includes(d.type))editor(d);
  editor();
}
function modelsView({config:saved,effective,presets,providerSettings,customModelSlots:slots}){
  if(!effective){panel.replaceChildren();return}
  row("{{ui.org.console.running}}",[effective.label,effective.model,effective.configured?"{{ui.org.console.present}}":"{{ui.org.console.missing}}"].join(" · "));
  if(effective.locked?.length)add(panel,"p","{{ui.org.console.locked}} "+effective.locked.join(", "));
  const r=editorRow("{{ui.org.console.default-model}}","{{ui.org.console.model-note}}");
  const provider=editorPick(r,presets.map(p=>[p.name,p.label]),"{{ui.org.console.provider}}");
  provider.value=presets.find(p=>p.name===saved.provider)?.name||effective.provider||presets[0].name;
  const slot=editorPick(r,(slots||[{name:"default"}]).map(s=>[s.name,s.name]).concat([["","{{ui.next.model.addCustomSlot}}"]]),"{{ui.org.console.slot}}");
  slot.value=saved.customModelSlot||"default";
  const slotName=field(r,"{{ui.next.model.customSlotName}}");slotName.maxLength=64;
  const url=field(r,"{{ui.next.model.baseUrl}}"),wire=editorPick(r,[["anthropic","Anthropic"],["openai","OpenAI"]],"API");
  const model=field(r,"{{ui.org.console.model}}"),list=add(r,"datalist");list.id="models";model.setAttribute("list",list.id);
  const key=field(r,"{{ui.org.console.key}}","",true);
  const hint=add(r,"p","{{ui.next.model.customSlotHint}}");
  function update(){
    const p=presets.find(p=>p.name===provider.value),custom=p.name==="custom";
    const source=custom?(slot.value?slots?.find(s=>s.name===slot.value)||p:{}):p;
    url.parentElement.hidden=wire.parentElement.hidden=slot.parentElement.hidden=hint.hidden=!custom;
    slotName.parentElement.hidden=!custom||!!slot.value;
    url.value=custom?source.baseUrl||"":"";wire.value=source.wire||"anthropic";
    list.replaceChildren();for(const id of p.models||[])add(list,"option").value=id;
    model.placeholder=custom?"{{ui.next.config.modelPlaceholder}}":p.defaultModel||"";
    model.value=custom?source.model||"":providerSettings?.[p.name]?.model??(p.name===saved.modelOverridesProvider?saved.model||"":"");
    key.value="";key.placeholder=source.keyPresent?"{{ui.org.console.present}}":"{{ui.org.console.missing}}";
  }
  provider.onchange=slot.onchange=update;update();
  action(r,"{{ui.next.settings.save}}",b=>{
    const body={provider:provider.value,model:model.value.trim()||null};
    if(provider.value==="custom"){
      body.baseUrl=url.value.trim()||null;body.wire=wire.value;
      body.customModelSlot=slot.value||slotName.value.trim();
      if(!body.customModelSlot){say("{{ui.next.model.customSlotNameRequired}}",true);slotName.focus();return}
      if(!slot.value)body.createCustomModelSlot=true;
    }else if(provider.value!==saved.modelOverridesProvider){body.baseUrl=null;body.wire=null}
    if(key.value.trim())body.key=key.value.trim();
    return change(b,"config",body,[provider.selectedOptions[0].text,body.customModelSlot,model.value].filter(Boolean).join(" · ")+"?");
  },"act-primary");
}
`;
