import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { backup, DatabaseSync } from "node:sqlite";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { borrowDesktop, copyLogin, profileOf, returnDesktop } from "./borrowed-desktop.ts";

useTempDirCleanup();

const digest = (path: string) => createHash("sha256").update(readFileSync(path)).digest("hex");

/** A profile as the box's Chromium leaves one: a cookie database, local storage, and what is not a login. */
function agentProfile(home: string, index: number): string {
  const profile = profileOf(index, home);
  mkdirSync(join(profile, "Default", "Local Storage", "leveldb"), { recursive: true });
  const cookies = new DatabaseSync(join(profile, "Default", "Cookies"));
  cookies.exec("PRAGMA journal_mode=delete; CREATE TABLE cookies(host_key TEXT, name TEXT, encrypted_value BLOB)");
  cookies.prepare("INSERT INTO cookies VALUES (?, ?, ?)").run("portal.example", "session", Buffer.from("v10sealed"));
  cookies.close();
  for (const name of ["CURRENT", "MANIFEST-000001", "000003.log", "LOCK"]) writeFileSync(join(profile, "Default", "Local Storage", "leveldb", name), name);
  writeFileSync(join(profile, "Default", "History"), "visited pages");
  writeFileSync(join(profile, "Default", "Login Data"), "saved passwords");
  writeFileSync(join(profile, "Local State"), "{}");
  return profile;
}

test("the login is copied one way: cookies and local storage, nothing else, and the agent's profile is untouched (INV-2684)", async () => {
  const home = tempDir("agentbox-borrow-");
  const from = agentProfile(home, 2), cookies = join(from, "Default", "Cookies"), before = digest(cookies);
  const to = profileOf(5, home);
  mkdirSync(join(to, "Default"), { recursive: true });
  writeFileSync(join(to, "Default", "History"), "a previous run's pages");

  const copied = await copyLogin(from, to);

  assert.deepEqual(copied.sort(), ["Default/Cookies", "Default/Local Storage/leveldb/000003.log", "Default/Local Storage/leveldb/CURRENT", "Default/Local Storage/leveldb/MANIFEST-000001"]);
  const copy = new DatabaseSync(join(to, "Default", "Cookies"), { readOnly: true });
  assert.deepEqual(copy.prepare("SELECT host_key, name FROM cookies").all().map(row => ({ ...row })), [{ host_key: "portal.example", name: "session" }], "the login the browser will send");
  copy.close();
  assert.deepEqual(readdirSync(join(to, "Default")).sort(), ["Cookies", "Local Storage"], "no history, no saved passwords, nothing a previous run left");
  assert.equal(existsSync(join(to, "Local State")), false, "the box's cookies open without it");
  assert.equal(digest(cookies), before, "the agent's own cookie database is byte for byte what it was");
});

test("the cookie database is copied whole while the agent's browser keeps writing to it (INV-2684)", async () => {
  const home = tempDir("agentbox-borrow-");
  const path = join(home, "live.db");
  const writer = new DatabaseSync(path);
  writer.exec("PRAGMA journal_mode=delete; CREATE TABLE cookies(k INTEGER PRIMARY KEY, v BLOB)");
  const insert = writer.prepare("INSERT OR REPLACE INTO cookies VALUES (?, randomblob(2000))");
  writer.exec("BEGIN"); for (let k = 0; k < 500; k++) insert.run(k); writer.exec("COMMIT");
  // The way copyLogin copies: one step under one read lock. Commits keep landing while it runs.
  const source = new DatabaseSync(path, { readOnly: true, timeout: 5_000 });
  let done = false;
  const copying = backup(source, join(home, "copy.db"), { rate: -1 }).finally(() => { done = true; });
  for (let round = 0; !done && round < 2_000; round++) {
    try { writer.exec("BEGIN IMMEDIATE"); for (let k = 0; k < 50; k++) insert.run((round * 50 + k) % 800); writer.exec("COMMIT"); } catch { try { writer.exec("ROLLBACK"); } catch { /* not begun */ } }
    await new Promise(resolve => setImmediate(resolve));
  }
  await copying;
  source.close();
  writer.close();
  const copy = new DatabaseSync(join(home, "copy.db"), { readOnly: true });
  assert.equal(Object.values(copy.prepare("PRAGMA integrity_check").get() as object)[0], "ok");
  assert.ok((copy.prepare("SELECT count(*) AS n FROM cookies").get() as { n: number }).n >= 500, "every row committed before the copy began");
  copy.close();
});

test("a desktop is lent with the login in place before it starts, refused when it is not free, and given back with its copy deleted (INV-2684)", async () => {
  const home = tempDir("agentbox-borrow-");
  agentProfile(home, 2);
  const calls: string[] = [];
  const running = new Set<number>([2]);
  const displays = {
    assertOwner: (index: number, owner: string | undefined) => { calls.push(`owner ${index} ${owner}`); },
    has: (index: number) => running.has(index),
    ensure: async (index: number) => {
      calls.push(`ensure ${index} with login ${existsSync(join(profileOf(index, home), "Default", "Cookies"))}`);
      running.add(index);
      return {} as never;
    },
    stopNow: async (index: number) => { calls.push(`stop ${index}`); running.delete(index); return { stopped: true }; },
  };

  assert.deepEqual(await borrowDesktop(displays, { index: 5, from: 2, owner: "ada-claim" }, home), { index: 5, copied: ["Default/Cookies", "Default/Local Storage/leveldb/000003.log", "Default/Local Storage/leveldb/CURRENT", "Default/Local Storage/leveldb/MANIFEST-000001"] });
  assert.deepEqual(calls, ["owner 5 ada-claim", "owner 2 ada-claim", "ensure 5 with login true"], "the desktop is brought up once its browser profile holds the login");
  await assert.rejects(borrowDesktop(displays, { index: 5, from: 2, owner: "ada-claim" }, home), /running already/, "a running desktop is somebody's");
  await assert.rejects(borrowDesktop(displays, { index: 2, from: 2, owner: "ada-claim" }, home), /another one/, "never the agent's own");

  calls.length = 0;
  const forgotten: number[] = [];
  assert.deepEqual(await returnDesktop(displays, { forget: index => forgotten.push(index) }, { index: 5, owner: "ada-claim" }, home), { stopped: true });
  assert.deepEqual([calls, forgotten], [["owner 5 ada-claim", "stop 5"], [5]]);
  assert.equal(existsSync(profileOf(5, home)), false, "the copied login is gone");
  assert.ok(existsSync(join(profileOf(2, home), "Default", "Cookies")), "and the agent's own is where it was");
});
