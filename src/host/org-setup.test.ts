import assert from "node:assert/strict";
import { test } from "node:test";
import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { databaseAt, marker } from "./org-db.ts";
import { setupOrganisation } from "./org-migrate.ts";
import { postgresCompose } from "./org-managed-postgres.ts";
import { chooseStorage, installStorage, setupCommand } from "./org-setup.ts";
import { MysqlLoginRequired } from "./org-adapters.ts";
import { migrations } from "./org-changes.ts";

useTempDirCleanup();

test("only a fresh home can provision storage, including after a partial selection or a legacy install", async () => {
  for (const entry of ["principals.json","organisation-db.required",marker,"organisation.sqlite","channels.json","personal-boxes"]) {
    const home = tempDir("setup-old-");
    writeFileSync(join(home,entry),"");
    let called = false;
    assert.throws(()=>setupOrganisation(home,()=>{called=true;return {backend:"sqlite"}}), /not empty/);
    assert.equal(called,false);
    assert.deepEqual(readdirSync(home),[entry]);
  }
  const home = tempDir("setup-new-");
  const result = installStorage(home,["sqlite"]);
  assert.deepEqual(result,{backend:"sqlite",current:migrations.length,latest:migrations.length,pending:[]});
  const first = databaseAt(home)!;
  first.close();
  assert.equal(await setupCommand(home,["managed"],()=>assert.fail(),()=>{}),1);
  assert.equal(existsSync(home+".postgres"),false);
  const second = databaseAt(home)!;
  assert.equal(first.config.installation,second.config.installation);
  second.close();
});

test("a setup request needs same-origin consent and a single terminal confirmation", async () => {
  const home = tempDir("setup-browser-");
  function signal<T>() {
    let resolve!: (v:T)=>void;
    const promise = new Promise<T>(ready=>{resolve=ready});
    return {promise,resolve};
  }
  const listening = signal<string>();
  const confirm = signal<void>();
  const entered = signal<void>();
  const server = chooseStorage(listening.resolve,async mode=>{
    entered.resolve();
    await confirm.promise;
    return installStorage(home,[mode]);
  });
  const url = await listening.promise;
  const origin = new URL(url).origin;
  const post = (from: string) => fetch(url+"setup/sqlite",{method:"POST",headers:{origin:from,"X-Setup":"1"}});
  const page = await (await fetch(url)).text();
  assert.match(page,/SQLite/);
  assert.match(page,/PostgreSQL/);
  assert.match(page,/MySQL 8/);
  assert.equal((await post("https://other.invalid")).status,403);
  const first = post(origin);
  await entered.promise;
  try {
    assert.equal((await post(origin)).status,409);
    assert.equal(existsSync(join(home,marker)),false);
  } finally { confirm.resolve(); }
  assert.deepEqual(await (await first).json(),{backend:"sqlite",current:migrations.length});
  await server;
  databaseAt(home)?.close();
  for (const error of [new MysqlLoginRequired(), new Error("sensitive connection details")]) {
    const address = signal<string>();
    const failed = assert.rejects(chooseStorage(address.resolve, async () => { throw error; }), error);
    const base = await address.promise;
    const response = await fetch(base + "setup/mysql", { method: "POST", headers: { origin: new URL(base).origin, "X-Setup": "1" } });
    assert.equal(response.status, 400);
    assert.equal(await response.text(), error instanceof MysqlLoginRequired ? "mysql-secure-login" : "");
    await failed;
  }
});

test("managed Postgres uses a separate profile, persistent storage, loopback and no embedded URI", () => {
  const name = "lumenbox-0123456789abcdef";
  const yaml = postgresCompose(name,55432);
  assert.match(yaml,/profiles: \[postgres\]/);
  assert.match(yaml,/127\.0\.0\.1:55432:5432/);
  assert.match(yaml,/data:\/var\/lib\/postgresql\/data/);
  assert.doesNotMatch(yaml,/postgresql:\/\//);
  for(const port of [1,0,65536,5432.5,NaN])assert.throws(()=>postgresCompose(name,port));
  const home = tempDir("setup-invalid-");
  for (const args of [["postgres","postgres://example.invalid"],["managed","0"],["sqlite","extra"],["mysql"],["mysql","mysql://example.invalid/db"]]) {
    assert.throws(()=>installStorage(home,args));
    assert.equal(existsSync(join(home,marker)),false);
    assert.equal(existsSync(home+".postgres"),false);
  }
});
