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
      ledger.verify({ slug: "ops-watch", agentId: "agent-ada", contentHash: v1Hash, action: "send_alert", channel: "dingtalk", target: "cid_ops" }).allowed,
      false
    );

    assert.throws(() => ledger.approve({ slug: "ops-watch", agentId: "agent-ada", contentHash: v1Hash, grants, by: "agent:ada" }), /person/i);

    const proof = ledger.approve({ slug: "ops-watch", agentId: "agent-ada", contentHash: v1Hash, grants, by: "user:chris" });
    assert.equal(proof.contentHash, v1Hash);
    assert.equal(proof.by, "user:chris");

    const ok = ledger.verify({ slug: "ops-watch", agentId: "agent-ada", contentHash: v1Hash, action: "send_alert", channel: "dingtalk", target: "cid_ops" });
    assert.equal(ok.allowed, true);

    const edited = ledger.verify({ slug: "ops-watch", agentId: "agent-ada", contentHash: v2Hash, action: "send_alert", channel: "dingtalk", target: "cid_ops" });
    assert.equal(edited.allowed, false);
    assert.equal(!edited.allowed ? edited.reason : "", "hash_mismatch");

    const wrongTarget = ledger.verify({ slug: "ops-watch", agentId: "agent-ada", contentHash: v1Hash, action: "send_alert", channel: "dingtalk", target: "cid_all_staff" });
    assert.equal(wrongTarget.allowed, false);
    assert.equal(!wrongTarget.allowed ? wrongTarget.reason : "", "target_not_declared");

    // Survives restart from host ledger file.
    const reloaded = new RoutineGrantLedger({ path });
    assert.equal(
      reloaded.verify({ slug: "ops-watch", agentId: "agent-ada", contentHash: v1Hash, action: "send_alert", channel: "dingtalk", target: "cid_ops" }).allowed,
      true
    );

    assert.equal(reloaded.revoke("ops-watch", "user:chris", "no longer needed", "agent-ada"), true);
    const afterRevoke = new RoutineGrantLedger({ path }).verify({
      slug: "ops-watch",
      agentId: "agent-ada",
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

test("only a signed-in person approves a routine grant, and only for one agent's routine (INV-2972)", () => {
  const dir = mkdtempSync(join(tmpdir(), "agentbox-routine-grants-"));
  const path = join(dir, "routine-grants.jsonl");
  try {
    const ledger = new RoutineGrantLedger({ path });
    const contentHash = routineContentHash({ "SKILL.md": "v1" });
    const grants = [{ action: "send_alert" as const, channel: "dingtalk", target: "cid_ops" }];
    // A name typed into a request is not a person: the approver is who the page or phone authenticated (`user:<id>`).
    for (const by of ["user", "user:", "chris", "Chris", "the operator", "agent:ada", "routine:x", "system", ""]) {
      assert.throws(() => ledger.approve({ slug: "x", agentId: "agent-a", contentHash, grants, by }), /signed-in person/, by);
    }
    // A grant names the agent whose routine it is: one without would cover any agent's copy of the folder.
    assert.throws(() => ledger.approve({ slug: "x", contentHash, grants, by: "user:chris" } as never), /agent/);
    ledger.approve({ slug: "x", agentId: "agent-a", contentHash, grants, by: "user:chris" });
    assert.equal(ledger.verify({ slug: "x", agentId: "agent-a", contentHash, action: "send_alert", channel: "dingtalk", target: "cid_ops" }).allowed, true);
    assert.equal(ledger.verify({ slug: "x", agentId: "agent-b", contentHash, action: "send_alert", channel: "dingtalk", target: "cid_ops" }).allowed, false);
    assert.equal(ledger.verify({ slug: "x", contentHash, action: "send_alert", channel: "dingtalk", target: "cid_ops" }).allowed, false);
    // A line written before this rule, unscoped or by a typed name, is not replayed as a grant.
    writeFileSync(path, `${JSON.stringify({ at: "2026-12-11T00:00:00Z", kind: "routine-grant-approved", id: "rg-old", slug: "y", contentHash, grants, by: "user:chris" })}\n`, { flag: "a" });
    writeFileSync(path, `${JSON.stringify({ at: "2026-12-11T00:00:00Z", kind: "routine-grant-approved", id: "rg-typed", slug: "z", agentId: "agent-a", contentHash, grants, by: "chris" })}\n`, { flag: "a" });
    const replayed = new RoutineGrantLedger({ path });
    assert.equal(replayed.activeProof("y", "agent-a"), undefined);
    assert.equal(replayed.activeProof("z", "agent-a"), undefined);
    assert.equal(replayed.activeProof("x", "agent-a")?.by, "user:chris");
    assert.equal(replayed.verify({ slug: "x", agentId: "agent-a", contentHash, action: "send_alert", channel: "dingtalk", target: "cid_ops" }).allowed, true,
      "an older format and a refused approval are skipped on purpose: the ledger stays readable");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a record in the current format that fails its own shape makes the ledger unreadable: a broken revocation never revives a grant (INV-3117)", () => {
  const dir = mkdtempSync(join(tmpdir(), "agentbox-routine-grants-"));
  try {
    const contentHash = routineContentHash({ "SKILL.md": "v1" });
    const grants = [{ action: "send_alert" as const, channel: "dingtalk", target: "cid_ops" }];
    const grant = { at: "2026-12-21T09:00:00Z", kind: "routine-grant-approved", id: "rg-1", slug: "x", agentId: "agent-a", contentHash, grants, by: "user:chris" };
    const revoke = { at: "2026-12-21T10:00:00Z", kind: "routine-grant-revoked", slug: "x", agentId: "agent-a", by: "user:chris" };
    const check = { slug: "x", agentId: "agent-a", contentHash, action: "send_alert" as const, channel: "dingtalk", target: "cid_ops" };
    const replay = (name: string, ...lines: object[]) => {
      const path = join(dir, name);
      writeFileSync(path, lines.map(line => JSON.stringify(line)).join("\n") + "\n");
      return new RoutineGrantLedger({ path }).verify(check);
    };
    assert.equal(replay("granted.jsonl", grant).allowed, true);
    assert.equal(replay("revoked.jsonl", grant, revoke).allowed, false);
    const brokenRevoke = replay("broken-revoke.jsonl", grant, { ...revoke, agentId: 42 });
    assert.equal(brokenRevoke.allowed, false, "a revocation with a wrong-typed agentId does not leave the old grant standing");
    assert.equal(!brokenRevoke.allowed && brokenRevoke.reason, "unreadable");
    assert.match(!brokenRevoke.allowed ? brokenRevoke.message : "", /line 2 of .* is not a valid grant record/);
    for (const [name, broken] of [["agentId", { ...grant, id: "rg-2", agentId: ["agent-a"] }], ["grants", { ...grant, id: "rg-2", grants: "send_alert:dingtalk:cid_ops" }],
      ["declaration", { ...grant, id: "rg-2", grants: [{ action: "send_alert", channel: "*", target: "cid_ops" }] }], ["kind", { ...grant, kind: "routine-grant-renamed" }]] as const) {
      const verdict = replay(`broken-${name}.jsonl`, grant, broken);
      assert.equal(!verdict.allowed && verdict.reason, "unreadable", `a corrupt ${name} makes the grants unverifiable`);
    }
    // Every read that authorises gives that same answer; why is a read of its own.
    const unread = (() => { const path = join(dir, "reads.jsonl"); writeFileSync(path, [grant, { ...revoke, agentId: 42 }].map(line => JSON.stringify(line)).join("\n") + "\n"); return new RoutineGrantLedger({ path }); })();
    assert.deepEqual([unread.verify(check).allowed, unread.activeProof("x", "agent-a"), unread.list()], [false, undefined, []]);
    assert.match(unread.unverifiable() ?? "", /line 2 of .* is not a valid grant record/);
    for (const [field, value] of [["at", 1766311200000], ["reason", { said: "changed" }]] as const) {
      const verdict = replay(`revoke-${field}.jsonl`, grant, { ...revoke, [field]: value });
      assert.equal(!verdict.allowed && verdict.reason, "unreadable", `a revocation with a wrong-typed ${field}`);
    }
    // The older unscoped revocation names no agent: it revoked a scope no grant has now, and is skipped on purpose.
    const { agentId: _unscoped, ...legacyRevoke } = revoke;
    assert.equal(replay("legacy-revoke.jsonl", grant, legacyRevoke).allowed, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
