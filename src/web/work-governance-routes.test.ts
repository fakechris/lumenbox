/**
 * A bulk disposal (`POST /api/work-management/apply`, INV-2366) is an Admin act: `work.dispose` is written to the
 * administration ledger before the first item is barred, naming every item and its action, and `work.dispose-result`
 * says what came of each. Another Admin finds it on the audit timeline, the organisation's export carries it, and when
 * the line cannot be written nothing is disposed and the answer says why.
 *
 * Who `GET /api/work-management/operation` answers (INV-2352): an Admin, for an operation that Admin made, while every
 * item in it is one they may still see. Somebody who is not an Admin is refused before the ledger is read (status 0:
 * the server's refusal has already been sent); another Admin, or one who may no longer see an item, gets a refusal.
 * `GET /api/work-management/operations` lists, by the same rule, the caller's past operations, confirmed ones included,
 * newest first, 50 to a page.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { GovernanceLedger, WorkGovernance, type GovernanceAdapter, type GovernedResource } from "../host/work-governance.ts";
import { governanceRoute } from "./work-governance-routes.ts";
import { createWriteStream, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { administrationLedger, type AdminAct } from "../host/admin-ledger.ts";
import { auditTimeline } from "../host/audit-timeline.ts";
import { exportOrganisation } from "../host/org-audit-export.ts";
import { verifyAuditPackage } from "../host/audit-verify.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

const ROW: GovernedResource = {
  key: '["message","m1"]', kind: "message", title: "Install the requested skill", section: "future", state: "queued", source: "unknown",
  version: "v1", scope: "messageOnly", actions: ["stop"], unknown: [], target: { id: "m1" },
};

test("past operations and one operation's detail answer the Admin who made them, and refuse a non-Admin, another Admin, and one who may no longer see an item", async () => {
  const service = new WorkGovernance(new GovernanceLedger());
  let readable = true;
  const adapter: GovernanceAdapter = { inventory: async () => ({ rows: [ROW], unknown: [] }), mayRead: () => readable, apply: async () => ({ confirmed: true }) };
  const preview = await service.preview(adapter, [{ key: ROW.key, action: "stop" }]);
  await service.execute(adapter, { token: preview.token, operationId: "op-12345678" }, "ada");
  const ask = (by: string, refused = false) => governanceRoute("GET /api/work-management/operation", new URL("http://x/api/work-management/operation?id=op-12345678"), {
    service, adapter: () => adapter, refused: () => refused, readJson: async () => ({}), by, record: () => {}, log: () => {},
  });

  const mine = await ask("ada");
  assert.ok(mine);
  assert.equal(mine.status, 200);
  assert.equal((mine.body as { by: string }).by, "ada");
  assert.deepEqual((mine.body as { results: unknown[] }).results, [{ key: ROW.key, state: "confirmed", detail: undefined }]);
  assert.deepEqual(await ask("ada", true), { status: 0, body: {} }, "not an Admin: refused before the ledger is read");
  assert.equal((await ask("grace"))?.status, 409, "another Admin's operation is not theirs to read");

  type Page = { operations: { id: string; items: number; unconfirmed: number }[]; total: number; offset: number; limit: number };
  const list = async (by: string, offset = 0, refused = false) => governanceRoute("GET /api/work-management/operations", new URL(`http://x/api/work-management/operations?offset=${offset}`), {
    service, adapter: () => adapter, refused: () => refused, readJson: async () => ({}), by, record: () => {}, log: () => {},
  });
  const read = async (by: string, offset = 0) => {
    const got = await list(by, offset);
    assert.ok(got);
    assert.equal(got.status, 200);
    return got.body as Page;
  };
  assert.deepEqual((await read("ada")).operations.map(row => [row.id, row.items, row.unconfirmed]), [["op-12345678", 1, 0]], "a confirmed operation is listed for its maker");
  assert.deepEqual(await list("ada", 0, true), { status: 0, body: {} }, "not an Admin: refused");
  assert.equal((await read("grace")).total, 0, "another Admin's operations are not in their list");

  for (let n = 0; n < 51; n++) {
    const next = await service.preview(adapter, [{ key: ROW.key, action: "stop" }]);
    await service.execute(adapter, { token: next.token, operationId: `op-later-${String(n).padStart(3, "0")}` }, "ada");
  }
  const first = await read("ada"), rest = await read("ada", 50);
  assert.deepEqual([first.total, first.operations.length, first.limit], [52, 50, 50], "the list is bounded at 50 to a page");
  assert.equal(first.operations[0]!.id, "op-later-050", "newest first");
  assert.deepEqual(rest.operations.map(row => row.id).at(-1), "op-12345678", "the oldest is on the last page");

  readable = false;
  assert.equal((await ask("ada"))?.status, 409, "nor one with an item its maker may no longer see");
  assert.equal((await read("ada")).total, 0, "and the list leaves those out by the same rule");
});

test("a bulk disposal is on the administration ledger before it bars anything, another Admin finds it with its items, the export carries it, and no line means no disposal", async () => {
  const home = tempDir("agentbox-work-dispose-");
  try {
    const ledger = join(home, "administration.jsonl"), service = new WorkGovernance(new GovernanceLedger(join(home, "work-governance.jsonl")));
    const lines = () => readFileSync(ledger, "utf8").trim().split("\n").map(line => JSON.parse(line) as AdminAct);
    const OTHER: GovernedResource = { ...ROW, key: '["work","w2"]', kind: "work", title: "Weekly report", boxId: "box-ann", actions: ["discard"], target: { workId: "w2" } };
    const applied: string[] = [];
    const adapter: GovernanceAdapter = {
      inventory: async () => ({ rows: [ROW, OTHER], unknown: [] }), mayRead: () => true,
      apply: async row => {
        applied.push(`${row.key} after ${lines().at(-1)?.act}`);
        return row.key === OTHER.key ? { confirmed: false, detail: "the card did not answer" } : { confirmed: true };
      },
    };
    const write = administrationLedger(home, () => new Date("2026-11-29T10:00:00Z"));
    const record = (act: AdminAct) => write({ by: "p-ada", role: "admin", address: "10.0.0.5", door: "web", ...act });
    const apply = async (operationId: string) => {
      const preview = await service.preview(adapter, [{ key: ROW.key, action: "stop" }, { key: OTHER.key, action: "discard" }]);
      const readJson = async () => ({ token: preview.token, operationId });
      return governanceRoute("POST /api/work-management/apply", new URL("http://x/api/work-management/apply"), { service, adapter: () => adapter, refused: () => false, readJson, by: "p-ada", record, log: () => {} });
    };

    // The ledger cannot be written: nothing is barred or acted on, and the answer says why.
    mkdirSync(ledger);
    const refused = await apply("op-unwritten-1");
    assert.ok(refused);
    assert.deepEqual([refused.status, (refused.body as { code?: string }).code], [503, "admin-ledger-failed"]);
    assert.deepEqual(applied, []);
    assert.equal(service.ledger.operation("op-unwritten-1"), undefined, "no operation, so no item is barred");
    rmSync(ledger, { recursive: true });

    assert.equal((await apply("op-disposal-1"))?.status, 200);
    assert.deepEqual(applied, [`${ROW.key} after work.dispose`, `${OTHER.key} after work.dispose`], "the line is written before any item is acted on");
    const [before, after] = lines();
    assert.deepEqual([before?.act, before?.by, before?.role, before?.address, before?.operation], ["work.dispose", "p-ada", "admin", "10.0.0.5", "op-disposal-1"]);
    assert.deepEqual(before?.items?.map(item => [item.title, item.kind, item.action]), [["Install the requested skill", "message", "stop"], ["Weekly report", "work", "discard"]]);
    assert.deepEqual(after?.items?.map(item => [item.title, item.outcome, item.detail]), [["Install the requested skill", "confirmed", undefined], ["Weekly report", "unconfirmed", "the card did not answer"]]);

    // Grace, another Admin: the timeline shows her colleague's disposal and its items, by person, by sandbox and by kind.
    const names = { person: (id: string) => ({ "p-ada": "Ada", "p-grace": "Grace" })[id], agent: () => undefined, box: (id: string) => (id === "box-ann" ? { name: "Ann's sandbox" } : undefined) };
    const page = await auditTimeline(home, { kind: "work", person: "p-ada" }, names);
    assert.deepEqual(page.rows.map(row => [row.act, row.byName, row.items?.map(item => item.title)]), [
      ["work.dispose-result", "Ada", ["Install the requested skill", "Weekly report"]], ["work.dispose", "Ada", ["Install the requested skill", "Weekly report"]],
    ]);
    assert.ok(page.kinds.includes("work"), "a kind of its own to filter by");
    assert.equal((await auditTimeline(home, { box: "box-ann" }, names)).rows.length, 2, "found by the sandbox one of its items is in");

    // A retry by its maker is on the record too, for what is left.
    assert.equal((await apply("op-disposal-1"))?.status, 200);
    assert.deepEqual(lines().slice(2).map(line => [line.act, line.items?.map(item => item.title)]), [["work.dispose", ["Weekly report"]], ["work.dispose-result", ["Weekly report"]]]);

    // The organisation's export carries every line, counted in its manifest, and verifies offline.
    const path = join(home, "org.tar.gz");
    const registry = { listBoxes: () => [], agentsIn: () => [] };
    const manifest = await exportOrganisation({ home, registry, from: "2026-11-29T00:00:00Z", to: "2026-11-30T00:00:00Z", held: new Map() }, createWriteStream(path));
    assert.equal(manifest.files["administration.jsonl"]?.lines, 4);
    assert.equal((await verifyAuditPackage(path)).ok, true);

    // The ledger's own file grows with the items: each later save writes what changed, and replays to the same operation.
    const saved = readFileSync(join(home, "work-governance.jsonl"), "utf8").trim().split("\n").map(line => JSON.parse(line) as { update?: true; selections?: unknown[] });
    assert.deepEqual(saved.map(line => line.update === true), [false, true, true, true, true, true], "one whole operation, then created → prepared → each item, and the retry's two");
    assert.ok(saved.slice(1).every(line => line.selections === undefined), "no update repeats the selections");
    const replayed = new GovernanceLedger(join(home, "work-governance.jsonl")).operation("op-disposal-1");
    assert.deepEqual(JSON.parse(JSON.stringify(replayed)), JSON.parse(JSON.stringify(service.ledger.operation("op-disposal-1"))));
    // A file from before updates holds the whole operation at every save, and replays as it always did.
    const legacy = join(home, "legacy.jsonl"), whole = service.ledger.operation("op-disposal-1")!;
    writeFileSync(legacy, [{ ...whole, results: whole.results.map(result => ({ ...result, state: "requested" })) }, whole].map(row => JSON.stringify(row)).join("\n") + "\n");
    assert.deepEqual(new GovernanceLedger(legacy).operation("op-disposal-1")?.results.map(result => result.state), whole.results.map(result => result.state));
  } finally { rmSync(home, { recursive: true, force: true }); }
});
