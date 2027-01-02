/**
 * Settings → Audit's timeline (INV-2315): the ledgers' lines put one way, newest first, each filter on its own, pages
 * that neither skip nor repeat a line, nothing a reader could not see otherwise — and the episode the pane is for: a
 * desktop opened, a role changed and a secret read, found by filtering on the person.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { auditTimeline, type TimelineNames } from "./audit-timeline.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

const PASSWORD = "payroll-password-value-123";
const PRIVATE = "the salary table for March";
const line = (o: unknown) => `${JSON.stringify(o)}\n`;

const NAMES: TimelineNames = {
  person: id => ({ "p-admin": "Admin", "p-ann": "Ann", "p-bo": "Bo" })[id],
  agent: id => ({ "a-ann": { name: "Ann's agent", box: "box-ann" }, "a-bo": { name: "Bo's agent", box: "box-bo" } })[id],
  box: id => ({ "box-ann": { name: "Ann's sandbox", owner: "p-ann" }, "box-bo": { name: "Bo's sandbox", owner: "p-bo" } })[id],
};

function home(): string {
  const root = tempDir("agentbox-audit-timeline-");
  writeFileSync(join(root, "administration.jsonl"), line({ at: "2026-09-08T10:00:00Z", act: "people.role", by: "p-admin", role: "admin", person: "p-ann", before: "viewer", after: "driver", address: "10.0.0.5", door: "dingtalk" })
    + line({ at: "2026-09-08T11:00:00Z", act: "personal-box.keep", by: "p-admin", box: "box-bo" }));
  writeFileSync(join(root, "desktop-sessions.jsonl"), line({ at: "2026-09-08T12:00:00Z", event: "opened", stream: "s1", person: "p-admin", box: "box-ann", display: 1, agent: "a-ann", mode: "control", by: "session" })
    + line({ at: "2026-09-08T12:30:00Z", event: "closed", stream: "s1", person: "p-admin", box: "box-ann", mode: "control", seconds: 1800, input: true, reason: "left" }));
  writeFileSync(join(root, "vault-audit.jsonl"), line({ at: "2026-09-08T13:00:00Z", secretId: "PAYROLL_PASSWORD", agentId: "a-ann", where: "sandbox", command: PRIVATE, allowed: true }));
  writeFileSync(join(root, "sign-ins.jsonl"), line({ at: "2026-09-08T09:00:00Z", door: "dingtalk", outcome: "signed-in", address: "10.0.0.7", account: "p-bo" })
    + line({ at: "2026-09-08T09:01:00Z", door: "invite-code", outcome: "failed", address: "203.0.113.9", reason: "unknown-code" }));
  writeFileSync(join(root, "activations.jsonl"), line({ type: "told", at: "2026-09-08T08:00:00Z", by: "activation", principalId: "p-bo", delivered: true }));
  writeFileSync(join(root, "org-skills.jsonl"), line({ at: "2026-09-08T07:00:00Z", act: "publish", slug: "expenses", by: "p-admin", version: 1 }));
  writeFileSync(join(root, "policy.2026-09.jsonl"), line({ at: "2026-09-08T14:00:00Z", kind: "approval-requested", id: "ap1", agentId: "a-bo", description: `send ${PRIVATE}`, fingerprint: "f1" }));
  writeFileSync(join(root, "policy.jsonl"), line({ at: "2026-09-08T14:01:00Z", kind: "approval-granted", id: "ap1", by: "p-bo" }));
  writeFileSync(join(root, "memory-audit.jsonl"), line({ at: "2026-09-08T15:00:00Z", by: "p-admin", agentId: "a-bo", scope: "own", action: "edit", key: "k", before: PRIVATE, after: `${PRIVATE}!` }));
  writeFileSync(join(root, "tokens.jsonl"), line({ at: "2026-09-08T16:00:00Z", event: "minted", kind: "side-door", for: "p-ann", label: "laptop", by: "p-ann", note: PASSWORD }));
  return root;
}

test("every ledger's lines come back one way, newest first, with names and without a secret's value or what is in a sandbox", async () => {
  const root = home();
  try {
    const page = await auditTimeline(root, {}, NAMES, new Map([["vault:PAYROLL_PASSWORD", PASSWORD]]));
    assert.deepEqual(page.rows.map(row => row.act), [
      "token.minted", "memory.edit", "approval.granted", "approval.asked", "vault.read", "desktop.closed", "desktop.opened",
      "personal-box.keep", "people.role", "sign-in.failed", "sign-in.signed-in", "activation.told", "org-skill.publish",
    ]);
    const role = page.rows.find(row => row.act === "people.role")!;
    assert.deepEqual([role.byName, role.personName, role.before, role.after, role.address, role.door], ["Admin", "Ann", "viewer", "driver", "10.0.0.5", "dingtalk"]);
    const read = page.rows.find(row => row.act === "vault.read")!;
    assert.equal(read.secretUse, "sandbox");
    assert.deepEqual([read.byName, read.subject, read.boxName, read.ownerName], ["Ann's agent", "PAYROLL_PASSWORD", "Ann's sandbox", "Ann"]);
    assert.equal(page.rows.find(row => row.act === "approval.granted")!.subject, "Bo's agent", "a decision names the agent its request did");
    assert.deepEqual(page.kinds, ["activation", "approval", "desktop", "memory", "org-skill", "people", "personal-box", "sign-in", "token", "vault"]);
    const all = JSON.stringify(page);
    assert.ok(!all.includes(PASSWORD), "never a secret's value");
    assert.ok(!all.includes(PRIVATE), "never the command an approval was about or a memory's text");
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("each filter on its own, and pages that neither skip nor repeat a line", async () => {
  const root = home();
  try {
    const acts = async (query: Parameters<typeof auditTimeline>[1]) => (await auditTimeline(root, query, NAMES)).rows.map(row => row.act);
    assert.deepEqual(await acts({ box: "box-bo" }), ["memory.edit", "approval.granted", "approval.asked", "personal-box.keep"]);
    assert.deepEqual(await acts({ kind: "desktop" }), ["desktop.closed", "desktop.opened"]);
    assert.deepEqual(await acts({ kind: "people.role" }), ["people.role"]);
    assert.deepEqual(await acts({ from: "2026-09-08T12:00:00Z", to: "2026-09-08T13:00:00Z" }), ["vault.read", "desktop.closed", "desktop.opened"]);
    assert.deepEqual(await acts({ person: "p-bo" }), ["memory.edit", "approval.granted", "approval.asked", "personal-box.keep", "sign-in.signed-in", "activation.told"]);
    const seen: string[] = [];
    let before: string | undefined;
    do {
      const page = await auditTimeline(root, { limit: 4, ...(before !== undefined ? { before } : {}) }, NAMES);
      seen.push(...page.rows.map(row => row.key));
      before = page.next;
    } while (before !== undefined);
    const whole = (await auditTimeline(root, {}, NAMES)).rows.map(row => row.key);
    assert.deepEqual(seen, whole);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("who opened Ann's desktop, who made her a driver and which agent read the payroll key: filtering on Ann finds all three", async () => {
  const root = home();
  try {
    const rows = (await auditTimeline(root, { person: "p-ann" }, NAMES)).rows;
    assert.deepEqual(rows.map(row => [row.act, row.byName]), [
      ["token.minted", "Ann"], ["vault.read", "Ann's agent"], ["desktop.closed", "Admin"], ["desktop.opened", "Admin"], ["people.role", "Admin"],
    ]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("the timeline distinguishes an upload request from its receipt and keeps the target ID", async () => {
  const root = tempDir("audit-upload-");
  const event = { act: "file.upload", agentId: "a-ann", by: "operator", requestId: "request-7", connectionId: "connection-2", door: "local-owner" };
  writeFileSync(join(root, "administration.jsonl"), line({ ...event, at: "2026-09-08T10:00:00Z", phase: "requested" })
    + line({ ...event, at: "2026-09-08T10:00:01Z", phase: "completed", fileId: "file-8", body: PRIVATE }));
  const { rows } = await auditTimeline(root, {}, NAMES);
  assert.deepEqual(rows.map(r => r.phase), ["completed", "requested"]);
  assert.equal(rows[0]?.subject, "Ann's agent");
  assert.equal(rows[0]?.fileId, "file-8");
  assert.ok(rows.every(row => row.agentId === "a-ann" && row.requestId === "request-7"));
  assert.ok(!JSON.stringify(rows).includes(PRIVATE));
});

test("default permission requests show their direction without projecting arbitrary targets", async () => {
  const root = tempDir("agentbox-audit-modes-");
  writeFileSync(join(root, "administration.jsonl"), ["always_ask", "important_only", PRIVATE].map((to, i) =>
    line({ at: `2026-09-08T10:0${i}:00Z`, act: "permissions.default", by: "operator", to })).join(""));
  const page = await auditTimeline(root, {}, NAMES, new Map());
  assert.deepEqual(page.rows.map(row => row.requestedMode), [undefined, "important_only", "always_ask"]);
  assert.ok(!JSON.stringify(page).includes(PRIVATE));
});

test("skill updates and rollbacks show the preceding live version across the audit window", async () => {
  const root = tempDir("audit-skills-");
  const rows = [
    { act: "publish", version: 1 },
    { act: "publish", slug: "other", version: 3 },
    { act: "update", version: 2 },
    { act: "rollback", version: 3, fromVersion: 1 },
    { act: "withdraw" },
    { act: "publish", version: 4 },
    { act: "update", slug: "unknown", version: 8 },
  ];
  writeFileSync(join(root, "org-skills.jsonl"), rows.map((entry, i) => line({ at: new Date(i * 1000).toISOString(), slug: "manual", ...entry })).join(""));
  const page = await auditTimeline(root, { from: new Date(2000).toISOString() }, NAMES);
  assert.deepEqual(page.rows.map(row => [row.before, row.after]), [
    [undefined, "v8"], [undefined, "v4"], [undefined, undefined], ["v2", "v3"], ["v1", "v2"],
  ]);
});

test("joining: what was approved, for whom and why, under either person's name, also in lines older than the roster id and for people no longer on it", async () => {
  const root = tempDir("audit-joining-"), source = { channelId: "ding", incarnation: 1, tenantKey: "k" };
  const at = (minute: number) => new Date(Date.parse("2026-12-01T08:00:00Z") + minute * 60_000).toISOString();
  const people = Array.from({ length: 60 }, (_, n) => ({ subject: `s${n}`, name: `Person ${n}` }));
  const write = (admin: object[]) => {
    writeFileSync(join(root, "administration.jsonl"), admin.map(line).join(""));
    writeFileSync(join(root, "activations.jsonl"), [
      { type: "request", subject: "cho", name: "Cho" },
      // As written before 0.5.34: the Admin by their sign-in, and no department.
      { type: "activate-person", subject: "cho", name: "Cho", role: "driver", by: "web:ana", listed: false },
      { type: "enrolled", people: [{ subject: "cho", principalId: "p-cho" }] },
      { type: "activate-department", by: "p-admin", role: "viewer", department: { vendorId: "7", name: "Sales" }, includeSub: true, count: 60, alreadyActive: 3, people },
      { type: "request", subject: "zoe", name: "Zoe" },
      { type: "dismiss", subject: "zoe", name: "Zoe", by: "p-admin", reason: "Not with us" },
      { type: "hold", reason: "many", standing: 61, people: people.slice(0, 7) },
      { type: "left-confirmed", by: "p-admin", count: 7, people: people.slice(0, 7) },
    ].map((event, n) => line({ at: at(n), source, ...event })).join(""));
  };
  write([]);
  const names: TimelineNames = { ...NAMES, holder: signIn => signIn === "web:ana" ? { id: "p-admin", name: "Admin" } : undefined };
  const find = async (person: string, by = names) => (await auditTimeline(root, { person, kind: "activation" }, by)).rows.reverse();

  const cho = await find("p-cho");
  assert.deepEqual(cho.map(row => [row.act, row.personName ?? row.people?.[0]?.name]), [["activation.request", "Cho"], ["activation.activate-person", "Cho"], ["activation.enrolled", "Cho"]], "the request came before there was a roster person");
  assert.equal(cho[0]!.by, "p-cho", "asking is their own act");
  assert.deepEqual([cho[1]!.role, cho[1]!.unlisted, cho[1]!.departments], ["driver", true, undefined], "no department is made up for a line that has none");
  assert.deepEqual([cho[1]!.by, cho[1]!.byName, cho[1]!.byHolder, cho[1]!.byHolderName], ["web:ana", undefined, "p-admin", "Admin"], "the line stays as written, and who holds that sign-in is said beside it");

  // The Admin's own name finds every decision they made, the old one too, and the whole department is one line with its facts.
  const admin = await find("p-admin");
  assert.deepEqual(admin.map(row => row.act), ["activation.activate-person", "activation.activate-department", "activation.dismiss", "activation.left-confirmed"]);
  const sales = admin[1]!;
  assert.deepEqual([sales.role, sales.departments, sales.includeSub, sales.count, sales.alreadyActive, sales.people!.length], ["viewer", ["Sales"], true, 60, 3, 50]);
  const last = await find("ding:s59");
  assert.deepEqual(last.map(row => [row.act, row.people![0]!.name]), [["activation.activate-department", "Person 59"]], "whoever is looked for is among the names shown");
  assert.deepEqual((await find("ding:s2")).map(row => [row.act, row.byName ?? row.by, row.held]), [["activation.activate-department", "Admin", undefined], ["activation.hold", "sync", "many"], ["activation.left-confirmed", "Admin", undefined]]);

  // Zoe was never let in: no roster holds her, and her request and the answer are still found, by name.
  const zoe = await find("ding:zoe"), page = await auditTimeline(root, {}, names);
  assert.deepEqual(zoe.map(row => [row.act, row.personName, row.note]), [["activation.request", "Zoe", undefined], ["activation.dismiss", "Zoe", "Not with us"]]);
  assert.deepEqual(page.former.filter(person => ["p-cho", "ding:zoe"].includes(person.id)), [{ id: "p-cho", name: "Cho" }, { id: "ding:zoe", name: "Zoe" }]);

  // A sign-in an Admin moved since says nothing about who held it then: nobody is named for it, and nobody is found by it.
  write([{ at: at(90), act: "people.sign-in-link", by: "p-admin", person: "p-admin", subject: "web:ana" }]);
  assert.equal((await find("p-cho"))[1]!.byHolder, undefined);
  assert.ok(!(await find("p-admin")).some(row => row.act === "activation.activate-person"));
  // Nor does a person an Admin added since, with a sign-in somebody removed had before: adding them names no sign-in.
  write([{ at: at(90), act: "people.add", by: "p-admin", person: "p-admin", after: "admin" }]);
  assert.equal((await find("p-cho"))[1]!.byHolder, undefined);
});

test("joining: a directory id that became somebody else later does not take the earlier lines with it", async () => {
  const root = tempDir("audit-joining-moved-"), source = { channelId: "ding", incarnation: 1, tenantKey: "k" };
  const at = (minute: number) => new Date(Date.parse("2026-12-01T08:00:00Z") + minute * 60_000).toISOString(), bo = { subject: "bo", name: "Bo" };
  const write = (admin: object[]) => {
    writeFileSync(join(root, "administration.jsonl"), admin.map(line).join(""));
    writeFileSync(join(root, "activations.jsonl"), ([
      [0, { type: "request", ...bo }], [1, { type: "enrolled", people: [{ subject: "bo", principalId: "p-first" }] }],
      [2, { type: "hold", reason: "many", standing: 9, people: [bo] }], [20, { type: "request", ...bo }], [21, { type: "admitted", subject: "bo", principalId: "p-second" }],
    ] as [number, object][]).map(([minute, event]) => line({ at: at(minute), source, ...event })).join(""));
  };
  const acts = async (person: string) => (await auditTimeline(root, { person, kind: "activation" }, NAMES)).rows.reverse().map(row => [row.act, row.personName ?? row.people?.[0]?.name]);
  for (const change of [{ act: "people.remove", person: "p-first" }, { act: "people.sign-in-revoke", person: "p-first", subject: "ding:bo" }]) {
    write([{ at: at(10), by: "p-admin", ...change }]);
    assert.deepEqual(await acts("p-first"), [["activation.request", "Bo"], ["activation.enrolled", "Bo"], ["activation.hold", "Bo"]], change.act);
    assert.deepEqual(await acts("p-second"), [["activation.request", "Bo"], ["activation.admitted", "Bo"]], change.act);
    assert.deepEqual((await auditTimeline(root, {}, NAMES)).former.map(person => person.id), ["p-first", "p-second"], "both can still be looked up");
  }
});

test("joining: whether a person heard what was decided is a line of its own, by the Admin who decided", async () => {
  const root = tempDir("audit-joining-told-"), source = { channelId: "ding", incarnation: 1, tenantKey: "k" }, at = (minute: number) => `2026-12-01T08:0${minute}:00.000Z`;
  writeFileSync(join(root, "activations.jsonl"), [
    { type: "request", subject: "bo", name: "Bo" }, { type: "dismiss", subject: "bo", name: "Bo", by: "p-admin" }, { type: "told", by: "p-admin", subject: "bo", delivered: false, decision: "refused" },
    { type: "told", by: "p-admin", subject: "cy", principalId: "p-cy", delivered: true, decision: "approved" }, { type: "told", by: "activation", subject: "cy", principalId: "p-cy", delivered: true },
  ].map((event, n) => line({ at: at(n), source, ...event })).join(""));
  const rows = (await auditTimeline(root, { kind: "activation" }, NAMES)).rows.reverse();
  assert.deepEqual(rows.slice(2).map(row => [row.act, row.by]), [["activation.not-told-refused", "p-admin"], ["activation.told-approved", "p-admin"], ["activation.told", "activation"]]);
});
