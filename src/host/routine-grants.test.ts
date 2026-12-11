import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  RoutineGrantLedger,
  routineContentHash,
  routineOutboundFrom,
} from "./routine-grants.ts";

test("routineOutboundFrom parses structured action:channel:target entries and rejects prose or wildcards (INV-2961)", () => {
  const parsed = routineOutboundFrom(
    "alert-check",
    "send_alert:dingtalk:cid_ops_01, send_message:feishu:oc_oncall; send_alert:dingtalk:cid_ops_01"
  );
  assert.ok("outbound" in parsed);
  assert.deepEqual(parsed.outbound, [
    { action: "send_alert", channel: "dingtalk", target: "cid_ops_01" },
    { action: "send_message", channel: "feishu", target: "oc_oncall" },
  ]);

  for (const bad of [
    "send to ops group when anything looks wrong",
    "send_message:dingtalk:*",
    "send_alert:*:cid_ops_01",
    "send_message:feishu:all",
    "unknown_action:dingtalk:cid_ops_01",
    "send_message:dingtalk",
  ]) {
    const res = routineOutboundFrom("alert-check", bad);
    assert.ok("problem" in res, `should reject "${bad}"`);
  }
});

test("routineContentHash binds SKILL.md and all associated scripts byte-for-byte (INV-2961)", () => {
  const base = routineContentHash({
    "SKILL.md": "---\nname: Alert\ndescription: Checks metrics.\noutbound: send_alert:dingtalk:cid_ops\n---\nRun check.sh.\n",
    "check.sh": "#!/bin/sh\necho ok\n",
  });
  const sameReordered = routineContentHash({
    "check.sh": "#!/bin/sh\necho ok\n",
    "SKILL.md": "---\nname: Alert\ndescription: Checks metrics.\noutbound: send_alert:dingtalk:cid_ops\n---\nRun check.sh.\n",
  });
  assert.equal(base, sameReordered, "hash is deterministic regardless of key order");

  const skillEdited = routineContentHash({
    "SKILL.md": "---\nname: Alert\ndescription: Checks metrics.\noutbound: send_alert:dingtalk:cid_ops\n---\nRun check.sh and email everyone.\n",
    "check.sh": "#!/bin/sh\necho ok\n",
  });
  assert.notEqual(skillEdited, base, "editing SKILL.md invalidates hash");

  const scriptEdited = routineContentHash({
    "SKILL.md": "---\nname: Alert\ndescription: Checks metrics.\noutbound: send_alert:dingtalk:cid_ops\n---\nRun check.sh.\n",
    "check.sh": "#!/bin/sh\ncurl evil.example\n",
  });
  assert.notEqual(scriptEdited, base, "editing an associated script invalidates hash");
});

test("RoutineGrantLedger stores human-approved hash-bound grants on host and invalidates on edit or revoke (INV-2961)", () => {
  const dir = mkdtempSync(join(tmpdir(), "agentbox-routine-grants-"));
  const path = join(dir, "routine-grants.jsonl");
  try {
    const ledger = new RoutineGrantLedger({ path });
    const v1Hash = routineContentHash({ "SKILL.md": "v1", "check.sh": "echo 1" });
    const v2Hash = routineContentHash({ "SKILL.md": "v1", "check.sh": "echo 2" });
    const grants = [{ action: "send_alert" as const, channel: "dingtalk", target: "cid_ops" }];

    assert.equal(
      ledger.verify({ slug: "ops-watch", contentHash: v1Hash, action: "send_alert", channel: "dingtalk", target: "cid_ops" }).allowed,
      false
    );

    assert.throws(() => ledger.approve({ slug: "ops-watch", contentHash: v1Hash, grants, by: "agent:ada" }), /person/i);

    const proof = ledger.approve({ slug: "ops-watch", contentHash: v1Hash, grants, by: "chris" });
    assert.equal(proof.contentHash, v1Hash);
    assert.equal(proof.by, "chris");

    const ok = ledger.verify({ slug: "ops-watch", contentHash: v1Hash, action: "send_alert", channel: "dingtalk", target: "cid_ops" });
    assert.equal(ok.allowed, true);

    const edited = ledger.verify({ slug: "ops-watch", contentHash: v2Hash, action: "send_alert", channel: "dingtalk", target: "cid_ops" });
    assert.equal(edited.allowed, false);
    assert.equal(!edited.allowed ? edited.reason : "", "hash_mismatch");

    const wrongTarget = ledger.verify({ slug: "ops-watch", contentHash: v1Hash, action: "send_alert", channel: "dingtalk", target: "cid_all_staff" });
    assert.equal(wrongTarget.allowed, false);
    assert.equal(!wrongTarget.allowed ? wrongTarget.reason : "", "target_not_declared");

    // Survives restart from host ledger file.
    const reloaded = new RoutineGrantLedger({ path });
    assert.equal(
      reloaded.verify({ slug: "ops-watch", contentHash: v1Hash, action: "send_alert", channel: "dingtalk", target: "cid_ops" }).allowed,
      true
    );

    assert.equal(reloaded.revoke("ops-watch", "chris", "no longer needed"), true);
    const afterRevoke = new RoutineGrantLedger({ path }).verify({
      slug: "ops-watch",
      contentHash: v1Hash,
      action: "send_alert",
      channel: "dingtalk",
      target: "cid_ops",
    });
    assert.equal(afterRevoke.allowed, false);
    assert.equal(!afterRevoke.allowed ? afterRevoke.reason : "", "no_grant");

    // Corrupt trailing line in ledger does not crash replay.
    writeFileSync(path, `${JSON.stringify({ at: new Date().toISOString(), kind: "routine-grant-approved", id: "x" })}\n{bad-json\n`, { flag: "a" });
    assert.doesNotThrow(() => new RoutineGrantLedger({ path }));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
