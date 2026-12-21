import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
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

test("a desktop roster from before editions with one Admin and no organisation trace is recorded personal, once; an organisation never is (INV-2423)", () => {
  const { home, path, codePath } = fixture();
  const start = (desktop: boolean) => {
    const logs: string[] = [];
    openRoster({ desktop, path, codePath, bootstrap: { ensure: () => false }, reload: () => logs.push("reload"), log: line => logs.push(line) });
    return logs;
  };
  const chris = { id: "chris", name: "Chris", role: "admin" as const, identities: ["web:chris"] };
  try {
    writeFileSync(path, JSON.stringify({ principals: [chris] }));
    const first = start(true);
    const written = JSON.parse(readFileSync(path, "utf8"));
    assert.equal(written.installation.mode, "single-machine");
    assert.equal(written.installation.ownerId, "chris", "the one Admin is the Owner under the id they had: their tokens and records keep naming them");
    assert.deepEqual(written.principals, [chris], "nobody else is touched");
    assert.ok(first.includes("reload") && first.some(line => line.startsWith("upgrade:") && line.includes("recorded as personal")));
    assert.deepEqual(editionEvidence(written, true, home), { mode: "single-machine", why: "upgraded" }, "Settings → Team says it was decided at the upgrade");
    assert.equal(new Principals(path).installation().upgraded?.at, written.installation.upgraded.at, "the record survives a read");
    assert.deepEqual(start(true), [], "once: a later start writes and says nothing");
    assert.throws(() => new Principals(path).save([chris, { id: "feishu:ann", name: "Ann", role: "driver", identities: ["feishu:ann"] }]), PersonalInstallationOnly);

    // Every way an organisation could be read as personal by this path, and is not: the roster stays byte for byte as it was.
    const same = (roster: unknown, desktop: boolean, why: string, files: Record<string, string> = {}) => {
      const dir = fixture();
      try {
        const text = JSON.stringify(roster);
        writeFileSync(dir.path, text);
        for (const [name, content] of Object.entries(files)) { mkdirSync(join(dir.home, name, ".."), { recursive: true }); writeFileSync(join(dir.home, name), content); }
        const logs: string[] = [];
        openRoster({ desktop, path: dir.path, codePath: dir.codePath, bootstrap: { ensure: () => false }, reload: () => logs.push("reload"), log: line => logs.push(line) });
        assert.equal(readFileSync(dir.path, "utf8"), text, `${why}: unchanged`);
        assert.equal(new Principals(dir.path).installation().mode, "organisation", `${why}: still an organisation`);
        assert.ok(!logs.includes("reload"), why);
        return { evidence: editionEvidence(roster, desktop, dir.home), logs };
      } finally { rmSync(dir.home, { recursive: true, force: true }); }
    };
    assert.equal(same({ principals: [chris] }, false, "a server").evidence.why, "server");
    for (const installation of [{ mode: "organisation" }, { mode: "organisation", declined: { at: 1, by: "Chris" } }, { mode: "organisation", ownerId: OWNER_ID, conversion: { at: 1, by: "Chris", ownerId: OWNER_ID } }, { mode: "single-machine" }]) {
      assert.equal(same({ installation, principals: [chris] }, true, `the field ${JSON.stringify(installation)}`).evidence.why, "recorded");
    }
    const several = same({ principals: [chris, { id: "feishu:ann", name: "Ann", role: "admin", identities: ["feishu:ann"] }] }, true, "two admins");
    assert.equal(several.evidence.why, "people");
    assert.ok(several.logs.some(line => line.startsWith("edition:") && line.includes("stays an organisation")), "the ambiguous start says so");
    assert.equal(same({ principals: [{ ...chris, role: "driver" as const }] }, true, "one person who is not an Admin").evidence.why, "people");
    const traces: Record<string, string> = {
      "activations.jsonl": "{}\n", "directory.json": "[]", "guests.jsonl": "{}\n", "guest-turns.jsonl": "{}\n", "invites.json": JSON.stringify({ invites: [{ role: "driver" }] }),
      "connect.json": JSON.stringify({ nodes: [{ id: "n1" }] }), "personal-boxes/p1.token": "x",
    };
    for (const [name, content] of Object.entries(traces)) {
      mkdirSync(join(home, name, ".."), { recursive: true });
      writeFileSync(join(home, name), content);
    }
    writeFileSync(path, JSON.stringify({ principals: [chris, { ...chris, id: "second", identities: ["chat:b"], role: "driver" }] }));
    const deps = { desktop: true, path, codePath, bootstrap: { ensure: () => false }, reload: () => {}, log: () => {} };
    openRoster({ ...deps, hasOtherLogin: true });
    assert.equal(new Principals(path).installation().mode, "organisation");
    openRoster(deps);
    assert.equal(new Principals(path).installation().mode, "single-machine", "unrelated files cannot select the edition");
  } finally { rmSync(home, { recursive: true, force: true }); }
});
