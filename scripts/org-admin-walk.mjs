import { migrations } from "../src/host/org-changes.ts";
/** Run in the test environment against an empty disposable database. No network identity or real box required. */
import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { chromium } from "playwright-core";
import { hermeticEnv } from "./test-env.mjs";

const home = mkdtempSync(join(tmpdir(), "org-admin-walk-"));
// To exercise upgrade and rollback with no migration, supply --legacy and a trusted old checkout after Chrome.
const [, , chrome, mode, third, fourth, fifth, recoveryHome] = process.argv;
const legacy = mode === "--legacy";
const [uri,image,socket,migration] = legacy ? [undefined,fourth,fifth,undefined] : [mode,third,fourth,fifth];
if(legacy && !third) throw Error("Supply the previous checkout after --legacy");
if (migration && (!uri || migration !== "migrate")) throw Error("Migration requires an empty database");
if (image && !socket?.startsWith("unix:///")) throw Error("Supply a local Docker socket");
const engine = uri && readFileSync(uri,"utf8").trim().startsWith("mysql://") ? "mysql" : "postgres";
const { execFileSync } = await import("node:child_process");
const env = hermeticEnv();
for (const key of Object.keys(process.env)) if (!(key in env)) delete process.env[key];
Object.assign(process.env, env, { AGENTBOX_HOME: home, AGENTBOX_PUBLIC_URL: "http://127.0.0.1:7890" });
if (image) Object.assign(process.env, { AGENTBOX_IMAGE:image, DOCKER_HOST:socket });
const docker = (...args) => execFileSync("docker",args,{encoding:"utf8",stdio:["ignore","pipe","pipe"]});
const { PersonalDocker } = await import("../src/box/personal.ts");
const disposable = new Map();
class TestDocker extends PersonalDocker {
  async start(record) {
    assert.ok(record.tokenFile.startsWith(home+"/"));
    assert.match(record.name,/^personal-[a-f0-9-]{36}$/);
    disposable.set(record.name, record);
    return super.start(record);
  }
}
const driver = image ? new TestDocker() : undefined;
const { startWebServer } = await import("../src/web/server.ts");
const { directorySource } = await import("../src/host/directory.ts");
const { databaseAt } = await import("../src/host/org-db.ts");
const { migrateOrganisation } = await import("../src/host/org-migrate.ts");
const { Principals } = await import("../src/host/principals.ts");
const previous = legacy ? await import(pathToFileURL(resolve(third,"src/web/server.ts")).href) : undefined;
const serverToken=randomUUID();
let browser, base, stop;
const save = (name,data) => writeFileSync(join(home,name),JSON.stringify(data));
async function boot(server=startWebServer) {
  const dial = async () => { throw Error("Unexpected connection"); };
  stop = await server({
    port: 0, host: "127.0.0.1", token: serverToken, onReady: url => { base = url; }, onLog: () => {},
    boxProvisioner: { kind: "docker", boxName: "test-box", label: "Docker", connect: dial, endpoint: dial },
    personalBoxDriver: driver ?? { start: async () => "http://127.0.0.1:1", remove: async () => {} },
    loginFetch: async (url, init) => {
      const { pathname } = new URL(url);
      if (pathname.endsWith("oauth/token")) return Response.json({ access_token: JSON.parse(init.body).code });
      if (pathname.endsWith("/tenant_access_token/internal")) return Response.json({ code: 0, tenant_access_token: "fixture-tenant" });
      const auth = new Headers(init.headers).get("authorization");
      if (pathname.endsWith("/user_info")) {
        const name = auth.slice(7);
        return Response.json({ code: 0, data: { open_id: name, name } });
      }
      assert.equal(auth, "Bearer fixture-tenant");
      assert.match(pathname, /^\/open-apis\/contact\/v3\/users\//);
      const name = pathname.split("/").at(-1);
      if (name !== "Ada" && name !== "Sam") return Response.json({ code: 41050 }, { status: 400 });
      return Response.json({ code: 0, data: { user: { open_id: name, department_ids: ["10"] } } });
    },
  });
}
async function login(name, bootstrapCode, expected=302, to) {
  const ctx = await browser.newContext({ locale:"en-US" });
  const start = !bootstrapCode ? await ctx.request.get(base+"/auth/fixture",{maxRedirects:0}) : await ctx.request.post(base+"/auth/fixture",{data:{bootstrapCode}});
  assert.equal(start.status(),bootstrapCode ? 200 : 302);
  const state = new URL(bootstrapCode ? (await start.json()).url : start.headers().location).searchParams.get("state");
  const res = await ctx.request.get(base+"/auth/fixture/callback?state="+state+"&code="+name,{maxRedirects:0});
  assert.equal(res.status(),expected);
  if(to!==undefined) assert.equal(res.headers().location,to);
  return ctx;
}
try {
  save("channels.json",{channels:[{id:"fixture",name:"Team",type:"feishu",incarnation:1,boxId:"default",createdAt:new Date().toISOString()}]});
  save("config.json",{personalBoxQuota:4,env:{FIXTURE_APP_ID:"app",FIXTURE_APP_SECRET:randomUUID()}});
  save("directory.json",{fixture:{source:directorySource("fixture",1,"app","feishu"),syncedAt:new Date().toISOString(),
    snapshot:{departments:[{vendorId:"10",name:"Team",parentVendorId:null}],people:["Ada","Sam"].map(name=>({vendorSubject:name,name,departmentVendorIds:["10"]}))}}});
  const backend=uri && !migration ? {backend:engine,uriPath:resolve(uri)} : {backend:"sqlite"};
  if(!legacy) {
    const at = new Date(0).toISOString();
    save("usage.jsonl",{seq:1,at,agentId:"fixture",agentName:"Test",provider:"fixture",model:"test",inputTokens:3,outputTokens:1,cacheReadTokens:0,cacheWriteTokens:0,round:0});
    save("spend-limits.jsonl",{kind:"resumed",at,agentId:"fixture",day:"1970-01-01"});
    save("network-events.jsonl",{at,host:"example.invalid",allowed:false});
    const events = Array.from({length:301},(_,i)=>JSON.stringify({at,host:"example.invalid",port:i+1,allowed:false}));
    writeFileSync(join(home,"network-events.jsonl.1"),events.join("\n"));
    save("org-connectors.json",{items:[]});
    migrateOrganisation(home, backend);
    const { UsageLog } = await import("../src/host/usage.ts");
    assert.equal(new UsageLog(join(home,"usage.jsonl")).since(0,1)[0].inputTokens,3);
  }
  const initial=databaseAt(home)?.document("schema");
  await boot(previous?.startWebServer);
  browser = await chromium.launch({executablePath:chrome,headless:true});
  const admin = await login("Owner",readFileSync(join(home,"bootstrap-code"),"utf8").trim());
  if(legacy){
    assert.equal((await admin.request.get(base+"/api/me")).status(),200);
    stop();stop=undefined;
    const rosterBefore=readFileSync(join(home,"principals.json"),"utf8");
    await boot();
    assert.equal(databaseAt(home),undefined);
    assert.equal(readFileSync(join(home,"principals.json"),"utf8"),rosterBefore);
    assert.equal((await admin.request.get(base+"/api/me")).status(),200);
    console.log("Previous roster unchanged and admin session valid");
  }
  const page = await admin.newPage();
  page.setDefaultTimeout(6000);
  page.on("pageerror",e=>console.log(e.name));
  page.on("response",r=>{if(r.status()>=400)console.log(r.status(),new URL(r.url()).pathname)});
  const open = async key => { await page.goto(base+"/admin?lang=en#"+key); await page.locator(".row").first().waitFor(); };
  await open("approvals");
  await page.locator('section a[href="#skills"]').waitFor();
  await page.goto(base+"/admin?lang=en#skills");
  await page.frameLocator("iframe").locator("[data-org-skills=library]").waitFor();
  const editorErrors=[];
  page.on("pageerror",error=>editorErrors.push(error.message));
  for(const key of ['apps', 'access', 'credentials', 'channels', 'connections', 'advanced', 'resources', 'topology', 'supervision', 'guests', 'extensions', 'drafts', 'system', 'events', 'catalog', 'knowledgeItems', 'memory', 'audit']){
    await page.goto(base+"/admin?lang=en#"+key);
    const editor=page.frameLocator("iframe");
    await editor.locator('body[data-admin-editor="'+key+'"] #view').waitFor();
    await editor.locator('#view :is(section,button,input,details,.setting,.settings-subtabs,h2)').first().waitFor();
    assert.deepEqual(editorErrors,[],key);
  }
  // Pages folded into another open what they were for from an address saved before, and the page's own name is the one marked.
  for(const [was,now,editor] of [["enrol","identity","enrol"],["diagnostics","system","system"]]){
    await page.goto("about:blank");await page.goto(base+"/admin?lang=en#"+was);
    await page.frameLocator("iframe").locator('body[data-admin-editor="'+editor+'"] #view').waitFor();
    assert.equal(await page.locator('nav a[aria-current="page"]').getAttribute("href"),"#"+now,was);
    assert.deepEqual(editorErrors,[],was);
  }
  const oldLink=await admin.newPage();
  await oldLink.goto(base+"/?lang=en&view=settings&pane=team&orgOffer=missing&digest=stale");
  await oldLink.waitForURL("**/admin?*#skills");
  assert.equal(new URL(oldLink.url()).searchParams.get("digest"),"stale");
  await oldLink.frameLocator("iframe").getByText(/This submission was decided/).waitFor();
  await oldLink.goto(base+"/?lang=en&view=settings&pane=model");
  await oldLink.waitForURL("**/admin?*#advanced");
  await oldLink.goto(base+"/?lang=en&view=system");
  await oldLink.waitForURL("**/admin?*#system");
  await oldLink.goto(base+"/?lang=en&view=settings&pane=skills");
  await oldLink.locator('[data-skills-tab="offer"]').waitFor();
  assert.equal(await oldLink.locator('[data-skills-tab="org"]').count(),0);
  await oldLink.close();
  const row = name => page.locator(".row").filter({hasText:name}).first();
  async function click(r,name,path) {
    const res = page.waitForResponse(x=>new URL(x.url()).pathname==="/api/"+path&&x.request().method()==="POST",{timeout:90000});
    await r.getByRole("button",{name,exact:true}).click();
    await r.getByRole("button",{name:"Confirm",exact:true}).click();
    assert.equal((await res).status(),200);
    await page.getByText(name==="Offboard"?"Access revoked.":name==="Approve"?"Approved ":"Submitted.",{exact:false}).waitFor();
  }
  // Somebody who asked to join is left at the page that waits, and signed in nowhere.
  const applicant = await login("Ada",undefined,302,"/join-request");
  assert.match(await (await applicant.request.get(base+"/join-request")).text(),/data-page="asked-to-join" data-state="asked"/);
  assert.equal((await applicant.request.get(base+"/api/state")).status(),401);
  await applicant.close();
  const pending=page.locator("[data-join-request]");
  await open("approvals");
  await pending.getByText("Ada",{exact:true}).waitFor();
  const workspace=await admin.newPage();
  await workspace.goto(base+"/");
  await workspace.locator("#join-requests").waitFor({state:"visible",timeout:12000});
  assert.equal(await workspace.locator("#join-requests").getAttribute("href"),"/admin#approvals");
  await workspace.getByRole("link",{name:"Review requests · 1"}).waitFor();
  await workspace.locator("#side-toggle").click();
  assert.equal(await workspace.locator("#join-requests").innerText(),"1");
  await workspace.close();
  await open("home");
  await page.locator(".grid a").first().waitFor();
  assert.equal(await page.locator(".grid a").count(),3);
  const checkLayout = async (lang,theme,width,key) => {
    await page.setViewportSize({width,height:800});
    await page.evaluate(t=>localStorage.setItem("lumen-theme",t),theme);
    const url=base+"/admin?lang="+lang+"#"+key;
    if(page.url()===url)await page.reload();else await page.goto(url);
    await page.locator(".row").first().waitFor();
    assert.equal(await page.locator("html").getAttribute("lang"),lang);
    assert.equal(await page.locator("html").getAttribute("data-theme"),theme);
    assert.equal(await page.locator("nav [aria-current=page]").getAttribute("href"),"#"+key);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    assert.equal(await page.locator("h1").evaluate(el=>getComputedStyle(el).fontSize),"18px");
  };
  await checkLayout("zh","dark",390,"home");
  await page.getByRole("link",{name:"处理申请 · 1"}).waitFor();
  const compact = page.locator(".settings-compact");
  await compact.selectOption("quotas");
  await page.locator(".quota").first().waitFor();
  await page.goBack();
  await page.locator(".grid a").first().waitFor();
  assert.equal(await compact.inputValue(),"home");
  await checkLayout("en","light",1280,"home");
  assert.ok(await page.locator("nav a").first().isVisible());
  await page.getByRole("link",{name:"Review requests · 1"}).click();
  await page.waitForURL("**#approvals");
  await pending.getByRole("button",{name:"Decline",exact:true}).click();
  await pending.getByRole("button",{name:"Cancel",exact:true}).click();
  await click(pending,"Approve","activations/person");
  await pending.waitFor({state:"detached"});
  assert.deepEqual(await (await admin.request.get(base+"/api/activations?view=count")).json(),{count:0,held:0});
  await open("join");
  await page.getByLabel("Department").selectOption("10");
  await click(row("Sam"),"Activate","activations/person");
  await row("Sam").getByText("active",{exact:true}).waitFor();
  await open("home");
  await page.locator(".grid a").first().waitFor();
  assert.equal(await page.locator("#review-join").isVisible(),false);
  const member = await login("Ada");
  for (const view of ["requests","count"]) assert.equal((await member.request.get(base+"/api/activations?view="+view)).status(),403);
  assert.equal((await member.request.get(base+"/admin")).status(),403);
  const denied=await member.newPage();
  await denied.goto(base+"/?lang=en&view=settings&pane=team&orgOffer=missing&digest=stale");
  await denied.getByText(/Only organisation admins can open/).waitFor();
  assert.equal(await denied.locator("[data-org-offer]").count(),0);
  await denied.close();
  assert.equal((await member.request.post(base+"/api/admin/role",{data:{id:"fixture:Ada",role:"admin",previous:"driver"}})).status(),403);
  assert.equal((await member.request.get(base+"/api/admin/storage")).status(),403);
  assert.equal((await member.request.post(base+"/api/quotas",{data:{personalBoxQuota:0}})).status(),403);
  for(const key of ["assets","work","budget","identity","models","delegations"]){
    await checkLayout("zh","dark",360,key);
    await checkLayout("en","light",1280,key);
  }
  await open("budget");
  const budget = row("Organisation");
  await budget.getByLabel("Daily token limit").fill("123456");
  await click(budget,"Save","admin/budgets");
  const readBudget=async()=> (await (await admin.request.get(base+"/api/admin/budgets")).json()).find(b=>b.scope==="org");
  assert.deepEqual((await readBudget()).rule,{tokens:123456,mode:"alert"});
  const staleBudget={scope:"org",previous:null,rule:{tokens:1,mode:"stop"}};
  assert.equal((await admin.request.post(base+"/api/admin/budgets",{data:staleBudget})).status(),409);
  assert.equal((await member.request.post(base+"/api/admin/budgets",{data:staleBudget})).status(),403);
  assert.equal((await member.request.post(base+"/api/admin/stop",{data:{}})).status(),403);
  await budget.getByLabel("Daily token limit").fill("");
  await click(budget,"Save","admin/budgets");
  assert.equal((await readBudget()).rule,null);
  const findBudget = page.locator("section input[type=search]");
  await findBudget.fill("no-agent-or-budget-matches-this");
  assert.equal(await page.locator("[data-search]:visible").count(),0);
  await findBudget.fill("");
  assert.ok(await budget.isVisible());
  // Audit is the readable page: an act in words, and who and what by name.
  const audit=page.frameLocator("iframe");
  const openAudit=async()=>{await page.goto("about:blank");await page.goto(base+"/admin?lang=en#audit");await audit.locator(".event-row").first().waitFor()};
  await openAudit();
  await audit.locator(".event-row").filter({hasText:"changed the organisation budget"}).getByText(/123456/).first().waitFor({timeout:5000});
  const approval=audit.locator(".event-row").filter({hasText:"let a person join"}).filter({hasText:"Ada"}).first();
  await approval.getByText(/Owner.*as Member, department: Team/).waitFor();
  const adaId=await audit.locator("#view select").first().locator("option").filter({hasText:/^Ada$/}).getAttribute("value");
  await audit.locator("#view select").first().selectOption(adaId);
  await audit.locator(".event-row").filter({hasText:"changed the organisation budget"}).first().waitFor({state:"detached"});
  await audit.getByText(/^Ada · asked to join/).first().waitFor();
  await approval.waitFor();
  assert.equal(await audit.locator(".event-row").filter({hasText:"changed the organisation budget"}).count(),0);
  await open("delegations");
  const grant=row("Ada");
  await grant.getByLabel("Sandbox quotas").check();
  await click(grant,"Save","admin/delegations");
  const delegated=await member.newPage();
  delegated.setDefaultTimeout(6000);
  await delegated.goto(base+"/admin?lang=en#identity");
  await delegated.locator(".quota").first().waitFor();
  assert.deepEqual(await delegated.locator("nav a").allTextContents(),["Sandbox quotas"]);
  const postAsMember=(path,data={})=>member.request.post(base+"/api/"+path,{data});
  assert.deepEqual(await delegated.locator(".settings-compact option").allTextContents(),["Sandbox quotas"]);
  for(const path of ["admin/delegations","admin/role","config","channels/records","channels/public-url","audit/export"]){
    assert.equal((await postAsMember(path)).status(),403,path);
  }
  for(const path of ["admin/storage","admin/operations","admin/handovers","admin/budgets","audit","admin/delegations","admin/identity","channels"]){
    assert.equal((await member.request.get(base+"/api/"+path)).status(),403,path);
  }
  assert.equal((await (await member.request.get(base+"/api/me")).json()).delegatedAdmin,true);
  const binding=new Principals().delegationTargets().find(p=>p.name==="Ada").binding;
  const update=(scopes,previous=[])=>admin.request.post(base+"/api/admin/delegations",{data:{id:"fixture:Ada",binding,previous,scopes}});
  assert.equal((await update(["audit"])).status(),409);
  assert.equal((await update(["admin"],["quotas"])).status(),400);
  assert.equal((await postAsMember("quotas",{personalBoxQuota:5,previousQuota:4})).status(),200);
  assert.equal((await postAsMember("quotas",{personalBoxQuota:4,previousQuota:5})).status(),200);
  await grant.getByLabel("Sandbox quotas").uncheck();
  await grant.getByLabel("Audit").check();
  await grant.getByLabel("Organisation database").check();
  await click(grant,"Save","admin/delegations");
  assert.equal((await postAsMember("quotas",{personalBoxQuota:0})).status(),403);
  assert.equal((await member.request.get(base+"/api/audit")).status(),200);
  assert.equal((await postAsMember("audit/export")).status(),403);
  await delegated.goto("about:blank");
  await delegated.goto(base+"/admin?lang=en#audit");
  await delegated.frameLocator("iframe").getByText(/let a person join/).first().waitFor();
  assert.equal(await delegated.frameLocator("iframe").getByRole("button",{name:"Export this window"}).count(),0);
  assert.equal((await member.request.get(base+"/api/admin/storage")).status(),200);
  assert.equal((await update([],["audit","storage"])).status(),200);
  assert.equal((await member.request.get(base+"/admin")).status(),403);
  assert.equal((await update(["storage"])).status(),200);
  await open("identity");
  await page.getByText(/This address works only on this device/).waitFor();
  const identity=await (await admin.request.get(base+"/api/admin/identity")).json();
  assert.deepEqual(Object.keys(identity).sort(),["feishuCallbackTemplate","publicUrl","publicUrlLocal","publicUrlLocked","records"]);
  assert.equal((await admin.request.post(base+"/api/channels/records",{data:{id:"fixture",type:"feishu",expectedType:null}})).status(),409);
  const door=row("Add sign-in");
  await door.getByLabel("ID",{exact:true}).fill("staff");
  await door.getByLabel("Display name").fill("Staff");
  await click(door,"Save","channels/records");
  await row("Staff").getByLabel("Display name").fill("Directory draft");
  await click(row("Staff"),"Save","channels/records");
  await row("Directory draft").waitFor();
  await open("models");
  await page.getByLabel("Provider",{exact:true}).selectOption("custom");
  const editor = row("Organisation default");
  await editor.getByLabel("Custom profile").selectOption("");
  await editor.getByLabel("Configuration name").fill("Example");
  await editor.getByLabel("Base URL").fill("https://example.invalid/v1");
  await editor.getByLabel("Model",{exact:true}).fill("example-model");
  await editor.getByLabel("API Key").fill(randomUUID());
  await click(editor,"Save","config");
  await row("In use").getByText(/example-model/).waitFor();
  assert.equal(await editor.getByLabel("Custom profile").inputValue(),"Example");
  assert.equal(await editor.getByLabel("API Key").inputValue(),"");
  await page.getByLabel("Provider",{exact:true}).selectOption("openai");
  await page.getByLabel("Model",{exact:true}).fill("fixture-model");
  await page.getByLabel("API Key").fill(randomUUID());
  await click(row("Organisation default"),"Save","config");
  await row("In use").getByText(/fixture-model/).waitFor();
  assert.equal(await page.getByLabel("API Key").inputValue(),"");
  const duties=["sessions","directory","selection"];
  assert.equal((await update(duties,["storage"])).status(),200);
  const getAsMember=path=>member.request.get(base+"/api/"+path);
  const targetAdmin=new Principals().list().find(p=>p.role==="admin");
  assert.equal((await postAsMember("principals/logout",{principalId:targetAdmin.id})).status(),403);
  assert.equal((await postAsMember("principals/remove",{principalId:"fixture:Sam"})).status(),403);
  assert.equal((await getAsMember("people")).status(),403);
  assert.equal((await getAsMember("admin/identity")).status(),403);
  assert.equal((await postAsMember("config",{model:"not-a-preset"})).status(),403);
  const samSession=await login("Sam");
  await delegated.goto(base+"/admin?lang=en#sessions");
  await delegated.reload();
  await delegated.getByRole("button",{name:"Sign out",exact:true}).click();
  await delegated.getByRole("button",{name:"Confirm",exact:true}).click();
  await delegated.getByText("Submitted.",{exact:false}).waitFor();
  assert.ok([401,403].includes((await samSession.request.get(base+"/api/me")).status()));
  await delegated.getByRole("link",{name:"Directory sync"}).click();
  await delegated.locator(".row").filter({hasText:"fixture"}).waitFor();
  assert.equal((await postAsMember("directories/sync",{channelId:"unknown"})).status(),400);
  const choice=await (await getAsMember("admin/selection")).json();
  assert.equal(choice.provider,"openai");
  assert.ok(choice.models.length);
  const change={provider:choice.provider,previous:choice.current,model:choice.models[0]};
  for(const extra of [{baseUrl:"https://example.invalid"},{provider:"custom"},{model:"not-a-preset"},{hostExec:{enabled:true}}]){
    assert.equal((await postAsMember("admin/selection",{...change,...extra})).status(),409);
  }
  await delegated.getByRole("link",{name:"Model selection"}).click();
  await delegated.getByLabel("Model",{exact:true}).selectOption(change.model);
  await delegated.getByRole("button",{name:"Save",exact:true}).click();
  await delegated.getByRole("button",{name:"Confirm",exact:true}).click();
  await delegated.getByText("Submitted.",{exact:false}).waitFor();
  assert.equal((await (await getAsMember("admin/selection")).json()).current,change.model);
  assert.equal((await update(["storage"],duties)).status(),200);
  for(const path of ["admin/sessions","directories","admin/selection"])assert.equal((await getAsMember(path)).status(),403);
  assert.equal((await postAsMember("admin/selection",change)).status(),403);
  console.log("Delegation, session revocation, directory scope, restricted model changes and identity draft verified");
  const report=await (await admin.request.get(base+"/api/admin/storage")).json();
  assert.deepEqual(Object.keys(report).sort(),["backend","counts","schema"]);
  assert.equal(report.schema,initial??null);
  assert.equal(report.backend,legacy?"legacy":uri&&!migration?engine:"sqlite");
  if(!legacy){
    assert.equal(report.counts.members,3);
    assert.equal(report.counts.org_usage,databaseAt(home).lines("usage.jsonl").length);
    assert.ok(report.counts.org_budget_events>=1);
    assert.ok(report.counts.org_config_events>=302);
    if(Number(initial)>=9){
      assert.ok(report.counts.org_channels>=1);
      assert.ok(report.counts.org_model_settings>=1);
      assert.ok(report.counts.org_box_quotas>=1);
    }
  }
  await checkLayout("zh","dark",360,"storage");
  await checkLayout("en","light",1280,"storage");
  await checkLayout("zh","dark",360,"quotas");
  await checkLayout("en","light",1280,"quotas");
  const quotas=async()=>await (await admin.request.get(base+"/api/quotas")).json();
  const quotaFor=async name=>(await quotas()).people.find(p=>p.name===name);
  async function setLimit(label,value){
    const r=row(label);
    await r.locator("input").fill(value);
    await click(r,"Save","quotas");
  }
  await setLimit("The default for everyone","5");
  assert.equal((await quotas()).personalBoxQuota,5);
  // A save on its way holds the pane, and what came of it is not said on a pane opened meanwhile (INV-3846).
  {
    let answer;
    await page.route("**/api/quotas",async route=>{if(route.request().method()==="POST")await new Promise(go=>{answer=go});await route.continue()});
    const save=async value=>{
      const r=row("The default for everyone");
      await r.locator("input").fill(value);
      await r.getByRole("button",{name:"Save",exact:true}).click();
      const sent=page.waitForRequest(x=>x.method()==="POST"&&new URL(x.url()).pathname==="/api/quotas");
      await r.getByRole("button",{name:"Confirm",exact:true}).click();
      await sent;
    };
    await save("6");
    assert.equal(await page.locator("section.setting").evaluate(el=>el.inert),true,"the pane is held while the save is on its way");
    answer();
    await page.getByText("Submitted.",{exact:false}).waitFor();
    assert.equal(await page.locator("section.setting").evaluate(el=>el.inert),false);
    await save("5");
    await page.evaluate(()=>{location.hash="#storage"});
    const saved=page.waitForResponse(x=>x.request().method()==="POST"&&new URL(x.url()).pathname==="/api/quotas");
    answer();await saved;
    await page.locator("nav [aria-current=page][href='#storage']").waitFor();
    await page.locator(".row").first().waitFor();
    assert.equal(await page.locator("#notice").textContent(),"","a save's notice is not shown on another pane");
    await page.unroute("**/api/quotas");
    await open("quotas");
    assert.equal((await quotas()).personalBoxQuota,5);
  }
  const departmentText=await row("By department").textContent();
  assert.ok(departmentText.includes("fixture") && departmentText.includes("10"));
  assert.ok(!departmentText.includes((await quotas()).departments[0].key));
  await setLimit("By department","3");
  assert.equal((await quotaFor("Sam")).quota,3);
  await page.getByRole("searchbox").fill("Sam");
  assert.equal(await row("Ada").isVisible(),false);
  await setLimit("Sam","2");
  assert.equal((await quotaFor("Sam")).quota,2);
  const staleQuota=await admin.request.post(base+"/api/quotas",{data:{personBoxQuotas:{"fixture:Sam":0},previousQuota:null}});
  assert.equal(staleQuota.status(),409);
  assert.equal((await quotaFor("Sam")).quota,2);
  await setLimit("Sam","");
  assert.equal((await quotaFor("Sam")).quota,3);
  console.log("Admin storage access and quota inheritance, conflicts and filters verified");
  const owner = new Principals().list().find(person=>person.role==="admin");
  assert.equal((await admin.request.post(base+"/api/admin/role",{data:{id:owner.id,role:"viewer",previous:"admin"}})).status(),409);
  assert.equal((await admin.request.post(base+"/api/admin/role",{data:{id:"fixture:Ada",role:"admin",previous:"viewer"}})).status(),409);
  await checkLayout("zh","dark",360,"people");
  await checkLayout("en","light",1280,"people");
  for(const role of ["viewer","driver"]){
    await row("Ada").locator("select").selectOption(role);
    const revision=databaseAt(home)?.accessRevision();
    await click(row("Ada"),"Save role","admin/role");
    if(!legacy)assert.notEqual(databaseAt(home).accessRevision(),revision);
    assert.equal(new Principals().byId("fixture:Ada").role,role);
    if(role==="viewer"){
      assert.equal((await member.request.get(base+"/admin")).status(),403);
      assert.equal((await member.request.get(base+"/api/org-skills/offers/mine")).status(),403);
      assert.equal((await member.request.get(base+"/api/org-skills/offers")).status(),403);
    }
  }
  assert.equal((await member.request.get(base+"/admin")).status(),403);
  const {DatabaseSync}=await import("node:sqlite");
  const records = (dir=home) => {
    if(!legacy)return databaseAt(dir).query("SELECT data FROM org_boxes").map(x=>JSON.parse(x.data));
    assert.equal(databaseAt(dir),undefined);
    const db=new DatabaseSync(join(dir,"personal-boxes","personal-boxes.sqlite"),{readOnly:true});
    try{return db.prepare("SELECT data FROM boxes").all().map(x=>JSON.parse(x.data))}finally{db.close()}
  };
  if(driver){
    for(let retry=0;retry<180 && (records().length < 2 || records().some(x=>x.status==="provisioning"));retry++)await new Promise(r=>setTimeout(r,500));
    assert.deepEqual(records().map(x=>x.status),["ready","ready"]);
  }
  const box = records().find(x=>x.owner==="fixture:Ada");
  assert.equal(box?.status,"ready");
  if(driver){
    assert.ok(disposable.has(box.name));
    docker("exec","-u","box",box.name,"sh","-c","mkdir -p /home/box/work/skills/demo-meeting && printf '%s\\n' '---' 'name: demo-meeting' 'description: Format sample meeting notes.' '---' 'List decisions, owners, and due dates.' >/home/box/work/skills/demo-meeting/SKILL.md");

    const staff=await member.newPage();
    await staff.goto(base+"/?lang=en&view=settings&pane=skills");
    await staff.locator('[data-skills-tab="offer"]').click();
    const form=staff.locator('[data-org-skills="offer"]');
    await form.locator("select").first().selectOption(box.id);
    await form.getByRole("searchbox").fill("demo-meeting");
    await form.locator('[data-offer-skill="demo-meeting"]').click();
    await form.getByRole("button",{name:"Preview submission"}).click();
    await form.locator("summary").filter({hasText:"SKILL.md"}).first().waitFor();
    await form.getByRole("button",{name:"Submit for review",exact:true}).click();
    await staff.locator('[data-my-offer="waiting"]').waitFor();
    assert.equal((await member.request.get(base+"/api/org-skills/offers")).status(),403);
    await open("approvals");
    await page.locator('section a[href="#skills"]').click();
    const offer=page.frameLocator("iframe").locator("[data-org-offer]").first();
    await offer.locator("summary").first().click();
    await offer.getByText("SKILL.md",{exact:true}).first().click();
    const decided=page.waitForResponse(r=>r.url().includes("offers/decide"));
    await offer.getByRole("button",{name:"Approve and publish",exact:true}).click();
    assert.equal((await decided).status(),200);
    assert.equal((await (await member.request.get(base+"/api/org-skills/offers/mine")).json()).offers[0].state,"approved");
    await open("approvals");
    await page.locator('section a[href="#skills"]').waitFor();
    assert.doesNotMatch(await page.locator('nav a[href="#approvals"]').innerText(), /· 1/);
    await staff.reload();
    await staff.locator('[data-skills-tab="requests"]').click();
    await staff.locator('[data-my-offer="approved"]').waitFor();
    await staff.close();
    await open("people");
    console.log("Skill submitted, approved in Admin and visible to author");

    docker("exec","-u","box",box.name,"sh","-c","mkdir -p /home/box/.config && touch /home/box/.config/example-session /home/box/work/example-document");
  }
  const preview={principalId:"fixture:Ada",handover:true,previousRole:"driver",previousIdentities:[],disposition:{action:"keep",boxIds:[box.id]}};
  assert.equal((await admin.request.post(base+"/api/principals/remove",{data:preview})).status(),409);
  await row("Ada").getByRole("button",{name:"Offboard"}).click();
  await row("Ada").getByText(/external credentials/).waitFor();
  await row("Ada").getByRole("button",{name:"Cancel"}).press("Escape");
  assert.ok(await row("Ada").getByRole("button",{name:"Offboard"}).evaluate(b=>b===document.activeElement));
  await row("Ada").getByRole("button",{name:"Offboard"}).click();
  await row("Ada").getByRole("button",{name:"Cancel"}).click();
  assert.ok(new Principals().byId("fixture:Ada"));
  await click(row("Ada"),"Offboard","principals/remove");
  assert.ok(!new Principals().byId("fixture:Ada"));
  assert.ok([401,403].includes((await member.request.get(base+"/api/me")).status()));
  const tickets=async()=> (await (await admin.request.get(base+"/api/admin/handovers")).json());
  assert.equal((await tickets()).length,1);
  assert.equal((await tickets())[0].assets[0].state,"retained");
  await open("tickets");
  await row("fixture:Ada").getByText(/Revoked/).waitFor();
  await open("boxes");
  await row("Ada").locator("select").selectOption("fixture:Sam");
  await click(row("Ada"),"Transfer","personal-boxes/admin");
  assert.equal(records().find(x=>x.id===box.id).owner,"fixture:Sam");
  assert.equal((await tickets())[0].assets[0].owner,"fixture:Sam");
  if(!driver)assert.equal((await tickets())[0].complete,false);
  const stale = await admin.request.post(base+"/api/personal-boxes/admin",{data:{id:box.id,action:"recover",expectedOwner:"fixture:Ada"}});
  assert.equal(stale.status(),409);
  await click(row("Ada"),"Restore sandbox","personal-boxes/admin");
  if(driver){
    const cleared=()=>records().find(x=>x.id===box.id).handedFrom.clear;
    for(let retry=0;retry<100 && cleared()==="pending";retry++)await new Promise(r=>setTimeout(r,300));
    assert.ok(Array.isArray(cleared()),"previous holder sign-ins are cleared");
    docker("exec","-u","box",box.name,"sh","-c","test ! -e /home/box/.config/example-session && test -e /home/box/work/example-document");
    console.log("Docker handover verified: old profile marker cleared and work retained");
  }
  await openAudit();
  for(const words of ["gave a person admin duties","took admin duties from a person","saved a channel","changed model settings","changed a role","changed the default sandbox quota","changed a department's sandbox quota","changed a person's sandbox quota"]){
    await audit.getByText(words).first().waitFor();
  }
  const [since,until]=[audit.locator("#view input[type=date]").first(),audit.locator("#view input[type=date]").last()],today=await until.inputValue();
  await until.fill("2020-01-01");
  await audit.locator(".setting-error").waitFor();
  assert.equal(await audit.locator(".event-row").count(),0);
  await until.fill(today);
  assert.ok((await since.inputValue())<today);
  await audit.getByText("changed the default sandbox quota").first().waitFor();
  if(databaseAt(home)?.config.backend===engine){
    const db=databaseAt(home);
    assert.equal((await admin.request.get(base+"/readyz")).status(),200);
    assert.throws(()=>db.transaction(()=>{
      db.query("UPDATE org_boxes SET owner=? WHERE id=?","fixture:Ada",box.id);
      if(engine==="mysql") db.query("KILL CONNECTION "+Number(db.query("SELECT CONNECTION_ID() AS id")[0].id));
      else db.query("SELECT pg_terminate_backend(pg_backend_pid())");
    }),/Organisation database query failed/);
    assert.equal((await admin.request.get(base+"/readyz")).status(),503);
    await assert.doesNotReject(async()=>{
      for(let i=0;i<25;i++){
        await new Promise(resolve=>setTimeout(resolve,100));
        if((await admin.request.get(base+"/readyz")).status()===200)return;
      }
      assert.fail(engine+" readiness did not recover");
    });
    assert.equal(db.query("SELECT owner FROM org_boxes WHERE id=?",box.id)[0].owner,"fixture:Sam");
    console.log(engine+" connection loss rolled back ownership and readiness recovered");
  }
  const sam=await login("Sam");
  const target=new Principals().delegationTargets().find(p=>p.name==="Sam");
  assert.equal((await admin.request.post(base+"/api/admin/delegations",{data:{
    id:target.id,binding:target.binding,previous:[],scopes:["storage"],
  }})).status(),200);
  assert.equal((await sam.request.get(base+"/api/admin/storage")).status(),200);
  stop(); stop=undefined;
  const { backupNow } = await import("../src/host/backup.ts");
  const copy = mkdtempSync(join(tmpdir(),"org-walk-restore-"));
  try {
    const restored = backupNow({from:home,to:copy,stamp:"walk"}).path;
    if(legacy){
      assert.equal(records(restored).find(x=>x.id===box.id).owner,"fixture:Sam");
    }else{
      const db = databaseAt(restored);
      assert.equal(db.config.backend,"sqlite");
      assert.equal(db.document("schema"),initial);
      if(Number(initial)>=9) {
        assert.equal(Number(db.query("SELECT quota FROM org_box_quotas WHERE scope_kind='personalBoxQuota'")[0].quota),5);
        assert.equal(db.query("SELECT channel_type FROM org_channels WHERE id='fixture'")[0].channel_type,"feishu");
      }
      if(Number(initial)>=7) {
        assert.equal(Number(db.query("SELECT input_tokens AS n FROM org_usage WHERE usage_seq=1")[0].n),3);
        assert.ok(db.lines("spend-limits.jsonl").length);
        assert.equal(Number(db.query("SELECT COUNT(*) AS n FROM org_config_events WHERE archived=1 AND stream=?", "network-events.jsonl")[0].n),301);
        assert.deepEqual(JSON.parse(db.document("org-connectors.json")),{items:[]});
      }
      if(Number(initial)>=3) {
        assert.equal(db.query("SELECT duty FROM org_admin_grants WHERE member_id=?",target.id)[0].duty,"storage");
        assert.equal(db.query("SELECT * FROM org_identities WHERE member_id=?","fixture:Ada").length,0);
        assert.equal(db.query("SELECT * FROM org_member_history WHERE member_id=? AND event_kind='removed'","fixture:Ada").length,1);
      }
      assert.equal(db.query("SELECT owner FROM org_boxes WHERE id=?",box.id)[0].owner,"fixture:Sam");
      assert.equal(db.query("SELECT id FROM org_members WHERE id=?","fixture:Ada").length,0);
      assert.deepEqual(new Principals(join(restored,"principals.json")).adminScopes(target.id),["storage"]);
      assert.ok(db.lines("administration.jsonl").length>0);
      db.close();
    }
  } finally { rmSync(copy,{recursive:true,force:true}); }
  databaseAt(home)?.close();
  if(migration){
    migrateOrganisation(home,{backend:engine,uriPath:resolve(uri)});
    assert.equal(databaseAt(home).config.backend,engine);
    console.log("Populated SQLite to "+engine+" migration verified");
  }
  await boot(previous?.startWebServer);
  assert.equal(records().find(x=>x.id===box.id).owner,"fixture:Sam");
  assert.equal(new Principals().byId("fixture:Ada"),undefined);
  assert.ok(new Principals().byId("fixture:Sam"));
  // Releases before the Admin console have no storage route, even for the owner.
  const ownerStatus = (await admin.request.get(base+"/api/admin/storage")).status();
  assert.ok(ownerStatus === 200 || (legacy && ownerStatus === 404));
  assert.equal((await sam.request.get(base+"/api/admin/storage")).status(),legacy ? (ownerStatus === 404 ? 404 : 403) : 200);
  assert.equal((await sam.request.get(base+"/api/quotas")).status(),403);
  assert.equal((await admin.request.get(base+"/api/me")).status(),200);
  assert.ok([401,403].includes((await member.request.get(base+"/api/me")).status()));
  assert.equal(databaseAt(home)?.document("schema"),initial);
  if(Number(initial)>=3)assert.equal(databaseAt(home).query("SELECT * FROM org_member_history WHERE member_id=? AND event_kind='removed'","fixture:Ada").length,1);
  if(legacy){
    stop(); stop=undefined;
    migrateOrganisation(home,{backend:"sqlite"});
    const db=databaseAt(home);
    assert.equal(db.document("schema"),String(migrations.length));
    assert.equal(db.query("SELECT owner FROM org_boxes WHERE id=?",box.id)[0].owner,"fixture:Sam");
    assert.equal(db.query("SELECT duty FROM org_admin_grants WHERE member_id=?",target.id)[0].duty,"storage");
    assert.equal(db.query("SELECT * FROM org_members WHERE id=?","fixture:Ada").length,0);
    assert.ok(db.lines("administration.jsonl").length>0);
    db.close();
    await boot();
    assert.equal((await sam.request.get(base+"/api/admin/storage")).status(),200);
    assert.equal((await sam.request.get(base+"/api/quotas")).status(),403);
    assert.ok([401,403].includes((await member.request.get(base+"/api/me")).status()));
    console.log("PASS explicit SQLite migration after legacy rollback and restart");
  }
  assert.equal((await tickets())[0].assets[0].owner,"fixture:Sam");
  assert.equal((await tickets())[0].revoked,true);
  const backendLabel = legacy ? "legacy rollback" : databaseAt(home).config.backend;
  if (migration && recoveryHome) {
    stop(); stop=undefined;
    databaseAt(home).close();
    mkdirSync(recoveryHome, {mode:0o700});
    cpSync(home, recoveryHome, {recursive:true, force:false, errorOnExist:true});
  }
  console.log(backendLabel,"PASS bootstrap, activation, member denied, roles, offboarding, sign-out, transfer, audit, restart");
} finally {
  await browser?.close();
  stop?.();
  if(driver) {
    for(const record of disposable.values())await driver.remove(record,true);
    const remaining = [docker("ps","-a","--format","{{.Names}}"),docker("volume","ls","--format","{{.Name}}"),docker("network","ls","--format","{{.Name}}")].join("\n");
    for(const name of disposable.keys())assert.ok(!remaining.includes(name));
    console.log("Verified cleanup of",disposable.size,"test sandboxes");
  }
  databaseAt(home)?.close();
  rmSync(home,{recursive:true,force:true});
}
