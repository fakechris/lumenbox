/**
 * Who `GET /api/work-management/operation` answers (INV-2352): an Admin, for an operation that Admin made, while every
 * item in it is one they may still see. Somebody who is not an Admin is refused before the ledger is read (status 0:
 * the server's refusal has already been sent); another Admin, or one who may no longer see an item, gets a refusal.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { GovernanceLedger, WorkGovernance, type GovernanceAdapter, type GovernedResource } from "../host/work-governance.ts";
import { governanceRoute } from "./work-governance-routes.ts";

const ROW: GovernedResource = {
  key: '["message","m1"]', kind: "message", title: "Install the requested skill", section: "future", state: "queued", source: "unknown",
  version: "v1", scope: "messageOnly", actions: ["stop"], unknown: [], target: { id: "m1" },
};

test("an operation's detail answers the Admin who made it, and refuses a non-Admin, another Admin, and one who may no longer see an item", async () => {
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
  readable = false;
  assert.equal((await ask("ada"))?.status, 409, "nor one with an item its maker may no longer see");
});
