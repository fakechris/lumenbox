/**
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
    service, adapter: () => adapter, refused: () => refused, readJson: async () => ({}), by,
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
    service, adapter: () => adapter, refused: () => refused, readJson: async () => ({}), by,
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
