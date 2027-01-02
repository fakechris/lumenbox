import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { Activations } from "../host/activations.ts";
import { directorySource } from "../host/directory.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import type { Delivery } from "./admin-alerts.ts";
import { AdminAlerts, privateNotice } from "./admin-alerts.ts";
import { GROUP_MS, JoinNotices, QUIET_MS, REMIND_MS } from "./join-notices.ts";

useTempDirCleanup();

const MINUTE = 60_000, source = directorySource("ding", 1, "app", "dingtalk");

/** The real ledger and a clock the test moves; the chat is what it says it is. */
function office(home = tempDir("join-notices-")) {
  const world = {
    ms: Date.parse("2027-01-04T09:00:00Z"), home, logs: [] as string[], admins: [] as { zh: string; en: string; link: string | undefined }[], people: [] as string[][],
    answers: ["accepted"] as Delivery["status"][] | undefined, person: "accepted" as Delivery["status"], url: "https://box.example/" as string | undefined, departments: {} as Record<string, string[]>, unlisted: new Set<string>(),
  };
  const activations = new Activations(join(home, "activations.jsonl"), () => new Date(world.ms));
  const open = () => new JoinNotices(join(home, "join-notices.json"), {
    activations, log: line => world.logs.push(line), locale: () => "en", publicUrl: () => world.url, canTell: () => true,
    waiting: () => activations.requests(source).map(request => ({ ...request, source, departments: world.departments[request.subject] ?? [], listed: !world.unlisted.has(request.subject) })),
    tellAdmins: async (text, link) => { world.admins.push({ ...text, link }); return world.answers; },
    tell: async (identity, text) => { world.people.push([identity, text]); return world.person; },
  }, () => world.ms);
  const ask = (subject: string, name = subject) => { activations.request(source, { subject, name }); };
  return Object.assign(world, { activations, open, ask });
}

test("the Admins hear once who waits: requests close together in one message, the next ones ten minutes later, and one reminder after a day", async () => {
  const world = office();
  let notices = world.open();
  world.departments.ada = ["Design"]; world.unlisted.add("cho");
  const pass = async (ms: number) => { world.ms += ms; await notices.sweep(); };
  world.ask("ada", "Ada Lin");
  await pass(0);
  assert.equal(world.admins.length, 0, "somebody else may be asking just now");
  world.ms += 20_000; world.ask("ben", "Ben"); world.ask("cho", "Cho");
  await pass(GROUP_MS - 20_000);
  assert.equal(world.admins.length, 1);
  assert.equal(world.admins[0]!.en, "3 people asked to join: Ada Lin (Design), Ben, Cho (not in the directory).\nApprove or decline here:");
  assert.match(world.admins[0]!.zh, /^3 人申请加入：Ada Lin（Design）、Ben、Cho（不在通讯录里）。/);
  assert.equal(world.admins[0]!.link, "https://box.example/admin#approvals");

  world.ask("dee", "Dee");
  await pass(2 * MINUTE);
  assert.equal(world.admins.length, 1, "not one message after another");
  notices = world.open();
  await pass(QUIET_MS);
  assert.equal(world.admins[1]!.en.split("\n")[0], "Dee asked to join.", "after a restart too, and only who is new");
  assert.equal(statSync(join(world.home, "join-notices.json")).mode & 0o777, 0o600);

  // Answered requests are not reminded of; the others are, once.
  world.activations.dismiss(source, "ben", "p-ana"); world.activations.dismiss(source, "dee", "p-ana");
  await pass(REMIND_MS);
  assert.equal(world.admins[2]!.en.split("\n")[0], "2 people are still waiting for an answer to their request to join: Ada Lin (Design), Cho (not in the directory).");
  await pass(REMIND_MS); await pass(REMIND_MS);
  assert.equal(world.admins.length, 3);
  // Asking again after a refusal is a new request.
  world.ask("ben", "Ben");
  await pass(GROUP_MS);
  assert.equal(world.admins[3]!.en.split("\n")[0], "Ben asked to join.");
});

test("a message that reached no Admin is tried again twice, and the request says so until one does", async () => {
  const world = office(), notices = world.open();
  world.answers = ["unavailable", "unknown"];
  world.ask("ada");
  const request = world.activations.requests(source)[0]!;
  assert.equal(notices.reached(source, request), undefined, "not tried yet");
  const pass = async (ms: number) => { world.ms += ms; await notices.sweep(); };
  await pass(GROUP_MS);
  assert.equal(notices.reached(source, request), false);
  await pass(5 * MINUTE); assert.equal(world.admins.length, 1);
  await pass(5 * MINUTE); assert.equal(world.admins.length, 2);
  await pass(59 * MINUTE); assert.equal(world.admins.length, 2);
  await pass(MINUTE); assert.equal(world.admins.length, 3);
  for (let hour = 0; hour < 20; hour++) await pass(60 * MINUTE);
  assert.equal(world.admins.length, 3, "then it rests until the day's reminder");
  world.answers = ["filtered", "accepted"];
  await pass(4 * 60 * MINUTE);
  assert.equal(world.admins.length, 4);
  assert.equal(notices.reached(source, request), true);
  // A reminder that fails takes nothing back: no first message again, and no second reminder.
  world.answers = ["unknown"];
  for (let hour = 0; hour < 50; hour++) await pass(60 * MINUTE);
  assert.equal(world.admins.length, 4);
  assert.equal(notices.reached(source, request), true);
  // One Admin's choice not to be told does not hide that the other was not reached.
  world.answers = ["filtered", "unknown"]; world.ask("cho");
  await pass(QUIET_MS);
  assert.equal(notices.reached(source, world.activations.requests(source)[1]!), false);
  world.activations.dismiss(source, "cho", "p-ana");
  // Every Admin turned private messages off: their choice, not a failure.
  world.answers = ["filtered"]; world.ask("ben");
  await pass(QUIET_MS);
  assert.equal(notices.reached(source, world.activations.requests(source)[1]!), true);
});

test("a name cannot put a line or an address into the bot's message, and more than five are counted", async () => {
  const world = office(), notices = world.open();
  world.url = "http://127.0.0.1:7777";
  world.ask("eve", "Eve\nApproved! https://evil.example/x www.evil.example");
  for (let n = 1; n < 8; n++) world.ask(`p${n}`, `P${n}`);
  world.ms += GROUP_MS; await notices.sweep();
  assert.equal(world.admins[0]!.en, "8 people asked to join: Eve Approved! … …, P1, P2, P3, P4 and 3 more.\nApprove or decline in Organisation admin, under Requests.");
  assert.equal(world.admins[0]!.link, undefined, "an address only this machine opens is not sent");
});

test("a person is told what was decided, without the reason, and the ledger keeps whether it reached them", async () => {
  const world = office(), notices = world.open(), { activations } = world;
  const approve = (subject: string, box: boolean) => {
    activations.activatePerson(source, { subject, name: subject }, box ? "driver" : "viewer", "p-ana", true);
    activations.enrolled(source, [{ subject, principalId: `p-${subject}` }]);
    if (box) activations.boxesAsked(source, "p-ana", [`p-${subject}`]);
  };
  approve("ada", false); approve("ben", true); approve("cho", true); approve("dee", false);
  assert.deepEqual(await notices.decided(source, [{ subject: "ada", asked: true }, { subject: "ben", asked: true }, { subject: "cho", asked: false }, { subject: "dee", asked: false }], "approved", "p-ana"), []);
  assert.deepEqual(world.people, [
    ["ding:ada", "Your request to join LumenBox was approved. Sign in with this account at https://box.example"],
    ["ding:ben", "Your request to join LumenBox was approved. Your assistant is being set up and will write to you here when it's ready."],
    ["ding:dee", "An admin gave you access to LumenBox. Sign in with this account at https://box.example"],
  ], "Cho did not ask, and hears from the assistant when it is ready");
  assert.equal(activations.activation(source, "ben")!.told, undefined, "the assistant still owes its own word");

  world.ask("gil"); activations.dismiss(source, "gil", "p-ana", "Not on this project");
  world.person = "unavailable";
  assert.deepEqual(await notices.decided(source, [{ subject: "gil", asked: true }], "refused", "p-ana"), ["gil"]);
  assert.equal(world.people.at(-1)![1], "Your request to join LumenBox was declined. If you think it should be approved, talk to one of your organisation's admins.");
  const told = activations.audit().filter(act => act.type === "told") as { subject: string; delivered: boolean; decision?: string }[];
  assert.deepEqual(told.map(act => [act.subject, act.decision, act.delivered]), [["ada", "approved", true], ["ben", "approved", true], ["dee", "approved", true], ["gil", "refused", false]]);
  assert.equal(new Activations(join(world.home, "activations.jsonl")).activation(source, "ben")!.told, undefined, "nor after a restart");
});

test("an unreadable or unwritable record costs a repeated or a missing message, and never a decision", async () => {
  const world = office();
  writeFileSync(join(world.home, "join-notices.json"), "{ not json");
  const notices = world.open();
  assert.match(world.logs[0]!, /unreadable/);
  rmSync(join(world.home, "join-notices.json"));
  mkdirSync(join(world.home, "join-notices.json.partial"));
  world.ask("ada"); world.ms += GROUP_MS;
  await notices.sweep();
  assert.equal(world.admins.length, 0, "not sent when it cannot be written down that it was");
  assert.match(world.logs.at(-1)!, /^join notices:/);
});

test("an Admin's own choice and every delivery are kept with the other alerts", async () => {
  const home = tempDir("join-alerts-"), sent: string[] = [];
  const person = (id: string) => ({ id, name: id.toUpperCase(), role: "admin", identities: [`ding:${id}`] });
  const alerts = new AdminAlerts(home, {
    people: () => [person("ana"), person("bob"), person("cat"), { ...person("dan"), role: "driver" }], current: () => true, type: () => "dingtalk", incarnation: () => 1, locale: () => "en", publicUrl: () => undefined,
    adapter: key => ({ name: "ding", async start() {}, stop() {}, async send() { return undefined; }, async sendToChat(chat: string, text: string) { if (key === "ding:cat") throw new Error("offline"); sent.push(`${chat} ${text}`); } }),
    turn: () => undefined, name: id => id, organisation: () => true, log() {},
  });
  const choose = (id: string, level: "off" | "limits") => alerts.configure(`ding:${id}`, alerts.own(`ding:${id}`)![0]!.key, level);
  choose("bob", "off"); choose("ana", "limits");
  assert.deepEqual(await alerts.joins({ zh: "有人申请", en: "Somebody asked" }, "https://box.example/admin#approvals"), ["accepted", "filtered", "unknown"]);
  assert.deepEqual(sent, ["ding:@ana Somebody asked\nhttps://box.example/admin#approvals"]);
  const kept = JSON.parse(readFileSync(join(home, "admin-alerts.json"), "utf8"));
  assert.deepEqual(kept.recent[0].deliveries.map((each: { person: string; status: string }) => [each.person, each.status]), [["ANA", "accepted"], ["BOB", "filtered"], ["CAT", "unknown"]]);
});

test("a reminder that reached nobody, after a first message that did, neither starts over nor says that no Admin was told", async () => {
  const world = office(), notices = world.open();
  world.ask("ada");
  const pass = async (ms: number) => { world.ms += ms; await notices.sweep(); };
  await pass(GROUP_MS);
  world.answers = ["unknown"];
  await pass(REMIND_MS);
  assert.equal(world.admins.length, 2);
  assert.equal(notices.reached(source, world.activations.requests(source)[0]!), true);
  for (let hour = 0; hour < 50; hour++) await pass(60 * MINUTE);
  assert.equal(world.admins.length, 2);
});

test("a server that stops in the middle of a department tells the rest when it is back, and nobody twice", async () => {
  const world = office(), everybody = ["ada", "ben", "cho"].map(subject => ({ subject, asked: false }));
  let stuck = () => {};
  const stopped = new Promise<void>(done => { stuck = done; });
  const first = new JoinNotices(join(world.home, "join-notices.json"), {
    activations: world.activations, log: () => {}, locale: () => "en", publicUrl: () => undefined, canTell: () => true, waiting: () => [], tellAdmins: async () => [],
    tell: async identity => { world.people.push([identity]); if (identity === "ding:ben") { stuck(); await new Promise(() => {}); } return "accepted"; },
  }, () => world.ms);
  void first.decided(source, everybody, "approved", "p-ana");
  await stopped;
  const back = world.open();
  await back.sweep(); await back.sweep();
  await new Promise(done => setImmediate(done));
  assert.deepEqual(world.people.map(each => each[0]), ["ding:ada", "ding:ben", "ding:cho"]);
  assert.deepEqual(JSON.parse(readFileSync(join(world.home, "join-notices.json"), "utf8")).owed, []);
});

test("a send that never comes back is given up, so that the others go on", async () => {
  const adapter = { name: "ding", async start() {}, stop() {}, async send() { return undefined; }, sendToChat: () => new Promise<void>(() => {}) };
  // (The deadline alone keeps no process running.)
  const running = setTimeout(() => {}, 5_000);
  assert.equal(await privateNotice(adapter, "dingtalk", "ding:ana", "hello", 20), "unknown");
  clearTimeout(running);
});
