/**
 * Handing a personal box over (INV-2298, docs/111 §1 rule 1 and §3): an Admin never makes a
 * member's box theirs; while its owner can sign in it changes hands only with their yes; once they
 * have left an Admin hands it to a successor; every act is written to the administration ledger
 * before it takes effect, and an act whose line cannot be written does not happen.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { BoxEntry } from "../box/boxes.ts";
import { ADMINISTRATION_LEDGER, administrationLedger, type WriteAdminAct } from "../host/admin-ledger.ts";
import { PersonalBoxes } from "../host/personal-boxes.ts";
import { Principals, type Principal } from "../host/principals.ts";
import { apiError } from "./api-error.ts";
import { boxRules, personalBoxRoute, planBoxDispositions } from "./personal-box-routes.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

test("an Admin cannot take a member's box; the owner's yes hands it over; after they leave an Admin may; every act is written first", async () => {
  const home = tempDir("agentbox-personal-box-routes-");
  try {
    const people: Principal[] = [
      { id: "admin", name: "Ada", role: "admin", identities: ["web:admin"] },
      { id: "bea", name: "Bea", role: "driver", identities: ["web:bea"] },
      { id: "cy", name: "Cy", role: "driver", identities: ["web:cy"] },
    ];
    const principals = new Principals(join(home, "principals.json"));
    principals.save(people);
    const entries: BoxEntry[] = [];
    const boxes = new PersonalBoxes({
      home: join(home, "personal-boxes"), entries: () => entries, quota: () => undefined, authorize: () => true, residents: () => 0,
      attach: entry => { entries.splice(0, entries.length, ...entries.filter(row => row.id !== entry.id), entry); },
      detach: id => { entries.splice(0, entries.length, ...entries.filter(row => row.id !== id)); },
      driver: { start: async () => "http://127.0.0.1:9", remove: async () => {} },
    });
    const bea = (await boxes.create("bea", "first", () => true, { ownerName: "Bea" })).id;
    const handed: string[] = [];
    boxes.handedOver = id => { handed.push(id); };
    const ledger = administrationLedger(home);
    const lines = () => readFileSync(join(home, ADMINISTRATION_LEDGER), "utf8").trim().split("\n").map(line => JSON.parse(line) as Record<string, string>);
    const told: string[] = [];
    let record: WriteAdminAct = ledger;
    const call = async (route: string, identity: string | undefined, body: Record<string, unknown>) => {
      let reply = { status: 0, body: undefined as unknown };
      await personalBoxRoute(route, {
        boxes, principals, identity, quota: () => undefined, authorize: () => true, connections: () => undefined, residents: () => [], reconnect: async () => {},
        read: async () => body, send: (status, sent) => { reply = { status, body: sent }; }, error: apiError, record, tell: (id, words) => told.push(`${id} ${words}`),
      });
      return reply;
    };
    const admin = (body: Record<string, unknown>) => call("POST /api/personal-boxes/admin", "web:admin", body);
    const ownerOf = (id: string) => boxes.inventory().find(row => row.id === id)?.owner;

    const self = await admin({ id: bea, action: "transfer", recipient: "admin" });
    assert.deepEqual([self.status, (self.body as { code: string }).code], [403, "personal-box-transfer-self"], "an Admin may not make a member's box theirs");
    assert.equal(ownerOf(bea), "bea");

    // Bea can still sign in: the Admin's transfer is a request, and nothing changes hands until she says yes.
    assert.equal((await admin({ id: bea, action: "transfer", recipient: "cy", reason: "Cy takes over the accounts" })).status, 202);
    assert.equal(ownerOf(bea), "bea", "a request is not a hand-over");
    assert.deepEqual(boxes.list("bea")[0]?.transferAsked && { to: boxes.list("bea")[0]!.transferAsked!.to, by: boxes.list("bea")[0]!.transferAsked!.by }, { to: "cy", by: "admin" }, "her page shows what was asked");
    assert.equal((await call("POST /api/personal-boxes/transfer-answer", "web:bea", { id: bea, agree: false })).status, 200);
    assert.equal(ownerOf(bea), "bea", "a no keeps it hers");
    assert.equal((await admin({ id: bea, action: "transfer", recipient: "cy", reason: "Cy takes over the accounts" })).status, 202);
    assert.equal((await call("POST /api/personal-boxes/transfer-answer", "web:bea", { id: bea, agree: true })).status, 200);
    assert.equal(ownerOf(bea), "cy", "her yes hands it over");
    assert.deepEqual([boxes.list("cy")[0]?.handedFrom?.name, boxes.list("cy")[0]?.handedFrom?.clear], ["Bea", "pending"], "Cy's row says whose sign-ins are still to be cleared");
    assert.deepEqual([handed, boxes.signInsToClear(bea)], [[bea], { from: "bea", to: "cy", at: boxes.list("cy")[0]?.handedFrom?.at }], "the host is told at once, and the box waits for the clear until it is done (INV-2753)");
    assert.deepEqual(told, ["bea asked", "admin declined", "bea asked", "cy handed"]);

    // Cy leaves (a sync took his last sign-in): an Admin hands his box to a successor without him.
    principals.save(people.map(person => person.id === "cy" ? { ...person, role: "viewer" as const, identities: [] } : person));
    assert.equal((await admin({ id: bea, action: "transfer", recipient: "bea", reason: "Cy left" })).status, 200);
    assert.equal(ownerOf(bea), "bea");

    for (const action of ["keep", "recover", "delete"]) assert.equal((await admin({ id: bea, action, agentIds: [] })).status, 200, action);
    const spare = (await boxes.create("bea", "spare", () => true, { ownerName: "Bea" })).id;
    assert.equal((await call("POST /api/personal-boxes/admin-cleanup", "web:admin", { id: spare, deleteData: true })).status, 200);
    assert.deepEqual(lines().map(line => [line.act, line.by, line.from, line.to ?? ""]), [
      ["personal-box.transfer-asked", "admin", "bea", "cy"],
      ["personal-box.transfer-declined", "bea", "bea", "cy"],
      ["personal-box.transfer-asked", "admin", "bea", "cy"],
      ["personal-box.transfer", "bea", "bea", "cy"],
      ["personal-box.transfer", "admin", "cy", "bea"],
      ["personal-box.keep", "admin", "bea", ""],
      ["personal-box.recover", "admin", "bea", ""],
      ["personal-box.delete", "admin", "bea", ""],
      ["personal-box.cleanup", "admin", "bea", ""],
    ], "every act, before it took effect, with who, which box, from whom to whom");
    assert.equal(lines()[3]!.askedBy, "admin", "a hand-over she agreed to names who asked");
    assert.equal(lines()[4]!.reason, "Cy left");
    assert.ok(lines().every(line => line.box !== undefined && line.at !== undefined));

    // A line that cannot be written refuses the act.
    const kept = (await boxes.create("bea", "kept", () => true, { ownerName: "Bea" })).id;
    record = () => { throw new Error("disk full"); };
    const refused = await admin({ id: kept, action: "keep" });
    assert.deepEqual([refused.status, (refused.body as { code: string }).code], [503, "admin-ledger-failed"]);
    assert.equal(boxes.list("bea").find(row => row.id === kept)?.status, "ready", "nothing was done");

    // Removing a member: their computers do not go to the Admin removing them, and the plan is written before anything moves.
    principals.save(people);
    const rules = boxRules({ agentsIn: () => [], list: () => [] }, () => []);
    const plan = (recipient: string, write: WriteAdminAct) => planBoxDispositions(boxes, people[1]!, people.filter(person => person.id !== "bea"),
      { action: "transfer", recipient, boxIds: boxes.list("bea").map(row => row.id) }, () => undefined, () => true, rules, { identity: "web:admin", record: write });
    assert.throws(() => plan("admin", ledger), /themselves/);
    assert.throws(() => plan("cy", record), /could not be written/);
    assert.equal(boxes.list("bea").length, 1, "a refused plan moved nothing");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("the new holder's page says what a hand-over cleared, that it is still to be cleared, or (made before clearing existed) to sign out (INV-2753)", async () => {
  const { runInNewContext } = await import("node:vm");
  const { NEXT_BOXES_JS } = await import("./next-boxes-ui.ts");
  const { UI_PERSONAL_COMPUTERS } = await import("../i18n/ui-personal-computers.ts");
  const { fillWords } = await import("../i18n/fill.ts");
  for (const [lang, at] of [["zh", 0], ["en", 1]] as const) {
    const t = (key: string, vars?: Record<string, unknown>) => {
      const words = UI_PERSONAL_COMPUTERS[key];
      assert.ok(words !== undefined, `${key} has words`);
      return fillWords(words[at], vars);
    };
    const said = (clear: unknown) => runInNewContext(`${NEXT_BOXES_JS}\nhandedText(from);`, { t, from: { name: "Bea", ...(clear !== undefined ? { clear } : {}) } }) as string;
    const cleared = said(["tools", "browser"]);
    assert.ok(cleared.includes(t("ui.personal.cleared.tools")) && cleared.includes(t("ui.personal.cleared.browser")) && !cleared.includes(t("ui.personal.cleared.config")), `${lang}: what was cleared, and only that`);
    assert.ok(said([]).includes(t("ui.personal.cleared.none")), `${lang}: nothing was there`);
    assert.equal(said("pending"), t("ui.personal.handedClearing", { name: "Bea" }));
    assert.equal(said(undefined), t("ui.personal.handedUncleared", { name: "Bea" }));
  }
});

test("an upgrade is bound to owner, current and configured images, live role, idle box and audit", async () => {
  const home = tempDir("box-upgrade-"), principals = new Principals(join(home, "principals.json"));
  const people: Principal[] = ["alice", "bob", "admin"].map(id => ({ id, name: id, identities: ["web:" + id], role: id === "admin" ? "admin" : "driver" }));
  principals.save(people);
  const entries: BoxEntry[] = [];
  let busy = false, jobs = false, revoke = false, changes = 0, checks = 0;
  const driver = {
    image: "box:1.0.1", start: async () => "http://localhost", remove: async () => assert.fail("never remove data"),
    async upgrade(row: import("../host/personal-boxes.ts").PersonalBoxRecord, hooks: import("../host/personal-boxes.ts").BoxUpgrade) {
      await hooks.beforeRemove();
      changes++;
      assert.equal(row.owner, "alice");
      assert.equal(await hooks.verify(), undefined);
      return { outcome: "updated" as const, detail: "ready" };
    },
  };
  const boxes = new PersonalBoxes({ home, entries: () => entries, quota: () => 1, authorize: () => true, residents: () => 1,
    checkResidents: () => { if (busy) throw new Error("agent busy"); }, attach: e => { entries.push(e); }, detach: () => assert.fail(), driver });
  const { id } = await boxes.create("alice", "r");
  const request = { id, owner: "alice", from: driver.image, target: "box:1.0.2" };
  driver.image = request.target;
  let record: WriteAdminAct = administrationLedger(home);
  const call = async (caller: string, fields = {}) => {
    let status = 0;
    await personalBoxRoute("POST /api/personal-boxes/upgrade", {
      boxes, principals, identity: "web:" + caller, record, tell: () => assert.fail(), residents: () => [], connections: () => undefined,
      upgrade: { idle: async () => {
        if (revoke) principals.save(people.slice(0, 2));
        return !jobs;
      }, verify: async () => { checks++; return undefined; } },
      reconnect: async () => assert.fail(), read: async () => ({ ...request, ...fields }), send: code => { status = code; },
      quota: () => 1, authorize: () => true, error: apiError,
    });
    return status;
  };
  assert.equal(await call("bob"), 403);
  assert.equal(await call("alice", { target: "invented" }), 409);
  assert.equal(await call("alice", { from: "stale" }), 409);
  assert.equal(await call("admin", { deleteData: true }), 400);
  busy = true; assert.equal(await call("admin"), 409); busy = false;
  jobs = true; assert.equal(await call("alice"), 409); jobs = false;
  revoke = true; assert.equal(await call("admin"), 403); revoke = false;
  principals.save(people);
  record = () => { throw new Error("disk"); };
  assert.notEqual(await call("alice"), 200);
  assert.equal(changes, 0);
  record = administrationLedger(home);
  assert.equal(await call("admin"), 200);
  assert.equal(await call("admin"), 409);
  request.from = driver.image;
  driver.image = "box:1.0.3";
  request.target = driver.image;
  assert.equal(await call("alice"), 200);
  assert.deepEqual([checks, changes], [2, 2]);
  assert.ok(readFileSync(join(home, ADMINISTRATION_LEDGER), "utf8").includes("personal-box.upgrade"));
});
