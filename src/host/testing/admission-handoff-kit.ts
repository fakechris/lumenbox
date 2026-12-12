/**
 * What the admission-handoff sweeps share: an in-process host over a home, and a host child
 * process killed at a named failpoint.
 *
 * The cuts live in four files because of what they cost, not what they test (INV-3005). The
 * in-process cuts take milliseconds. Each SIGKILL cut starts a child host, and nearly all of its
 * time is that child importing the host (about a second here, two to five seconds on CI). Eight
 * such children one after another in one file came close to, and sometimes passed, the suite's
 * 30-second limit for a whole file. So the SIGKILL cuts sit in their own files, two children per
 * file, and a file starts its children together when it loads rather than one per test.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { AgentRegistry } from "../../agents/registry.ts";
import { Inbox } from "../../agents/inbox.ts";
import type { InboundMessage } from "../../agents/bus.ts";
import { Orchestrator } from "../orchestrator.ts";
import type { TaskStore } from "../tasks.ts";
import { TurnLedger } from "../resume.ts";
import { fakeModel } from "./fake-model.ts";

const CRASH = fileURLToPath(new URL("./admission-crash.ts", import.meta.url));

export function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

/** A host over `existingRoot` (or a new home) whose model answers "Hello." to every turn. */
export function fixture(existingRoot?: string, tasks: TaskStore | null = null) {
  const root = existingRoot ?? mkdtempSync(join(tmpdir(), "admission-handoff-"));
  const previousHome = process.env.AGENTBOX_HOME;
  process.env.AGENTBOX_HOME = root;
  const registry = new AgentRegistry(join(root, "agents"));
  const agent = registry.list()[0] ?? registry.create({ name: "Ada", boxId: registry.defaultBox().id });
  const inboxPath = join(root, "inbox.jsonl");
  const turnsPath = join(root, "turns.jsonl");
  const inbox = new Inbox<InboundMessage>(inboxPath);
  const orch = new Orchestrator({
    registry, useBox: false, inbox,
    turns: new TurnLedger(turnsPath), mcp: null, hooks: null, tasks,
    extensions: null, pendingWork: null,
    client: fakeModel(() => ({
      id: "answer", type: "message", role: "assistant", model: "test",
      content: [{ type: "text", text: "Hello." }], stop_reason: "end_turn", stop_sequence: null,
      usage: { input_tokens: 10, output_tokens: 2 },
    } as never)),
  });
  return { root, agent, registry, orch, inbox, inboxPath, turnsPath, cleanup: () => {
    if (previousHome === undefined) delete process.env.AGENTBOX_HOME;
    else process.env.AGENTBOX_HOME = previousHome;
    rmSync(root, { recursive: true, force: true });
  } };
}

export type Killed = { signal: NodeJS.Signals | null; stderr: string };

/**
 * Runs a host child over `root` until it kills itself at `point`. Resolves when the child has
 * exited, however it exited, or failed to start; the caller asserts the signal. The 10-second
 * limit is the one each child had when the cuts ran it synchronously.
 */
export function killAt(root: string, point: string): Promise<Killed> {
  return new Promise(resolve => {
    const child = spawn(process.execPath, ["--experimental-transform-types", CRASH, root, point], {
      env: { ...process.env, AGENTBOX_HOME: root }, stdio: ["ignore", "ignore", "pipe"], timeout: 10_000,
    });
    let stderr = "";
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", chunk => { stderr += chunk; });
    child.on("error", error => resolve({ signal: null, stderr: `${stderr}${error.message}\n` }));
    child.on("close", (_code, signal) => resolve({ signal, stderr }));
  });
}

/**
 * After one child was killed at `point` over `root`: a restarted host recovers the accepted
 * request with exactly one owner and delivers one reply as the admitted principal.
 */
export async function restartHasOneOwner(root: string, point: string, killed: Killed): Promise<void> {
  assert.equal(killed.signal, "SIGKILL", killed.stderr);
  const pendingBefore = new Inbox<InboundMessage>(join(root, "inbox.jsonl")).pending();
  assert.equal(pendingBefore.length, point === "model" ? 0 : 1);
  const f = fixture(root);
  try {
    assert.equal(new Inbox<InboundMessage>(f.inboxPath).pending().length, point === "setup" ? 1 : 0);
    // Production startup replays the inbox before scheduling ledger resumptions.
    const replayed = f.orch.bus.recover();
    assert.equal(replayed, point === "setup" ? 1 : 0);
    const resumed = f.orch.resumeInterrupted();
    assert.equal(resumed.resumed, point === "setup" ? 0 : 1);
    await f.orch.settle();
    const transcript = f.registry.readTranscript(f.agent.id) as { role?: string; text?: string }[];
    const replies = transcript.filter(x => x.role === "assistant" && x.text !== undefined);
    assert.equal(replies.length, 1, "the accepted request has only one recovery executor");
    const usage = readFileSync(join(root, "usage.jsonl"), "utf8").trim().split("\n").map(line => JSON.parse(line));
    assert.ok(usage.filter(row => row.kind === "turn").every(row => row.principal === "alice"), "recovery retains the admitted principal");
    if (point === "steering") assert.equal(transcript.filter(x => x.text?.includes("STEERING_RECOVERY")).length, 1);
    assert.deepEqual(new Inbox<InboundMessage>(f.inboxPath).pending(), []);
    assert.deepEqual(new TurnLedger(f.turnsPath).interrupted(), []);
  } finally { f.cleanup(); }
}
