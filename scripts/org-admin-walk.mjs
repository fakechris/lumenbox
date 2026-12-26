/** Run in the test environment against an empty disposable database. No network identity or real box required. */
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { chromium } from "playwright-core";
import { hermeticEnv } from "./test-env.mjs";

const home = mkdtempSync(join(tmpdir(), "org-admin-walk-"));
const [, , chrome, uri] = process.argv;
const env = hermeticEnv();
for (const key of Object.keys(process.env)) if (!(key in env)) delete process.env[key];
Object.assign(process.env, env, { AGENTBOX_HOME: home, AGENTBOX_PUBLIC_URL: "http://127.0.0.1:7890" });
const { startWebServer } = await import("../src/web/server.ts");
const { directorySource } = await import("../src/host/directory.ts");
const { databaseAt } = await import("../src/host/org-db.ts");
const { migrateOrganisation } = await import("../src/host/org-migrate.ts");
const { Principals } = await import("../src/host/principals.ts");
let browser, base, stop;
const save = (name,data) => writeFileSync(join(home,name),JSON.stringify(data));
async function boot() {
  const dial = async () => { throw Error("Unexpected connection"); };
  stop = await startWebServer({
    port: 0, host: "127.0.0.1", token: randomUUID(), onReady: url => { base = url; }, onLog: () => {},
    boxProvisioner: { kind: "docker", boxName: "test-box", label: "Docker", connect: dial, endpoint: dial },
    personalBoxDriver: { start: async () => "http://127.0.0.1:1", remove: async () => {} },
    loginFetch: async (url, init) => {
      if (String(url).endsWith("oauth/token")) return Response.json({ access_token: JSON.parse(init.body).code });
      const name = new Headers(init.headers).get("authorization").slice(7);
      return Response.json({ code: 0, data: { open_id: name, name } });
    },
  });
}
async function login(name, bootstrapCode) {
  const ctx = await browser.newContext({ locale:"en-US" });
  const start = !bootstrapCode ? await ctx.request.get(base+"/auth/fixture",{maxRedirects:0}) : await ctx.request.post(base+"/auth/fixture",{data:{bootstrapCode}});
  assert.equal(start.status(),bootstrapCode ? 200 : 302);
  const state = new URL(bootstrapCode ? (await start.json()).url : start.headers().location).searchParams.get("state");
  const res = await ctx.request.get(base+"/auth/fixture/callback?state="+state+"&code="+name,{maxRedirects:0});
  assert.equal(res.status(),302);
  return ctx;
}
try {
  save("channels.json",{channels:[{id:"fixture",name:"Team",type:"feishu",incarnation:1,boxId:"default",createdAt:new Date().toISOString()}]});
  save("config.json",{personalBoxQuota:4,env:{FIXTURE_APP_ID:"app",FIXTURE_APP_SECRET:randomUUID()}});
  save("directory.json",{fixture:{source:directorySource("fixture",1,"app","feishu"),syncedAt:new Date().toISOString(),
    snapshot:{departments:[{vendorId:"10",name:"Team",parentVendorId:null}],people:["Ada","Sam"].map(name=>({vendorSubject:name,name,departmentVendorIds:["10"]}))}}});
  migrateOrganisation(home, uri ? {backend:"postgres",uriPath:resolve(uri)} : {backend:"sqlite"});
  await boot();
  browser = await chromium.launch({executablePath:chrome,headless:true});
  const admin = await login("Owner",readFileSync(join(home,"bootstrap-code"),"utf8").trim());
  const page = await admin.newPage();
  page.setDefaultTimeout(6000);
  page.on("dialog",d=>d.accept());
  page.on("pageerror",e=>console.log(e.name));
  page.on("response",r=>{if(r.status()>=400)console.log(r.status(),new URL(r.url()).pathname)});
  const open = async key => { await page.goto(base+"/admin?lang=en#"+key); await page.locator(".row").first().waitFor(); };
  const row = name => page.locator(".row").filter({hasText:name}).first();
  async function click(r,name,path) {
    const res = page.waitForResponse(x=>new URL(x.url()).pathname==="/api/"+path&&x.request().method()==="POST");
    await r.getByRole("button",{name,exact:true}).click();
    assert.equal((await res).status(),200);
    await page.getByText("Submitted.",{exact:false}).waitFor();
  }
  await open("home");
  assert.equal(await page.locator(".grid a").count(),3);
  await open("join");
  await page.getByLabel("Department").selectOption("10");
  for(const name of ["Ada","Sam"]) {
    await click(row(name),"Activate","activations/person");
    await row(name).getByText("active",{exact:true}).waitFor();
  }
  const member = await login("Ada");
  assert.equal((await member.request.get(base+"/admin")).status(),403);
  assert.equal((await member.request.post(base+"/api/admin/role",{data:{id:"fixture:Ada",role:"admin",previous:"driver"}})).status(),403);
  await open("people");
  for(const role of ["viewer","driver"]){
    await row("Ada").locator("select").selectOption(role);
    await click(row("Ada"),"Save role","admin/role");
    assert.equal(new Principals().byId("fixture:Ada").role,role);
  }
  const records = () => databaseAt(home).query("SELECT data FROM org_boxes").map(x=>JSON.parse(x.data));
  const box = records().find(x=>x.owner==="fixture:Ada");
  assert.equal(box?.status,"ready");
  await click(row("Ada"),"Offboard","principals/remove");
  assert.ok(!new Principals().byId("fixture:Ada"));
  assert.ok([401,403].includes((await member.request.get(base+"/api/me")).status()));
  await open("boxes");
  await row("Ada").locator("select").selectOption("fixture:Sam");
  await click(row("Ada"),"Transfer","personal-boxes/admin");
  assert.equal(records().find(x=>x.id===box.id).owner,"fixture:Sam");
  await open("audit");
  await page.getByText("people.role",{exact:true}).first().waitFor();
  stop(); stop=undefined;
  databaseAt(home).close();
  await boot();
  assert.equal(records().find(x=>x.id===box.id).owner,"fixture:Sam");
  assert.equal(new Principals().byId("fixture:Ada"),undefined);
  assert.ok(new Principals().byId("fixture:Sam"));
  console.log(databaseAt(home).config.backend,"PASS bootstrap, activation, member denied, roles, offboarding, sign-out, transfer, audit, restart");
} finally {
  await browser?.close();
  stop?.();
  databaseAt(home)?.close();
  rmSync(home,{recursive:true,force:true});
}
