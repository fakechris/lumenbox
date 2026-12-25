/**
 * What a restart does with a member's turn it will not pick up again (INV-3561): through the orchestrator's own recovery
 * entry, read from the three records a person's request depends on — the turn ledger, the request, the inbox.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { AgentRegistry } from "../agents/registry.ts";
import { Inbox } from "../agents/inbox.ts";
import type { InboundMessage } from "../agents/bus.ts";
import { Orchestrator } from "./orchestrator.ts";
import { MAX_RESUMES, TurnLedger } from "./resume.ts";
import { resourceKey } from "./work-governance.ts";
import { tempDir } from "../testing/temp-dir.ts";

type Stop = "recovery" | "work";

/** One home; every `host()` is a new process of the host over it. Ada asked Bo, Bo's turn took the message and was cut. */
function cut(attempt = 1, second = false, resumedOnce = false) {
  const root = tempDir("agentbox-abandoned-");
  process.env.AGENTBOX_HOME = root;
  const registry = new AgentRegistry(join(root, "agents")), ledgerPath = join(root, "turns.jsonl");
  const ada = registry.create({ name: "Ada" }), bo = registry.create({ name: "Bo" });
  const host = (inbox: Inbox<InboundMessage>, stop?: Stop) => {
    const orch = new Orchestrator({ registry, useBox: false, turns: new TurnLedger(ledgerPath), inbox, tasks: null, mcp: null, hooks: null, extensions: null, pendingWork: null });
    orch.bus.holdUntil = new Promise(() => {}); // no turn runs: what recovery itself writes is on test
    if (stop) {
      const key = stop === "work" ? resourceKey("work", orch.bus.workAttention!.all()[0]!.id) : resourceKey("recovery", "t1");
      orch.governance.save({ schema: "work-governance/v1", id: "op1", digest: "d", by: "p", at: "2026-01-01T00:00:00.000Z", selections: [{ row: { key, kind: stop, target: {} }, action: "stop" }], results: [] } as never);
    }
    return orch;
  };
  const inbox = new Inbox<InboundMessage>(join(root, "inbox.jsonl"), () => {});
  const first = host(inbox), focus = first.bus.workAttention!;
  const person = { id: "m1", admissionKind: "person", fromId: "user", fromName: "Mia", principalId: "p", text: "Collect the quotes", priority: false, receivedAt: new Date().toISOString(), conversation: "main" } as unknown as InboundMessage;
  const work = focus.begin(ada.id, "main", [person])!;
  first.bus.send({ fromId: ada.id, toId: bo.id, text: "the quotes, please", work });
  if (second) first.bus.send({ fromId: ada.id, toId: bo.id, text: "and the delivery dates", work });
  const [asked, other] = first.bus.drain(bo.id, "main");
  if (other) inbox.start([(other as { admission?: number }).admission]); // taken by a turn of its own, which is not the one on record
  first.turns!.begin({ id: "t1", agentId: bo.id, causedBy: [asked!.id], about: asked!.text, recoveryOwner: { kind: "person" }, workId: work.id, attempt: resumedOnce ? 1 : attempt });
  if (resumedOnce) { // picked up once already: the turn now on record was opened by a resume note, and names the one it goes on from
    first.turns!.end("t1", "resumed");
    first.turns!.begin({ id: "t2", agentId: bo.id, causedBy: ["a-resume-note"], resumeOf: "t1", about: asked!.text, recoveryOwner: { kind: "person" }, workId: work.id, attempt });
  }
  /** What the records say now, read by a host that has just started and recovered. */
  const after = (orch: Orchestrator) => {
    const request = orch.bus.workAttention!.byId(work.id), rows = new Inbox<InboundMessage>(join(root, "inbox.jsonl"), () => {}).pending();
    return {
      ledger: readFileSync(ledgerPath, "utf8").split("\n").filter(Boolean).map(line => JSON.parse(line)).filter(line => line.event === "end").map(line => `${line.id}:${line.how}`),
      delegations: (request?.delegations ?? []).map(item => item.settled?.why ?? "open"),
      awaiting: request?.awaiting ?? [],
      toAda: rows.filter(row => row.agentId === ada.id).map(row => ({ settles: row.message.settles?.why, text: row.message.text })),
      toBo: rows.filter(row => row.agentId === bo.id).length,
    };
  };
  const restart = (stop?: Stop, before?: (orch: Orchestrator, inbox: Inbox<InboundMessage>) => void) => { const kept = new Inbox<InboundMessage>(join(root, "inbox.jsonl"), () => {}), orch = host(kept, stop); before?.(orch, kept); orch.bus.recover(); const did = orch.resumeInterrupted(); return { did, ...after(orch) }; };
  return { registry, ada, bo, restart, cleanup: () => { delete process.env.AGENTBOX_HOME; rmSync(root, { recursive: true, force: true }); } };
}

/** The delegation is ended as interrupted, whoever asked has one note that says so, and the request waits for nobody. */
function handedBack(seen: ReturnType<ReturnType<typeof cut>["restart"]>, how: string, ledger = [`t1:${how}`]) {
  assert.deepEqual(seen.ledger, ledger);
  assert.deepEqual(seen.delegations, ["interrupted"]);
  assert.deepEqual(seen.awaiting, []);
  assert.equal(seen.toAda.length, 1, "one note to whoever asked");
  assert.equal(seen.toAda[0]!.settles, "interrupted");
  assert.match(seen.toAda[0]!.text, /Decide whether this still needs doing/);
}

for (const [name, how, attempt, before] of [
  ["tried as often as it is", "given-up", MAX_RESUMES, undefined],
  ["its agent was removed", "agent-gone", 1, (kit: ReturnType<typeof cut>) => kit.registry.remove(kit.bo.id, { archive: false })],
  ["its context was replaced", "context-superseded", 1, (kit: ReturnType<typeof cut>) => { const store = kit.registry.contextStore(kit.bo.id, "main"); store.advance("switch-1", store.current().epoch); }],
] as const) {
  test(`a member's turn given up at a restart (${name}) ends what it was asked and tells whoever asked, once`, () => {
    const kit = cut(attempt);
    try {
      before?.(kit);
      const first = kit.restart();
      assert.deepEqual(first.did, { resumed: 0, abandoned: 1 });
      handedBack(first, how);
      // Another restart finds nothing to do and says nothing again.
      const second = kit.restart();
      assert.deepEqual(second.did, { resumed: 0, abandoned: 0 });
      handedBack(second, how);
    } finally { kit.cleanup(); }
  });
}

test("a turn picked up again keeps its delegation open and tells nobody", () => {
  const kit = cut();
  try {
    const seen = kit.restart();
    assert.deepEqual(seen.did, { resumed: 1, abandoned: 0 });
    assert.deepEqual(seen.delegations, ["open"]);
    assert.deepEqual(seen.toAda, []);
    assert.equal(seen.toBo, 1, "the resume note");
  } finally { kit.cleanup(); }
});

test("the process ends after whoever asked was told and before the ledger's line: the next start ends the turn and tells nobody twice", () => {
  const kit = cut(MAX_RESUMES);
  try {
    // The ledger refuses its end line once, as a process killed there would have left it.
    assert.throws(() => kit.restart(undefined, orch => { orch.turns!.end = () => { throw new Error("killed here"); }; }), /killed here/);
    const seen = kit.restart();
    assert.deepEqual(seen.did, { resumed: 0, abandoned: 1 });
    handedBack(seen, "given-up");
  } finally { kit.cleanup(); }
});

test("a turn picked up once and then given up ends the delegation the first turn had taken", () => {
  const kit = cut(MAX_RESUMES, false, true);
  try {
    handedBack(kit.restart(), "given-up", ["t1:resumed", "t2:given-up"]);
  } finally { kit.cleanup(); }
});

test("two delegations to one member: the turn's own is ended, and a restart cut before the ledger's line does not take the other for it", () => {
  const kit = cut(MAX_RESUMES, true);
  try {
    assert.throws(() => kit.restart(undefined, orch => { orch.turns!.end = () => { throw new Error("killed here"); }; }), /killed here/);
    const seen = kit.restart();
    assert.deepEqual(seen.delegations, ["interrupted", "open"], "the other delegation is not this turn's");
    assert.equal(seen.toAda.length, 1, "one note, for the one delegation");
    assert.deepEqual(seen.ledger, ["t1:given-up"]);
  } finally { kit.cleanup(); }
});

test("the note could not be kept: the delegation stays open and the turn stays on record, and the next start tells whoever asked", () => {
  const kit = cut(MAX_RESUMES);
  try {
    const failed = kit.restart(undefined, (_orch, inbox) => { inbox.admit = () => { throw new Error("disk full"); }; });
    assert.deepEqual(failed.ledger, [], "not ended: what it owes has not been said");
    assert.deepEqual(failed.delegations, ["open"]);
    assert.deepEqual(failed.toAda, []);
    handedBack(kit.restart(), "given-up");
  } finally { kit.cleanup(); }
});

test("a person stopped the member's recovery, the request stands: the delegation ends and whoever asked is told", () => {
  const kit = cut();
  try {
    handedBack(kit.restart("recovery"), "resource-stopped");
    handedBack(kit.restart("recovery"), "resource-stopped");
  } finally { kit.cleanup(); }
});

test("a person stopped the whole request: the delegation is closed and nothing is woken", () => {
  const kit = cut();
  try {
    const seen = kit.restart("work");
    assert.deepEqual(seen.ledger, ["t1:resource-stopped"]);
    assert.deepEqual(seen.delegations, ["interrupted"]);
    assert.deepEqual(seen.awaiting, []);
    assert.deepEqual(seen.toAda, [], "no note that would start the stopped work again");
    assert.equal(seen.toBo, 0);
  } finally { kit.cleanup(); }
});
