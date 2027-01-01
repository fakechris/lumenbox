import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { databaseAt } from "./org-db.ts";
import { setupOrganisation } from "./org-migrate.ts";
import { BootstrapAdmins } from "./bootstrap.ts";
import { editionEvidence, ensureOwner, holdsSeveralPeople, openRoster, OWNER_ID, PersonalInstallationOnly } from "./installation.ts";
import { Principals, soleAdmin } from "./principals.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

function fixture(): { home: string; path: string; codePath: string } {
  const home = tempDir("installation-");
  return { home, path: join(home, "principals.json"), codePath: join(home, "bootstrap-code") };
}

test("the desktop app's first start creates exactly one Owner and closes bootstrap; a server start never does", () => {
  const { home, path, codePath } = fixture();
  try {
    assert.equal(ensureOwner(path, codePath, { desktop: false }), "server");
    assert.equal(existsSync(path), false, "a server start leaves the roster to the bootstrap code");
    assert.equal(new BootstrapAdmins(path, codePath).ensure(), true, "and the server still arms the code for its first Admin");

    // The same installation started by the desktop app before anyone redeemed the code: an upgrade.
    assert.equal(ensureOwner(path, codePath, { desktop: true, name: "chris" }), "created-on-upgrade");
    assert.equal(existsSync(codePath), false, "the armed code is gone");
    const bootstrap = new BootstrapAdmins(path, codePath);
    assert.equal(bootstrap.pending(), false);
    assert.equal(bootstrap.ensure(), false, "a later start arms nothing");
    const principals = new Principals(path);
    assert.deepEqual(principals.list().map(p => [p.id, p.name, p.role]), [[OWNER_ID, "chris", "admin"]]);
    assert.equal(soleAdmin(principals.list()), OWNER_ID, "the unsigned operator resolves to the Owner");
    assert.equal(principals.installation().mode, "single-machine");
    assert.equal(ensureOwner(path, codePath, { desktop: true }), "not-empty", "a second start keeps the one Owner");

    const fresh = fixture();
    try {
      assert.equal(ensureOwner(fresh.path, fresh.codePath, { desktop: true, name: "" }), "created");
      assert.equal(new Principals(fresh.path).list()[0]!.name, "Owner");
    } finally { rmSync(fresh.home, { recursive: true, force: true }); }
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("no Owner on a roster with people, after a redemption, or after the roster was closed", () => {
  const { home, path, codePath } = fixture();
  try {
    new Principals(path).save([{ id: "feishu:ann", name: "Ann", role: "driver", identities: ["feishu:ann"] }]);
    assert.equal(ensureOwner(path, codePath, { desktop: true }), "not-empty");
    assert.deepEqual(new Principals(path).list().map(p => p.id), ["feishu:ann"]);

    rmSync(path);
    const bootstrap = new BootstrapAdmins(path, codePath);
    bootstrap.ensure();
    assert.equal(bootstrap.redeem(readFileSync(codePath, "utf8").trim(), "feishu:it", "IT", 1), true);
    new Principals(path).save([]);
    assert.equal(ensureOwner(path, codePath, { desktop: true }), "closed", "a redeemed bootstrap never becomes an Owner, even with the roster emptied");

    writeFileSync(path, JSON.stringify({ principals: [], bootstrap: { disabled: true } }));
    assert.equal(ensureOwner(path, codePath, { desktop: true }), "closed");
    writeFileSync(path, "broken");
    assert.throws(() => ensureOwner(path, codePath, { desktop: true }));
    assert.equal(readFileSync(path, "utf8"), "broken", "a broken roster is repaired by a person, not overwritten");
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("independent desktop starts race for the Owner with exactly one created", async () => {
  const { execFile } = await import("node:child_process");
  const { promisify } = await import("node:util");
  const run = promisify(execFile);
  const { home, path, codePath } = fixture();
  try {
    const source = `import { ensureOwner } from ${JSON.stringify(new URL("./installation.ts", import.meta.url).href)}; const [path,codePath]=process.argv.slice(1); console.log(ensureOwner(path,codePath,{desktop:true}));`;
    const results = await Promise.all([0, 1, 2, 3].map(() => run(process.execPath, ["--experimental-transform-types", "--input-type=module", "-e", source, path, codePath])));
    assert.deepEqual(results.map(result => result.stdout.trim()).sort(), ["created", "not-empty", "not-empty", "not-empty"]);
    assert.equal(new Principals(path).list().length, 1);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("a personal installation never takes a second person; one converted before INV-1689 stays an organisation", () => {
  const { home, path, codePath } = fixture();
  try {
    ensureOwner(path, codePath, { desktop: true, name: "chris" });
    const principals = new Principals(path);
    const ann = { id: "feishu:ann", name: "Ann", role: "driver" as const, identities: ["feishu:ann"] };
    assert.throws(() => principals.save([...principals.list(), ann]), (error: unknown) => error instanceof PersonalInstallationOnly && /join or create an organisation/.test(error.message));
    assert.throws(() => principals.requireOrganisation(), PersonalInstallationOnly);
    assert.throws(() => principals.save([]), /cannot be removed/);
    assert.throws(() => principals.save([{ ...principals.list()[0]!, role: "driver" }]), /cannot be removed/);
    principals.save([{ ...principals.list()[0]!, name: "Chris" }]);
    assert.equal(new Principals(path).list()[0]!.name, "Chris", "the Owner is renamed in place");
    assert.equal(new Principals(path).installation().mode, "single-machine", "a save keeps the installation field");
    assert.deepEqual(new Principals(path).list().map(p => p.id), [OWNER_ID], "nothing let Ann in");

    // An installation INV-1685 converted: its file carries the conversion record, and it is an organisation as it was.
    const conversion = { at: 1234, by: "the operator", ownerId: OWNER_ID };
    writeFileSync(path, JSON.stringify({ installation: { mode: "organisation", ownerId: OWNER_ID, createdAt: 1, conversion }, bootstrap: { disabled: true }, principals: [{ id: OWNER_ID, name: "Chris", role: "admin", identities: [] }] }));
    principals.reload();
    principals.requireOrganisation();
    principals.save([...principals.list(), ann]);
    assert.deepEqual(new Principals(path).list().map(p => [p.id, p.role]), [[OWNER_ID, "admin"], ["feishu:ann", "driver"]]);
    assert.deepEqual(new Principals(path).installation().conversion, conversion, "later saves keep the record");
    const logs: string[] = [];
    openRoster({ desktop: true, path, codePath, bootstrap: { ensure: () => false }, reload: () => {}, log: line => logs.push(line) });
    assert.equal(logs.filter(line => line.startsWith("upgrade:") && line.includes("stays an organisation")).length, 1, "one upgrade line says so");
    principals.save([ann]);
    assert.equal(ensureOwner(path, codePath, { desktop: true }), "not-empty");
    principals.save([]);
    assert.equal(ensureOwner(path, codePath, { desktop: true }), "closed", "an organisation emptied by hand does not grow an Owner back");
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("several real people on a desktop only when the roster says organisation out loud, never guessed (INV-1706)", () => {
  const two = [{ id: "feishu:ou_a", name: "Sam", role: "admin" }, { id: "feishu:ou_b", name: "Ann", role: "driver" }];
  const declined = { mode: "organisation", declined: { at: 1, by: "Sam" } };
  assert.equal(holdsSeveralPeople({ installation: declined, principals: two }, true), true, "\"these are not all me\" in the merge preview");
  assert.equal(holdsSeveralPeople({ installation: { mode: "organisation", ownerId: OWNER_ID, conversion: { at: 1, by: "Sam", ownerId: OWNER_ID } }, principals: two }, true), true, "converted before INV-1689");
  assert.equal(holdsSeveralPeople({ installation: { mode: "organisation" }, principals: two }, true), true, "an organisation written by hand");
  assert.equal(holdsSeveralPeople({ principals: two }, true), false, "no field is no answer: the merge preview is offered instead");
  assert.equal(holdsSeveralPeople({ installation: declined, principals: two }, false), false, "a server is an organisation by design");
  assert.equal(holdsSeveralPeople({ installation: declined, principals: two.slice(0, 1) }, true), false, "one person is not several");
  assert.equal(holdsSeveralPeople({ installation: { mode: "single-machine", ownerId: OWNER_ID, merged: { at: 1, from: ["feishu:ou_a", "feishu:ou_b"] } }, principals: [{ id: OWNER_ID, name: "Sam", role: "admin" }] }, true), false, "merged into the Owner");
  assert.equal(holdsSeveralPeople(undefined, true), false, "no roster");
});

test("opening an existing roster never infers ownership or rewrites identities", () => {
  const admin = { id: "a", name: "A", role: "admin", identities: ["chat:a"] };
  for (const desktop of [true, false]) {
    for (const installation of [undefined, { mode: "organisation" }, { mode: "single-machine", ownerId: admin.id }]) {
      const { home, path, codePath } = fixture();
      try {
        const roster = { principals: [admin], installation };
        const text = JSON.stringify(roster);
        writeFileSync(path, text);
        openRoster({ desktop, path, codePath, bootstrap: { ensure: () => false }, reload: () => assert.fail("unexpected reload"), log: () => {} });
        assert.equal(readFileSync(path, "utf8"), text);
        const mode = installation?.mode ?? "organisation";
        assert.equal(new Principals(path).installation().mode, mode);
        assert.deepEqual(editionEvidence(roster, desktop), { mode: !installation && desktop ? "unresolved" : mode, why: installation ? "recorded" : desktop ? "people" : "server" });
      } finally { rmSync(home, { recursive: true, force: true }); }
    }
  }
});

test("legacy desktop upgrades are independent of channel count and do not make senders the Owner", () => {
  for (const count of [1, 5]) {
    const { home, path, codePath } = fixture();
    const channels = new Map([["door", 1]]);
    const people = Array.from({ length: count }, (_, n) => {
      const id = "door:user" + n;
      return { id, role: "driver", name: "Sender", identities: [{ identity: id, incarnation: 1 }], anchors: [] };
    });
    writeFileSync(path, JSON.stringify({ principals: people }));
    writeFileSync(join(home, "directory.json"), "{}");
    writeFileSync(join(home, "invites.json"), JSON.stringify({ invites: [{ principalId: "local:owner" }] }));
    const options = { desktop: true, channels };
    assert.equal(ensureOwner(path, codePath, { ...options, desktop: false }), "server");
    assert.equal(ensureOwner(path, codePath, options), "created-on-upgrade");
    const principals = new Principals(path);
    assert.equal(soleAdmin(principals.list()), OWNER_ID);
    assert.equal(principals.installation().mode, "single-machine");
    assert.ok(principals.installation().upgraded, "new-install secret grants do not run on upgrade");
    assert.deepEqual(principals.channelContacts().map(c => c.identity), people.map(p => p.id));
    for (const { id } of people) {
      assert.equal(principals.isKnown(id), false);
      assert.equal(principals.allowsContact("door", id), false);
      assert.equal(principals.byId(id), undefined);
    }
    const saved = readFileSync(path, "utf8");
    assert.equal(ensureOwner(path, codePath, options), "not-empty");
    assert.equal(readFileSync(path, "utf8"), saved);
  }
});

test("concrete organisation decisions survive a desktop start even with only a legacy sender", () => {
  const id = "door:user", channels = new Map([["door", 1]]);
  const sender = { id, name: "Sender", role: "driver", identities: [id] };
  const source = { channelId: "door", incarnation: 1, tenantKey: "team" };
  for (const [file, evidence] of [
    ["invites.json", { allowOrganisationInvites: true }],
    ["connect.json", { nodes: [{ enrolledBy: "admin", enrolledAt: "2026-01-01" }] }],
    ["directory.json", { door: { source, snapshot: { people: [], departments: [] } } }],
    ["activations.jsonl", { type: "activate-person", source, subject: "staff" }],
    ["guests.jsonl", { kind: "answers", mode: "guests", agentId: "helper" }],
    ["principal-merge.json", { state: "pending" }],
  ] as const) {
    const { home, path, codePath } = fixture();
    const original = JSON.stringify({ principals: [sender] });
    writeFileSync(path, original);
    writeFileSync(join(home, file), JSON.stringify(evidence));
    ensureOwner(path, codePath, { desktop: true, channels });
    assert.equal(readFileSync(path, "utf8"), original, file);
    const edition = editionEvidence(JSON.parse(original), true, home);
    assert.equal(edition.mode, file === "principal-merge.json" ? "unresolved" : "organisation", file);
  }
  const { home, path, codePath } = fixture();
  const options = { desktop: true, channels };
  for (const record of [
    { principals: [], installation: { mode: "organisation" } },
    { principals: [sender], bootstrap: { redeemedAt: 1 } },
    { principals: [sender, { ...sender, id: "member" }] },
    { principals: [{ ...sender, adminScopes: ["audit"] }] },
    { principals: [{ ...sender, identities: [{ identity: id, incarnation: 2 }] }] },
  ]) {
    writeFileSync(path, JSON.stringify(record));
    ensureOwner(path, codePath, options);
    assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), record);
  }
  const original = JSON.stringify({ principals: [sender] });
  writeFileSync(path, original);
  writeFileSync(join(home, "directory.json"), "{");
  assert.throws(() => ensureOwner(path, codePath, options));
  assert.equal(readFileSync(path, "utf8"), original);
  writeFileSync(join(home, "directory.json"), "{}");
  assert.equal(ensureOwner(path, codePath, options), "created-on-upgrade");
});

test("an explicitly provisioned organisation database protects an empty desktop roster", () => {
  const { home, path, codePath } = fixture();
  setupOrganisation(home, () => ({ backend: "sqlite" }));
  try {
    assert.equal(ensureOwner(path, codePath, { desktop: true }), "closed");
    assert.equal(editionEvidence({}, true, home).evidence, "organisation database");
    assert.equal(new Principals(path).list().length, 0);
  } finally { databaseAt(home)?.close(); }
});

test("only a newly created owner gets personal defaults, and a restart preserves opt-outs", async () => {
  const { PersonalLabs } = await import("./personal-labs.ts");
  for (const state of ["fresh", "legacy", "unwritable"]) {
    const dir = tempDir("lab-owner-"), path = join(dir, "principals.json"), code = join(dir, "bootstrap-code");
    if (state === "legacy") writeFileSync(path, '{"principals":[]}');
    if (state === "unwritable") writeFileSync(join(dir, "labs"), "unavailable");
    const labs = new PersonalLabs(dir);
    assert.equal(ensureOwner(path, code, { desktop: true }), "created");
    for (const name of ["history", "advice", "context", "dispatch", "recall"] as const) {
      assert.equal(!!labs.pin(OWNER_ID, name), state === "fresh" && name !== "recall", name);
    }
    if (state === "fresh") labs.set(OWNER_ID, false);
    ensureOwner(path, code, { desktop: true });
    assert.equal(new PersonalLabs(dir).pin(OWNER_ID), undefined);
  }
});
