/** What bounds a background fork across restarts (INV-2644); the episodes are in fork-restart-scenario.test.ts. */

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { AgentBus } from "../agents/bus.ts";
import { AgentRegistry } from "../agents/registry.ts";
import { FORK_MAX_AGE_MS, FORK_PICKUPS, forkRefusal } from "./fork-recovery.ts";
import type { OpenFork } from "./pending-work.ts";
import { MAX_RESUMES, TurnLedger } from "./resume.ts";

test("a background fork is picked up unless it has been too often, is too old, keeps ending the process, or has lost its brief", () => {
  const root = mkdtempSync(join(tmpdir(), "agentbox-fork-recovery-"));
  try {
    const registry = new AgentRegistry(join(root, "agents"));
    const ada = registry.create({ name: "Ada" });
    const turns = new TurnLedger(join(root, "turns.jsonl"));
    let queued = false;
    const host = { registry, turns, bus: { hasQueuedFork: (_: string, __: string, ref: { inboxSeq?: number }) => queued && ref.inboxSeq === 41 } as unknown as AgentBus };
    const now = Date.parse("2026-12-03T12:00:00.000Z");
    const fork = (child: string, over: Partial<OpenFork> = {}): OpenFork => ({
      id: `pw-${child}`, kind: "fork", agentId: ada.id, parent: "main", child: `fork/main-${child}`, brief: child,
      at: new Date(now - 60_000).toISOString(), admitted: true, background: true, resumes: 0, ...over,
    });
    const why = (candidate: OpenFork) => forkRefusal(host, candidate, now);

    // Its brief never ran and is not in the queue either: there is nothing to go on from.
    assert.match(why(fork("lost")) ?? "", /brief was lost/);
    queued = true;
    assert.match(why(fork("lost")) ?? "", /brief was lost/, "an unrelated queued admission is not the brief");
    assert.match(why(fork("lost", { inboxSeq: 40 })) ?? "", /brief was lost/);
    assert.equal(why(fork("lost", { inboxSeq: 41 })), undefined, "a brief still queued is replayed");
    queued = false;

    // Something in its conversation: it had started, and is read or continued.
    registry.appendTranscript(ada.id, { role: "user", text: "the brief", at: new Date(now).toISOString() }, "fork/main-ran");
    assert.equal(why(fork("ran")), undefined);

    assert.equal(why(fork("ran", { resumes: FORK_PICKUPS - 1 })), undefined);
    assert.match(why(fork("ran", { resumes: FORK_PICKUPS })) ?? "", new RegExp(`picked up after ${FORK_PICKUPS} restarts`));

    assert.equal(why(fork("ran", { at: new Date(now - FORK_MAX_AGE_MS + 1000).toISOString() })), undefined);
    assert.match(why(fork("ran", { at: new Date(now - FORK_MAX_AGE_MS - 1000).toISOString() })) ?? "", /started more than 24 hours ago/);

    // A turn the process died in is started again until the turn ledger's own limit; a clean shutdown is not counted.
    turns.begin({ id: "t-once", agentId: ada.id, about: "slice", conversation: "fork/main-once", attempt: MAX_RESUMES - 1 });
    turns.begin({ id: "t-spent", agentId: ada.id, about: "slice", conversation: "fork/main-spent", attempt: MAX_RESUMES });
    turns.begin({ id: "t-clean", agentId: ada.id, about: "slice", conversation: "fork/main-clean", attempt: MAX_RESUMES });
    turns.markClean("t-clean");
    assert.equal(why(fork("once")), undefined);
    assert.match(why(fork("spent")) ?? "", /a turn is not started again after that/);
    assert.equal(why(fork("clean")), undefined, "restarting the host on purpose does not use a fork up");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
