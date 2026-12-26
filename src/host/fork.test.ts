import { ForkEvents } from "./fork-events.ts";
import { PendingWork } from "./pending-work.ts";
import { fixtureAdmission } from "../testing/admission.ts";
/**
 * Fork: the fan-out over material too large to read in one context.
 *
 * The claims that matter are about isolation and cost — each fork starts blank, they
 * run at once rather than in sequence, one failing is a gap rather than a collapse,
 * and a fork cannot fork again.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { AgentBus, type InboundMessage } from "../agents/bus.ts";
import { AgentRegistry } from "../agents/registry.ts";
import { dispatchTool, FORK_PREFIX, MAX_FORKS } from "./tools.ts";
import { JobWatch } from "./job-watch.ts";
import { ASYNC_CONTRACT } from "./async-contract.ts";
import { SEND_NOW } from "../agents/step-interrupt.ts";
import { extractForwardedRequest } from "./fork-handoff.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { TestBus } from "../agents/testing/bus.ts";

useTempDirCleanup();

/**
 * A bus whose turns answer with whatever the brief asked for, recording the
 * conversation each ran in — which is where isolation is visible.
 */
function harness(recorded = false) {
  const root = tempDir("agentbox-fork-");
  const pendingWork = recorded ? new PendingWork(join(root, "pending-work.jsonl")) : undefined;
  if (pendingWork) pendingWork.forks = new ForkEvents(join(root, "fork-events.jsonl"));
  const registry = new AgentRegistry(root);
  const agent = registry.create({ name: "Ada" });
  const seen: { conversation: string; text: string }[] = [];
  let concurrent = 0;
  let peak = 0;
  // A SLOW brief does not sleep for a fixed time: it waits until the test opens this gate.
  // The test then asserts on the order of events rather than on how many milliseconds a
  // loaded event loop happened to take (INV-934).
  let openGate: () => void = () => {};
  const gate = new Promise<void>(resolve => {
    openGate = resolve;
  });
  let slowFinished = false;
  const finished: string[] = [];

  const bus = new TestBus(
    registry,
    async (record, inbound: readonly InboundMessage[], _signal, conversation) => {
      concurrent += 1;
      peak = Math.max(peak, concurrent);
      const brief = inbound.map(message => message.text).join(" ");
      seen.push({ conversation, text: brief });
      if (brief.includes("SLOW")) {
        await gate;
        slowFinished = true;
      } else {
        await new Promise(resolve => setTimeout(resolve, 30));
      }
      concurrent -= 1;
      if (brief.includes("REFUSED")) pendingWork?.forks?.fenced(record.id, conversation, "bash", "fork");
      if (brief.includes("BREAK")) throw new Error("this piece was unreadable");
      registry.appendTranscript(
        record.id,
        { role: "assistant", text: `read ${brief}`, at: new Date().toISOString() },
        conversation
      );
      finished.push(brief);
    }
  );

  const context = { agent, registry, bus, box: undefined, ...(pendingWork ? { pendingWork } : {}) } as unknown as Parameters<
    typeof dispatchTool
  >[2];

  return {
    context, root, pendingWork,
    seen,
    peak: () => peak,
    finished,
    releaseSlow: () => openGate(),
    slowFinished: () => slowFinished,
    cleanup: () => {
      openGate();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

/** Polls until `condition` holds; the timeout is a safety net, not the thing asserted. */
async function until(condition: () => boolean, what: string, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`gave up waiting for ${what}`);
    await new Promise(resolve => setTimeout(resolve, 5));
  }
}

test("forks run at once, each in its own conversation, and only answers come back", async () => {
  const { context, seen, peak, cleanup } = harness();
  try {
    const result = await dispatchTool(
      "Fork",
      { briefs: ["chapter one", "chapter two", "chapter three"] },
      context
    );

    // Each got its own brief and nothing else — no shared history to leak through.
    assert.deepEqual(
      seen.map(entry => entry.text).sort(),
      ["chapter one", "chapter three", "chapter two"]
    );
    assert.equal(new Set(seen.map(entry => entry.conversation)).size, 3, "three conversations");
    assert.ok(
      seen.every(entry => entry.conversation.startsWith(FORK_PREFIX)),
      "and they are recognisable as forks"
    );
    assert.ok(peak() > 1, "they overlap rather than queueing behind each other");

    // What comes back is the findings, labelled, for the caller to combine.
    assert.match(result.text, /3 forks finished/);
    assert.match(result.text, /read chapter one/);
    assert.match(result.text, /read chapter three/);
    assert.match(result.text, /combining them is yours/);
  } finally {
    cleanup();
  }
});

test("a fork that failed after the host refused it a tool still hands the parent that record (INV-3472)", async () => {
  const { context, cleanup } = harness(true);
  try {
    const result = await dispatchTool("Fork", { briefs: ["good one", "REFUSED then BREAK"] }, context);
    assert.match(result.text, /fork 2 FAILED/);
    assert.match(result.text, /fork 2 FAILED[\s\S]*\[host record: this fork was refused bash \(not offered to this fork\)\./, "the refusal is beside the failure it may explain");
    assert.equal(result.text.split("[host record:").length, 2, "and only on the fork that was refused");
  } finally {
    cleanup();
  }
});

test("a fork whose record cannot be written is not started, and says so: its report would have had nowhere to be read back from (INV-3603)", async () => {
  const { context, root, pendingWork, seen, cleanup } = harness(true);
  try {
    mkdirSync(join(root, "fork-events.jsonl")); // the record cannot be written
    const result = await dispatchTool("Fork", { briefs: ["east"] }, context);
    assert.match(result.text, /fork 1 FAILED ---\nthe host could not write this fork's record, so the fork was not started\. Nothing ran\./);
    assert.deepEqual([seen.length, pendingWork!.forks!.children(context.agent.id).length], [0, 0], "nothing ran, and nothing is shown as a fork that exists");
    assert.deepEqual((result as { commit?: { how: string }[] }).commit?.map(entry => entry.how), ["failed"], "its row is the turn's to close, as failed, with the result it is handed");
  } finally {
    cleanup();
  }
});

test("one fork failing is a gap in the findings, not a collapse of the fan-out", async () => {
  const { context, cleanup } = harness();
  try {
    const result = await dispatchTool("Fork", { briefs: ["good one", "BREAK"] }, context);
    assert.ok(!result.isError, "the others still answered");
    assert.match(result.text, /read good one/);
    assert.match(result.text, /fork 2 FAILED/);
    assert.match(result.text, /unreadable/, "and it says what went wrong, in place");
  } finally {
    cleanup();
  }
});

test("a fork cannot fork, and a hundred at once is refused with a number", async () => {
  const { context, cleanup } = harness();
  try {
    const nested = await dispatchTool(
      "Fork",
      { briefs: ["deeper"] },
      { ...context, conversation: `${FORK_PREFIX}main-abc-1` }
    );
    assert.ok(nested.isError);
    assert.match(nested.text, /cannot fork again/);

    const tooMany = await dispatchTool(
      "Fork",
      { briefs: Array.from({ length: MAX_FORKS + 1 }, (_, index) => `piece ${index}`) },
      context
    );
    assert.ok(tooMany.isError);
    assert.match(tooMany.text, new RegExp(String(MAX_FORKS)), "says the limit rather than truncating");

    const empty = await dispatchTool("Fork", { briefs: [] }, context);
    assert.ok(empty.isError);
  } finally {
    cleanup();
  }
});

test("an instruction arriving mid-join wakes the coordinator; late forks report as messages (R8)", async () => {
  const { context, seen, finished, releaseSlow, slowFinished, cleanup } = harness();
  try {
    const pending = dispatchTool("Fork", { briefs: ["quick one", "SLOW SLOW SLOW"] }, context);
    // The person speaks once the quick fork has answered and while fork 2 is still working:
    // fork 2 cannot finish until the test lets it, so the join can only return on the steer.
    await until(() => finished.includes("quick one"), "the quick fork to finish");
    context.bus.sendFromUser(context.agent.id, "actually, stop and summarise", fixtureAdmission());
    // A join that waits for the slow fork would wait for the gate forever: fail it instead.
    const result = await Promise.race([
      pending,
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error("the join did not return on the steer")), 10_000).unref()
      ),
    ]);
    assert.equal(slowFinished(), false, "the join returned on the steer, not on the slow fork");
    assert.match(result.text, /join was cut short: 1 of 2 finished/);
    assert.match(result.text, /fork 2 is still running/);
    assert.match(result.text, /read quick one/);
    assert.doesNotMatch(result.text, /read SLOW/);
    // The steering itself is untouched: the turn reads it at its next boundary.
    assert.equal(context.bus.pendingCount(context.agent.id), 1);

    // The slow fork lands later, as a system message into the conversation that forked.
    releaseSlow();
    const isLate = (entry: { conversation: string; text: string }) =>
      entry.conversation === "main" && entry.text.includes("fork 2");
    await until(() => seen.some(isLate), "the late fork to report into the parent conversation");
    const late = seen.find(isLate);
    assert.ok(late, "the late fork's findings were delivered into the parent conversation");
    assert.match(late.text, /has finished/);
  } finally {
    cleanup();
  }
});

test("the background receipt forbids polling, predicting and narrating the delegated work (INV-785)", async () => {
  const { context, seen, cleanup } = harness();
  try {
    const result = await dispatchTool("Fork", { briefs: ["quick one"], background: true }, context);
    assert.match(result.text, /Started 1 fork in the background/);
    assert.match(result.text, /End your turn now/);
    // What the parent is told not to do while the fork runs, each seen once — polling, predicting or
    // inventing the result, promising a time — and what happens instead. The same sentence the tool's
    // description carries, so the call's answer cannot drift from what the model planned on.
    assert.ok(result.text.includes(ASYNC_CONTRACT), result.text);
    assert.match(ASYNC_CONTRACT, /reaches you by itself as a message/);
    assert.match(ASYNC_CONTRACT, /do not poll for it, predict or invent it, or promise when/);
    assert.match(result.text, /Do not keep writing about the delegated work/);
    const landed = () => seen.some(entry => entry.conversation === "main" && /has finished/.test(entry.text));
    await until(landed, "the background fork to land as a message");
    assert.ok(landed(), "the fork landed as a message");
  } finally {
    cleanup();
  }
});

// ── docs/32: the fork ledger ─────────────────────────────────────────────────────────────

test("every fork is recorded before its message is queued, admitted with its inbox seq, and committed only by the engine", async () => {
  const { context, cleanup } = harness();
  const root = tempDir("agentbox-fork-ledger-");
  try {
    const { PendingWork } = await import("./pending-work.ts");
    const ledger = new PendingWork(join(root, "pending-work.jsonl"));
    const withLedger = { ...context, pendingWork: ledger, workId: "w-1", turnId: "t-1" } as typeof context;
    const result = await dispatchTool("Fork", { briefs: ["chapter one", "chapter two"] }, withLedger);
    assert.match(result.text, /2 forks finished/);
    // The tool hands the engine what to commit; it does not commit itself.
    assert.deepEqual(result.commit?.map(entry => entry.how), ["done", "done"]);
    const open = ledger.open();
    assert.equal(open.length, 2, "open until the engine commits after the results entry is on disk");
    assert.ok(open.every(fork => fork.admitted), "admitted after sendFromUser");
    assert.ok(open.every(fork => fork.child.startsWith("fork/main-")));
    // A failing fork commits as failed, not done.
    const mixed = await dispatchTool("Fork", { briefs: ["fine", "BREAK"] }, withLedger);
    assert.deepEqual(mixed.commit?.map(entry => entry.how), ["done", "failed"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
    cleanup();
  }
});

test("background forks are bounded per agent, across calls: one more than the limit is refused and nothing is started (INV-2644)", async () => {
  const { context, seen, releaseSlow, cleanup } = harness();
  const root = tempDir("agentbox-fork-cap-");
  try {
    const { PendingWork } = await import("./pending-work.ts");
    const { MAX_BACKGROUND_FORKS } = await import("./fork-tool.ts");
    const ledger = new PendingWork(join(root, "pending-work.jsonl"));
    const withLedger = { ...context, pendingWork: ledger } as typeof context;
    const some = (n: number, name: string) => Array.from({ length: n }, (_, index) => `SLOW ${name} ${index + 1}`);

    // Two calls, each within what one call may start, together exactly at the limit.
    assert.equal((await dispatchTool("Fork", { briefs: some(MAX_BACKGROUND_FORKS - 2, "first"), background: true }, withLedger)).isError, undefined);
    assert.equal((await dispatchTool("Fork", { briefs: some(2, "second"), background: true }, withLedger)).isError, undefined);
    await until(() => seen.length === MAX_BACKGROUND_FORKS, "every background fork to be at work");

    const over = await dispatchTool("Fork", { briefs: ["one too many"], background: true }, withLedger);
    assert.equal(over.isError, true);
    assert.match(over.text, new RegExp(`${MAX_BACKGROUND_FORKS} forks are already running in the background`));
    assert.match(over.text, /nothing was started/);
    for (const fork of ledger.open()) assert.ok(over.text.includes(fork.id), "it names what is out, so one can be cancelled");
    assert.equal(ledger.open().length, MAX_BACKGROUND_FORKS, "no record was written for the refused fork");
    assert.equal(seen.some(entry => entry.text.includes("one too many")), false, "and no child ran");

    // The limit is on what is out, not on what was ever started: once they land there is room again.
    releaseSlow();
    await until(() => ledger.open().length === 0, "the background forks to land");
    assert.equal((await dispatchTool("Fork", { briefs: ["room again"], background: true }, withLedger)).isError, undefined);
    await until(() => ledger.open().length === 0, "the last fork to land");
  } finally {
    rmSync(root, { recursive: true, force: true });
    cleanup();
  }
});

test("a ledger that cannot be written stops the fork before any message is queued", async () => {
  const { context, seen, cleanup } = harness();
  const root = tempDir("agentbox-fork-noledger-");
  try {
    const { PendingWork } = await import("./pending-work.ts");
    // The path is a directory: no record can be appended.
    const broken = { ...context, pendingWork: new PendingWork(root) } as typeof context;
    const result = await dispatchTool("Fork", { briefs: ["chapter one"] }, broken);
    assert.equal(result.isError, true);
    assert.match(result.text, /nothing was started/);
    await new Promise(resolve => setTimeout(resolve, 60));
    assert.equal(seen.length, 0, "no child ran");
    assert.equal(context.bus.pendingCount(context.agent.id), 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
    cleanup();
  }
});

test("a fork child is fenced: the withheld tools are not offered, and a forged call is refused at dispatch (docs/32 §2)", async () => {
  const { context, cleanup } = harness();
  try {
    const { buildTools, FORK_WITHHELD_TOOLS } = await import("./tools.ts");
    const main = buildTools(true, true, undefined, false, true, true, true).map(tool => tool.name);
    const fork = buildTools(true, true, undefined, false, false, true, true, true).map(tool => tool.name);
    for (const name of FORK_WITHHELD_TOOLS) assert.ok(!fork.includes(name), `${name} withheld`);
    for (const name of ["SendToAgent", "Tasks", "RememberFact", "Fork", "OtherThreads"]) assert.ok(main.includes(name), `${name} offered to the main conversation`);
    for (const name of ["bash", "read_file", "list_dir", "SetTodos", "Recall", "ReadHistory"]) assert.ok(fork.includes(name), `${name} kept for a fork`);

    // Offered or not, the dispatcher refuses it in a fork conversation.
    const teammate = context.registry.create({ name: "Bob" });
    const inFork = { ...context, conversation: "fork/main-abc-1" } as typeof context;
    const refused = await dispatchTool("SendToAgent", { agent_id: teammate.id, text: "help" }, inFork);
    assert.equal(refused.isError, true);
    assert.match(refused.text, /not available in a fork/);
    assert.equal(context.bus.pendingCount(teammate.id), 0, "nothing was sent");
    // The person-facing and desktop channels too, whatever was offered.
    for (const name of ["RunOnHost", "computer", "AskUser", "RememberFact"]) {
      const blocked = await dispatchTool(name, {}, inFork);
      assert.equal(blocked.isError, true, name);
      assert.match(blocked.text, /not available in a fork/, name);
    }
  } finally {
    cleanup();
  }
});

test("a fork's handoff line is read, not guessed: status reaches the parent, a missing line is unstated", async () => {
  const { readHandoff, HANDOFF_PREFIX } = await import("./tools.ts");
  // Well-formed: status and reason come off the end, the body is what remains.
  const blocked = readHandoff(`I read the file.\n${HANDOFF_PREFIX}{"status":"blocked","reason":"needs the board"}`);
  assert.equal(blocked.status, "blocked");
  assert.equal(blocked.reason, "needs the board");
  assert.equal(blocked.body, "I read the file.");
  // Absent, malformed, or an unknown status: unstated, never done.
  assert.equal(readHandoff("I read the file.").status, "unstated");
  assert.equal(readHandoff(`x\n${HANDOFF_PREFIX}{"status":`).status, "unstated");
  assert.equal(readHandoff(`x\n${HANDOFF_PREFIX}{"status":"finished"}`).status, "unstated");
  // A line that is not last is prose, not a verdict.
  assert.equal(readHandoff(`${HANDOFF_PREFIX}{"status":"done"}\nmore text`).status, "unstated");

  // End to end: the parent's join header carries what the child said.
  const root = tempDir("agentbox-fork-handoff-");
  try {
    const registry = new AgentRegistry(root);
    const agent = registry.create({ name: "Ada" });
    const bus = new TestBus(registry, async (record, inbound: readonly InboundMessage[], _signal, conversation) => {
      const brief = inbound.map(message => message.text).join(" ");
      const line = brief.includes("BLOCK")
        ? `${HANDOFF_PREFIX}{"status":"blocked","reason":"needs a person"}`
        : brief.includes("QUIET")
          ? ""
          : `${HANDOFF_PREFIX}{"status":"done"}`;
      registry.appendTranscript(record.id, { role: "assistant", text: `read ${brief}\n${line}`, at: new Date().toISOString() }, conversation);
    });
    const context = { agent, registry, bus, box: undefined } as unknown as Parameters<typeof dispatchTool>[2];
    const result = await dispatchTool("Fork", { briefs: ["one", "two BLOCK", "three QUIET"] }, context);
    assert.match(result.text, /3 forks finished \(1 done, 1 blocked, 1 unstated\)/);
    assert.match(result.text, /Not finished: fork 2 \(blocked\) — retry those once if they matter, and say which are still missing\./);
    assert.doesNotMatch(result.text, /Not finished:[^.]*unstated/);
    assert.match(result.text, /Returned without a verdict line: fork 3 — read their findings below to judge whether each is done\./);
    assert.match(result.text, /--- fork 2 \(blocked: needs a person\) ---/);
    assert.match(result.text, /--- fork 3 \(unstated\) ---/);
    assert.doesNotMatch(result.text, /HANDOFF:/, "the line is consumed, not shown as prose");
    const quiet = await dispatchTool("Fork", { briefs: ["one QUIET", "two QUIET"] }, context);
    assert.match(quiet.text, /2 forks finished \(2 unstated\)/);
    assert.doesNotMatch(quiet.text, /Not finished:|retry/);
    assert.match(quiet.text, /Returned without a verdict line: fork 1, fork 2 — read their findings below to judge whether each is done\./);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("structured handoff injects verbatim forwardedRequest, scope, do_not_touch, and done_when while preserving string compatibility (INV-2603)", async () => {
  const { context, seen, cleanup } = harness();
  const root = tempDir("agentbox-fork-contract-");
  try {
    const { PendingWork } = await import("./pending-work.ts");
    const { ForkEvents } = await import("./fork-events.ts");
    const ledger = new PendingWork(join(root, "pending-work.jsonl"));
    ledger.forks = new ForkEvents(join(root, "fork-events.jsonl"));
    const originalRequest = `  1) Verify iOS flows; ${"Preserve every user constraint and verify it against the real implementation. ".repeat(100)}\nFINAL CONSTRAINT: Keep PR #15 untouched.\n`;
    const attachments = [{ path: "/home/box/work/shot.png", name: "shot.png" }];
    const expectedForwarded = `${originalRequest}\n\nAttachments:\n- /home/box/work/shot.png (shot.png)`;
    const forwardedRequest = extractForwardedRequest([{ fromId: "user", text: originalRequest, attachments }]);
    const historicalForwarded = extractForwardedRequest([], [{ role: "user", text: originalRequest, attachments }]);
    assert.ok(originalRequest.length > 4000 && originalRequest.length < 8000, "the regression input crosses the former cap but fits the inbound bus limit");
    assert.equal(forwardedRequest, expectedForwarded, "current inbound text and attachment path remain complete");
    assert.equal(historicalForwarded, expectedForwarded, "history fallback retains full text and attachment path");
    const rich = {
      ...context,
      pendingWork: ledger,
      forwardedRequest,
    } as typeof context;
    const result = await dispatchTool(
      "Fork",
      {
        briefs: [
          {
            title: "iOS flows",
            scope: "Audit implemented iOS flows",
            do_not_touch: ["PR #15", "biometric approval"],
            done_when: "npm test passes",
          },
        ],
      },
      rich
    );
    assert.ok(!result.isError);
    assert.equal(seen.length, 1);
    assert.match(seen[0]!.text, /## Forwarded Request \(from Ada\)/);
    assert.ok(seen[0]!.text.length > 8000, "the structured envelope grows beyond the default message limit");
    assert.ok(seen[0]!.text.includes(expectedForwarded), "the child prompt preserves the complete source text and attachment path");
    assert.match(seen[0]!.text, /\/home\/box\/work\/shot\.png/);
    assert.match(seen[0]!.text, /## Assignment: iOS flows/);
    assert.match(seen[0]!.text, /## Do Not Touch\n- PR #15\n- biometric approval/);
    assert.match(seen[0]!.text, /## Done When\nnpm test passes/);
    const child = ledger.forks.children(context.agent.id)[0]!;
    assert.equal(child.title, "iOS flows");
    assert.deepEqual(child.doNotTouch, ["PR #15", "biometric approval"]);
    assert.equal(child.doneWhen, "npm test passes");
    assert.equal(child.forwardedRequest, expectedForwarded);
    assert.ok((child.forwardedRequest ?? "").length > 4000, "the complete forwarded request reaches the child ledger");
  } finally {
    rmSync(root, { recursive: true, force: true });
    cleanup();
  }
});

test("parent can steer a running background fork idempotently and cancel it to aborted (INV-2603)", async () => {
  const root = tempDir("agentbox-fork-control-");
  let releaseGate: () => void = () => {};
  const gate = new Promise<void>(resolve => {
    releaseGate = resolve;
  });
  let startedSlow = false;
  let abortedSlow = false;
  const steeredReceived: string[] = [];
  try {
    const { PendingWork } = await import("./pending-work.ts");
    const { ForkEvents } = await import("./fork-events.ts");
    const registry = new AgentRegistry(root);
    const agent = registry.create({ name: "Ada" });
    const ledger = new PendingWork(join(root, "pending-work.jsonl"));
    ledger.forks = new ForkEvents(join(root, "fork-events.jsonl"));
    const bus = new TestBus(registry, async (record, inbound, signal, conversation) => {
      const text = inbound.map(m => m.text).join(" ");
      if (text.includes("SLOW_STEER")) {
        startedSlow = true;
        await new Promise<void>((resolve, reject) => {
          signal.addEventListener("abort", () => {
            abortedSlow = true;
            reject(new Error("aborted"));
          });
          void gate.then(() => {
            const steered = bus.takeSteering(record.id, conversation);
            for (const msg of steered) steeredReceived.push(msg.text);
            resolve();
          });
        });
        registry.appendTranscript(record.id, { role: "assistant", text: 'steered ok\nHANDOFF: {"status":"done"}', at: new Date().toISOString() }, conversation);
        return;
      }
      if (text.includes("SLOW_CANCEL")) {
        startedSlow = true;
        await new Promise<void>((_, reject) => {
          signal.addEventListener("abort", () => {
            abortedSlow = true;
            reject(new Error("aborted"));
          });
        });
      }
    });
    const context = { agent, registry, bus, box: undefined, pendingWork: ledger } as unknown as Parameters<typeof dispatchTool>[2];

    const spawned = await dispatchTool("Fork", { briefs: [{ title: "Steerable", scope: "SLOW_STEER" }], background: true }, context);
    const forkId = spawned.text.match(/pw-[a-f0-9-]+/)![0]!;
    await until(() => startedSlow, "steerable fork to start");

    const firstSteer = await dispatchTool("Fork", { action: "steer", fork_id: forkId, message: "Also check tablet layout" }, context);
    assert.match(firstSteer.text, /steer delivered/);
    const dupSteer = await dispatchTool("Fork", { action: "steer", fork_id: forkId, message: "Also check tablet layout" }, context);
    assert.match(dupSteer.text, /already delivered/);
    releaseGate();
    await until(() => ledger.forks!.get(forkId)?.status === "done", "steered fork to finish");
    assert.deepEqual(steeredReceived, ["Also check tablet layout"]);
    const afterDone = await dispatchTool("Fork", { action: "steer", fork_id: forkId, message: "too late" }, context);
    assert.match(afterDone.text, /already finished/);

    startedSlow = false;
    abortedSlow = false;
    const spawned2 = await dispatchTool("Fork", { briefs: [{ title: "Cancellable", scope: "SLOW_CANCEL" }], background: true }, context);
    const cancelId = spawned2.text.match(/pw-[a-f0-9-]+/)![0]!;
    await until(() => startedSlow, "cancellable fork to start");
    const parentCancellationNotices: string[] = [];
    const deliverSystem = bus.deliverSystem.bind(bus);
    bus.deliverSystem = ((...args: Parameters<typeof bus.deliverSystem>) => {
      if (args[1].includes("cancelled and will not continue")) parentCancellationNotices.push(args[1]);
      return deliverSystem(...args);
    }) as typeof bus.deliverSystem;
    const stopped = new Set<string>();
    const stopOrder: string[] = [];
    const waiters = new Map<string, ((status: { running: boolean; exit_code?: number; log_path: string; tail: string; reason: string }) => void)[]>();
    const woken: string[] = [];
    const box = {
      killJob: async (jobId: string) => {
        stopped.add(jobId);
        if (jobId === "job-target") stopOrder.push("target-stop");
        for (const resolve of waiters.get(jobId) ?? []) resolve({ running: false, exit_code: 137, log_path: "", tail: "", reason: "exited" });
      },
      waitForJob: async ({ job_id }: { job_id: string }) => {
        if (stopped.has(job_id)) return { running: false, exit_code: 137, log_path: "", tail: "", reason: "exited" };
        return new Promise<{ running: boolean; exit_code?: number; log_path: string; tail: string; reason: string }>(resolve => {
          waiters.set(job_id, [...(waiters.get(job_id) ?? []), resolve]);
        });
      },
    };
    const jobWatch = new JobWatch({ box: () => box, wake: async (_id, conversation) => { woken.push(conversation); }, log: () => {}, mergeMs: 5 });
    context.box = box as never;
    context.jobWatch = jobWatch;
    const targetChild = ledger.forks!.get(cancelId)!.child;
    let cancellingTarget = false;
    const isActive = bus.isActive.bind(bus);
    bus.isActive = ((id: string, conversation: string) => {
      if (cancellingTarget && id === agent.id && conversation === targetChild) stopOrder.push("idle-check");
      return isActive(id, conversation);
    }) as typeof bus.isActive;
    const cancelConversation = bus.cancelConversation.bind(bus);
    bus.cancelConversation = ((id: string, conversation: string) => {
      if (id === agent.id && conversation === targetChild) cancellingTarget = true;
      return cancelConversation(id, conversation);
    }) as typeof bus.cancelConversation;
    jobWatch.watch({ agentId: agent.id, conversation: targetChild, jobId: "job-target", command: "sleep 60" });
    jobWatch.watch({ agentId: agent.id, conversation: "fork/sibling", jobId: "job-sibling", command: "sleep 60", onEnd: "record" });
    try {
      const cancelled = await dispatchTool("Fork", { action: "cancel", fork_id: cancelId, reason: "no longer needed" }, context);
      assert.ok(!cancelled.isError);
      assert.match(cancelled.text, /cancelled and recorded as aborted/);
      await until(() => abortedSlow, "cancelled fork abort signal");
      assert.equal(ledger.forks.get(cancelId)?.status, "cancelled");
      assert.equal(ledger.forks.get(cancelId)?.reason, "no longer needed");
      assert.equal(ledger.open().some(item => item.id === cancelId), false, "committed aborted in pending-work");
      assert.deepEqual([...stopped], ["job-target"], "cancellation stops only the target fork's watched job");
      assert.equal(jobWatch.openJobs(agent.id, "fork/sibling").length, 1, "sibling job remains watched");
      assert.ok(stopOrder.indexOf("target-stop") < stopOrder.indexOf("idle-check"), "stop the watched job before waiting for the child turn to idle");
      await new Promise(resolve => setTimeout(resolve, 15));
      assert.deepEqual(woken, [], "a stop-triggered job failure must not wake a cancelled fork");
      assert.deepEqual(parentCancellationNotices, [], "parent-tool cancellation suppresses the cancellation notification");
    } finally {
      await box.killJob("job-sibling");
    }
  } finally {
    releaseGate();
    rmSync(root, { recursive: true, force: true });
  }
});

test("a steer that lands while a fork's report is being handed over is not lost: the same fork starts again and reports that too (INV-2644)", async () => {
  const root = tempDir("agentbox-fork-late-steer-");
  const { PendingWork } = await import("./pending-work.ts");
  const { ForkEvents } = await import("./fork-events.ts");
  const { runForkTool } = await import("./fork-tool.ts");
  const registry = new AgentRegistry(root);
  const agent = registry.create({ name: "Ada" });
  const ledger = new PendingWork(join(root, "pending-work.jsonl"));
  const forks = new ForkEvents(join(root, "fork-events.jsonl"));
  ledger.forks = forks;
  /** What the parent conversation was handed, oldest first. */
  const parentNotes: string[] = [];
  /** The request each turn of the fork found its open record kept for: what its standing to act is read from (INV-3529). */
  const keptFor: (string | undefined)[] = [];
  const bus = new TestBus(registry, async (record, inbound: readonly InboundMessage[], _signal, conversation) => {
    const text = inbound.map(message => message.text).join(" ");
    if (!conversation.startsWith(FORK_PREFIX)) { parentNotes.push(text); return; }
    keptFor.push(ledger.open().find(row => row.kind === "fork" && row.child === conversation)?.workId);
    const reply = text.includes("Now take blue")
      ? 'took blue\nHANDOFF: {"status":"done"}'
      : text.includes("Take red")
        ? 'took red\nHANDOFF: {"status":"partial","reason":"shade undecided"}'
        : 'Red or blue?\nHANDOFF: {"status":"blocked","reason":"needs a choice"}';
    registry.appendTranscript(record.id, { role: "assistant", text: reply, at: new Date().toISOString() }, conversation);
  });
  const context = { agent, registry, bus, box: undefined, pendingWork: ledger, workId: "request-1" } as unknown as Parameters<typeof dispatchTool>[2];
  const reports = () => forks.children(agent.id)[0]?.steps.filter(step => step.event === "fork.reported").map(step => step.status) ?? [];

  await dispatchTool("Fork", { briefs: ["pick a colour"], background: true }, context);
  await until(() => reports().length === 1, "the fork's first, blocked report");
  const id = forks.children(agent.id)[0]!.id;

  // The parent steers again at the one moment the reader has stopped looking: the child's words are read and its report is on its way out.
  const reported = forks.reported.bind(forks);
  let late: ReturnType<typeof runForkTool> | undefined;
  forks.reported = (...args: Parameters<typeof forks.reported>) => {
    if (args[1] === "partial" && late === undefined) late = runForkTool({ action: "steer", fork_id: id, message: "Now take blue." }, context);
    reported(...args);
  };
  const first = await dispatchTool("Fork", { action: "steer", fork_id: id, message: "Take red." }, context);
  assert.match(first.text, /resumed the same fork session/);

  await until(() => reports().length === 3 && ledger.open().length === 0, "the late steer's own report");
  await bus.idle();
  assert.match((await late!).text, /resumed the same fork session/, "the late steer was accepted, not refused");
  assert.deepEqual(reports(), ["blocked", "partial", "done"], "the fork ran once more for the late steer, and reported it");
  assert.equal(forks.children(agent.id).length, 1, "the same fork, not a new one");
  assert.deepEqual(keptFor, ["request-1", "request-1", "request-1"], "each time it starts, the late one included, its open record is kept for the request it was started under");
  assert.equal(forks.get(id)?.status, "done");
  const told = parentNotes.join("\n");
  assert.equal(told.split(`[fork ${id}] A fork you started has finished`).length - 1, 3, "one note for each report — no more");
  assert.match(parentNotes.at(-1)!, /took blue/, "and what the late steer led to reached the parent");
});


test("a late steer that could not be queued changes nothing: the report on its way out is made once, and the fork is not read again (INV-3529)", async () => {
  const root = tempDir("agentbox-fork-late-steer-refused-");
  const { PendingWork } = await import("./pending-work.ts");
  const { ForkEvents } = await import("./fork-events.ts");
  const { runForkTool } = await import("./fork-tool.ts");
  const registry = new AgentRegistry(root);
  const agent = registry.create({ name: "Ada" });
  const ledger = new PendingWork(join(root, "pending-work.jsonl"));
  const forks = new ForkEvents(join(root, "fork-events.jsonl"));
  ledger.forks = forks;
  const parentNotes: string[] = [];
  let forkTurns = 0;
  const bus = new TestBus(registry, async (record, inbound: readonly InboundMessage[], _signal, conversation) => {
    const text = inbound.map(message => message.text).join(" ");
    if (!conversation.startsWith(FORK_PREFIX)) { parentNotes.push(text); return; }
    forkTurns += 1;
    const reply = text.includes("Take red") ? 'took red\nHANDOFF: {"status":"partial","reason":"shade undecided"}' : 'Red or blue?\nHANDOFF: {"status":"blocked","reason":"needs a choice"}';
    registry.appendTranscript(record.id, { role: "assistant", text: reply, at: new Date().toISOString() }, conversation);
  });
  // The inbox refuses the late steer, as a full or unwritable one does.
  const send = bus.sendFromUser.bind(bus);
  let refusing = false;
  bus.sendFromUser = ((...args: Parameters<typeof send>) => { refusing = /Now take blue/.test(args[1]); return refusing ? undefined : send(...args); }) as typeof send;
  Object.defineProperty(bus, "inboxless", { get: () => !refusing }); // this bus keeps no inbox; for the refused message it answers as one that has one and could not write
  const context = { agent, registry, bus, box: undefined, pendingWork: ledger, workId: "request-1" } as unknown as Parameters<typeof dispatchTool>[2];
  const reports = () => forks.children(agent.id)[0]?.steps.filter(step => step.event === "fork.reported").map(step => step.status) ?? [];

  await dispatchTool("Fork", { briefs: ["pick a colour"], background: true }, context);
  await until(() => reports().length === 1, "the fork's first, blocked report");
  const id = forks.children(agent.id)[0]!.id;
  const reported = forks.reported.bind(forks);
  let late: ReturnType<typeof runForkTool> | undefined;
  forks.reported = (...args: Parameters<typeof forks.reported>) => {
    if (args[1] === "partial" && late === undefined) late = runForkTool({ action: "steer", fork_id: id, message: "Now take blue." }, context);
    reported(...args);
  };
  await dispatchTool("Fork", { action: "steer", fork_id: id, message: "Take red." }, context);
  await until(() => reports().length >= 2 && late !== undefined, "the steered round's report");
  assert.match((await late!).text, /could not enqueue/, "the late steer was refused, and said so");
  await new Promise(resolve => setTimeout(resolve, 700)); // longer than a reader's look at the fork: one started for the refused steer would have reported by now
  await bus.idle();
  assert.equal(forkTurns, 2, "the fork was not run for it");
  assert.deepEqual(reports(), ["blocked", "partial"], "and the report already on its way was made once, not again");
  assert.equal(parentNotes.join("\n").split(`[fork ${id}] A fork you started has finished`).length - 1, 2, "one note for each report");
});

test("a foreground job adopted after cancellation is stopped and its exit is confirmed", async () => {
  const root = tempDir("agentbox-fork-adoption-race-");
  try {
    const registry = new AgentRegistry(root);
    const agent = registry.create({ name: "Ada" });
    const bus = new TestBus(registry, async () => {});
    let stopped = false;
    let waits = 0;
    const box = {
      exec: async () => {
        await new Promise(resolve => setTimeout(resolve, 25));
        return { stdout: "", stderr: "", exit_code: 0, still_running: { job_id: "job-adopted", pid: 1, log_path: "disposable" } };
      },
      killJob: async (jobId: string) => { assert.equal(jobId, "job-adopted"); stopped = true; },
      waitForJob: async () => {
        waits += 1;
        if (!stopped) await new Promise(resolve => setTimeout(resolve, 10));
        return { running: !stopped, log_path: "disposable", tail: "", reason: stopped ? "exited" : "running" };
      },
    };
    const jobWatch = new JobWatch({ box: () => box, wake: async () => {}, log: () => {} });
    const controller = new AbortController();
    const context = { agent, registry, bus, box, jobWatch, signal: controller.signal, conversation: "fork/main-adoption" } as never;
    const foreground = dispatchTool("bash", { command: "sleep 60" }, context);
    await new Promise(resolve => setTimeout(resolve, 5));
    controller.abort(SEND_NOW);
    const outcome = await foreground;
    assert.ok(outcome.isError);
    assert.equal(stopped, true, "the late Box adoption result is killed before the fork turn exits");
    assert.ok(waits > 0, "exit is checked after the stop request");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("fork tool call hitting PolicyGate bubbles approval to parent Needs you, waits, and resumes on grant or reports blocked on deny (INV-2603)", async () => {
  const root = tempDir("agentbox-fork-consent-");
  try {
    const { PolicyGate } = await import("./policy.ts");
    const { PendingWork } = await import("./pending-work.ts");
    const { ForkEvents } = await import("./fork-events.ts");
    const registry = new AgentRegistry(root);
    const agent = registry.create({ name: "Ada" });
    const bus = new TestBus(registry, async () => {});
    const ledger = new PendingWork(join(root, "pending-work.jsonl"));
    ledger.forks = new ForkEvents(join(root, "fork-events.jsonl"));
    const forkId = ledger.prepare({ agentId: agent.id, parent: "main", child: "fork/main-c-1", brief: "Run deploy check" });
    ledger.forks.spawned({ id: forkId, agentId: agent.id, parent: "main", child: "fork/main-c-1", brief: "Run deploy check", title: "Deploy check" });

    const policy = new PolicyGate({
      path: join(root, "policy.jsonl"),
      limits: { budgetWindowHours: 24, wakesPerWindow: 30, wakeWindowMinutes: 10, approvalRequiredTools: ["bash"], approvalRequiredCommands: [] },
    });
    let ranCommand = "";
    const fakeBox = {
      exec: async (command: string) => {
        ranCommand = command;
        return { exit_code: 0, stdout: "ok\n", stderr: "", duration_ms: 1 };
      },
    };
    const inFork = {
      agent,
      registry,
      bus,
      box: fakeBox,
      policy,
      pendingWork: ledger,
      conversation: "fork/main-c-1",
      work: { id: "w-consent", origin: "user" },
      forkConsentOptions: { pollMs: 10, waitMs: 5_000 },
    } as unknown as Parameters<typeof dispatchTool>[2];

    const pendingCall = dispatchTool("bash", { command: "echo hi" }, inFork);
    await until(() => policy.pending().length === 1, "approval to appear on PolicyGate");
    const approval = policy.pending()[0]!;
    assert.equal(approval.returnTo?.conversation, "main", "routed to parent conversation, not fork/*");
    assert.equal(approval.harnessResumes, true, "marked harnessResumes: the harness continues the fork once it is answered");
    assert.match(approval.why ?? "", /\[子任务: Deploy check\]/);
    assert.equal(ledger.forks.get(forkId)?.status, "waiting");

    policy.grant(approval.id, "chris");
    const ok = await pendingCall;
    assert.ok(!ok.isError, `expected success after grant, got: ${ok.text}`);
    assert.equal(ranCommand, "echo hi");
    assert.equal(ledger.forks.get(forkId)?.status, "running");

    // Denial path: returns blocked guidance without leaking a duplicate pending approval.
    const deniedCall = dispatchTool("bash", { command: "echo denied" }, inFork);
    await until(() => policy.pending().length === 1, "second approval to appear");
    const approval2 = policy.pending()[0]!;
    policy.deny(approval2.id, "chris", "not now");
    const denied = await deniedCall;
    assert.equal(denied.isError, true);
    assert.match(denied.text, /Blocked: approval for bash was denied/);
    assert.equal(policy.pending().length, 0, "no stale duplicate approval left pending");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
