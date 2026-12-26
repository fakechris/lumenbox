/**
 * Tests for the people roster.
 *
 * The load-bearing claims: an unknown identity is a viewer (so a fresh install is safe
 * and works), one person's many identities resolve to one principal (so their history
 * and spend are one person's), and the file is private (it is the access-control list).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Principals, roleAtLeast, RosterIdTwice } from "./principals.ts";
import { redeemInvite } from "./invite-redeem.ts";
import { personMayDrive, turnCaller, vaultPrincipal } from "./turn-principal.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

function tempFile(): { path: string; cleanup: () => void } {
  const dir = tempDir("agentbox-principals-");
  return { path: join(dir, "principals.json"), cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

test("role ordering: admin outranks driver outranks viewer", () => {
  assert.ok(roleAtLeast("admin", "driver"));
  assert.ok(roleAtLeast("driver", "driver"));
  assert.ok(!roleAtLeast("viewer", "driver"));
  assert.ok(!roleAtLeast(undefined, "viewer"));
});

test("an unknown identity is a viewer named after itself — safe default, still works", () => {
  const { path, cleanup } = tempFile();
  try {
    const principals = new Principals(path);
    const who = principals.resolve("telegram:999");
    assert.equal(who.role, "viewer");
    assert.equal(who.name, "telegram:999");
    assert.ok(!principals.isKnown("telegram:999"));
  } finally {
    cleanup();
  }
});

test("one person's many identities resolve to one principal", () => {
  const { path, cleanup } = tempFile();
  try {
    const principals = new Principals(path);
    principals.save([
      { id: "chris", name: "Chris", role: "admin", identities: ["telegram:1", "feishu:ou_x"] },
      { id: "sam", name: "Sam", role: "driver", identities: ["telegram:2"] },
    ]);

    // Home and work are the same person.
    assert.equal(principals.resolve("telegram:1").id, "chris");
    assert.equal(principals.resolve("feishu:ou_x").id, "chris");
    assert.equal(principals.roleOf("telegram:1"), "admin");
    assert.equal(principals.roleOf("telegram:2"), "driver");

    // The file is private, because it is the access-control list.
    assert.equal(statSync(path).mode & 0o777, 0o600);

    // A second instance reads the same roster — an edit needs no restart.
    const reloaded = new Principals(path);
    assert.equal(reloaded.resolve("feishu:ou_x").name, "Chris");
  } finally {
    cleanup();
  }
});

test("legacy plain-string links read as incarnation 1 and are stamped on the next save", () => {
  const { path, cleanup } = tempFile();
  try {
    writeFileSync(
      path,
      JSON.stringify({
        principals: [
          { id: "chris", name: "Chris", role: "admin", identities: ["feishu:ou_x"] },
        ],
      })
    );
    const principals = new Principals(path);
    assert.equal(principals.resolve("feishu:ou_x").id, "chris", "legacy link resolves");

    principals.save(principals.list());
    const written = JSON.parse(readFileSync(path, "utf8"));
    assert.deepEqual(written.principals[0].identities, [
      { identity: "feishu:ou_x", incarnation: 1 },
    ]);
  } finally {
    cleanup();
  }
});

test("one identity belongs to one person: first claim wins, loudly", () => {
  const { path, cleanup } = tempFile();
  try {
    const warnings: string[] = [];
    writeFileSync(
      path,
      JSON.stringify({
        principals: [
          { id: "chris", name: "Chris", role: "admin", identities: ["feishu:ou_x"] },
          { id: "sam", name: "Sam", role: "driver", identities: ["feishu:ou_x", "telegram:2"] },
        ],
      })
    );
    const principals = new Principals(path, { warn: line => warnings.push(line) });
    // Not a coin toss over the access-control list: roster order decides.
    assert.equal(principals.resolve("feishu:ou_x").id, "chris");
    assert.equal(principals.resolve("telegram:2").id, "sam");
    assert.equal(warnings.length, 1);
    assert.match(warnings[0]!, /claimed twice/);

    // save applies the same rule, so the file never stores the conflict.
    principals.save([
      { id: "a", name: "A", role: "driver", identities: ["feishu:ou_y"] },
      { id: "b", name: "B", role: "driver", identities: ["feishu:ou_y"] },
    ]);
    assert.equal(principals.resolve("feishu:ou_y").id, "a");
  } finally {
    cleanup();
  }
});

test("a link from a retired incarnation stops resolving but survives a save round-trip", () => {
  const { path, cleanup } = tempFile();
  try {
    writeFileSync(
      path,
      JSON.stringify({
        principals: [
          {
            id: "chris",
            name: "Chris",
            role: "admin",
            identities: [
              { identity: "feishu:ou_old", incarnation: 1 },
              { identity: "telegram:1", incarnation: 1 },
            ],
          },
        ],
      })
    );
    // The feishu door has been replaced: its current incarnation is 2.
    const incarnationOf = (identity: string) => (identity.startsWith("feishu:") ? 2 : 1);
    const principals = new Principals(path, { incarnationOf });

    // The old app's subject is nobody until they bind again.
    assert.equal(principals.resolve("feishu:ou_old").role, "viewer");
    assert.ok(!principals.isKnown("feishu:ou_old"));
    // The person's other identities are untouched.
    assert.equal(principals.resolve("telegram:1").id, "chris");

    // A round-trip through the settings dialog neither resurrects nor destroys it.
    principals.save(principals.list());
    const written = JSON.parse(readFileSync(path, "utf8"));
    assert.deepEqual(written.principals[0].identities, [
      { identity: "feishu:ou_old", incarnation: 1 },
      { identity: "telegram:1", incarnation: 1 },
    ]);
    // A genuinely new feishu link, by contrast, is stamped with the current world.
    principals.save([
      { id: "chris", name: "Chris", role: "admin", identities: ["feishu:ou_old", "telegram:1", "feishu:ou_new"] },
    ]);
    const restamped = JSON.parse(readFileSync(path, "utf8"));
    const fresh = restamped.principals[0].identities.find(
      (link: { identity: string }) => link.identity === "feishu:ou_new"
    );
    assert.equal(fresh.incarnation, 2);
    assert.equal(principals.resolve("feishu:ou_new").id, "chris");
  } finally {
    cleanup();
  }
});

test("a broken file is an empty roster, not a broken server", () => {
  const { path, cleanup } = tempFile();
  try {
    writeFileSync(path, "{ not json");
    const principals = new Principals(path);
    // Everyone falls back to the viewer path; nothing throws.
    assert.equal(principals.roleOf("telegram:1"), "viewer");
    assert.deepEqual(principals.list(), []);
  } finally {
    cleanup();
  }
});

test("contact grants are revocable and do not survive a changed connection", () => {
  const { path, cleanup } = tempFile();
  let incarnation = 1;
  try {
    const roster = new Principals(path, { incarnationOf: () => incarnation });
    assert.ok(roster.setContact("door:a", "A", true));
    assert.ok(roster.setContact("door:b", "B", true));
    assert.equal(roster.setContact("web:old", "C", true), false);
    assert.equal(roster.channelContacts().length, 2);
    assert.deepEqual(roster.list(), []);
    assert.ok(roster.allowsContact("door", "door:a"));
    assert.equal(roster.isKnown("door:a"), false);
    assert.equal(roster.setContact("door:a", "A", false), true);
    roster.reload();
    assert.equal(roster.allowsContact("door", "door:a"), false);
    incarnation++;
    assert.equal(roster.allowsContact("door", "door:b"), false);
    assert.equal(roster.setContact("door:b", "B", true, 1), false);
    roster.reload();
    assert.deepEqual(roster.channelContacts(), []);
  } finally { cleanup(); }
});

// INV-3418. A person's id was their first sign-in. Ada joined from a chat account, the account passed to Bo, Bo joined with
// it, and the roster held two people under one id: Bo's turns were judged by Ada's role and read keys as Ada.
test("a sign-in that passes to somebody else brings none of the first person's standing with it (INV-3418)", () => {
  const { path, cleanup } = tempFile();
  try {
    writeFileSync(path, JSON.stringify({ installation: { mode: "organisation" }, principals: [] }));
    const principals = new Principals(path), box = { members: "everyone" } as never, account = "chat:u1";
    const invite = (role: "driver" | "viewer") => ({ role, expiresAt: Date.now() + 60_000 });
    const joined = redeemInvite(principals, invite("driver"), account, "Ada");
    assert.ok(joined.kind === "joined");
    const ada = joined.person.id;
    assert.ok(/^p-[\w-]{12}$/.test(ada) && ada !== account && ada !== "Ada", `an id of the roster's making: ${ada}`);
    // She signs in from the page too; an administrator takes the chat account off her.
    principals.save(principals.list().map(person => ({ ...person, identities: ["web:ada"] })));
    const bo = redeemInvite(principals, invite("viewer"), account, "Bo");
    assert.ok(bo.kind === "joined" && bo.person.id !== ada);
    assert.deepEqual(principals.list().map(person => [person.name, person.role, person.identities]), [["Ada", "driver", ["web:ada"]], ["Bo", "viewer", [account]]]);
    const his = principals.resolve(account);
    assert.deepEqual([his.name, his.role, principals.byId(his.id)?.name], ["Bo", "viewer", "Bo"], "his sign-in is him, and so is his id");
    assert.equal(personMayDrive(principals, his.id, box), false, "judged by his own role");
    assert.equal(personMayDrive(principals, ada, box), true);
    assert.notEqual(vaultPrincipal(turnCaller(account, undefined, principals.resolve(account).id)).principalId, ada, "and his turn reads keys as himself, not as the holder hers were saved under");
    // No save gives one id to two people.
    assert.throws(() => principals.save([...principals.list(), { id: ada, name: "Cy", role: "viewer", identities: ["web:cy"] }]), RosterIdTwice);
    assert.equal(new Principals(path).list().length, 2, "a refused save writes nothing");
    for (let n = 0; n < 50; n++) assert.ok(!principals.list().some(person => [person.id, ...person.identities].includes(principals.newId())));
  } finally { cleanup(); }
});

test("an id a file already gives to two people names nobody: both are kept and listed, neither is resolved (INV-3418)", () => {
  const { path, cleanup } = tempFile();
  try {
    // Written by an earlier build, as the steps above once left it. Nothing is migrated or rewritten.
    const link = (identity: string) => ({ identity, incarnation: 1 });
    writeFileSync(path, JSON.stringify({ installation: { mode: "organisation" }, principals: [
      { id: "chat:u1", name: "Ada", role: "driver", identities: [link("web:ada")], aliases: ["p-ada-before"] },
      { id: "chat:u1", name: "Bo", role: "viewer", identities: [link("chat:u1")] },
      { id: "p-cy", name: "Cy", role: "admin", identities: [link("web:cy")] },
    ] }));
    const warned: string[] = [], principals = new Principals(path, { warn: line => warned.push(line) });
    assert.match(warned.join("\n"), /more than one person under the id chat:u1/);
    assert.deepEqual(principals.list().map(person => person.name), ["Ada", "Bo", "Cy"], "nobody is lost from the list");
    assert.deepEqual([principals.byId("chat:u1"), principals.signedIn("chat:u1"), principals.byId("p-ada-before"), principals.isKnown("web:ada"), principals.isKnown("chat:u1")], [undefined, undefined, undefined, false, false]);
    assert.deepEqual([principals.resolve("web:ada").role, principals.resolve("chat:u1").role], ["viewer", "viewer"], "a sign-in of either is a stranger's");
    assert.equal(personMayDrive(principals, "chat:u1", { members: "everyone" } as never), undefined, "whose work it was cannot be told, so it is nobody's to drive");
    assert.equal(principals.byId("p-cy")?.role, "admin", "everybody else is who they were");
    // No save puts one more record under the id they share, however many it already holds.
    assert.throws(() => principals.save([...principals.list(), { id: "chat:u1", name: "Dee", role: "viewer", identities: ["web:dee"] }]), RosterIdTwice);
    assert.equal(new Principals(path, { warn: () => {} }).list().filter(person => person.id === "chat:u1").length, 2, "a third is refused and nothing is written");
    // An unrelated save goes through and keeps both records as they were.
    principals.save([...principals.list(), { id: principals.newId(), name: "Dee", role: "viewer", identities: ["web:dee"] }]);
    assert.deepEqual(new Principals(path, { warn: () => {} }).list().map(person => [person.id === "chat:u1", person.name]), [[true, "Ada"], [true, "Bo"], [false, "Cy"], [false, "Dee"]]);
    assert.throws(() => principals.save([...principals.list(), { id: "p-cy", name: "Cy again", role: "viewer", identities: [] }]), RosterIdTwice);
  } finally { cleanup(); }
});

test("delegated duties survive a rename, never a replacement sign-in or a stale grant", () => {
  const { path, cleanup } = tempFile();
  try {
    const roster = new Principals(path);
    const owner = { id: "owner", name: "Owner", identities: ["door:owner"], role: "admin" as const };
    const member = { id: "member", name: "Member", identities: ["door:one"], role: "driver" as const };
    roster.save([owner, member]);
    const { binding } = roster.delegationTargets()[0]!;
    assert.equal(roster.delegate(member.id, binding, [], ["audit"], () => false), false);
    assert.deepEqual(new Principals(path).adminScopes(member.id), []);
    assert.equal(roster.delegate(member.id, binding, [], ["audit"], () => true), true);
    roster.save([owner, { ...member, name: "Updated" }]);
    assert.deepEqual(new Principals(path).adminScopes(member.id), ["audit"]);
    const replacement = { ...member, identities: ["door:two"], adminScopes: ["quotas"] };
    roster.save([owner, replacement]);
    assert.deepEqual(roster.adminScopes(member.id), []);
    assert.equal(roster.delegate(member.id, binding, [], ["storage"], () => assert.fail("stale grant reached the ledger")), false);
  } finally {
    cleanup();
  }
});
