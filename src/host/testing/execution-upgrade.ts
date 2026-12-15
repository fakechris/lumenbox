import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { DOCKER_WORK } from "../box-paths.ts";
import { appendLine } from "../jsonl.ts";
import { cpSync, existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { AgentRegistry } from "../../agents/registry.ts";
import type { BoxClient } from "../../box/client.ts";
import { EventIntake, type EventIntakeDeps, readEventLedger } from "../event-intake.ts";
import { Orchestrator } from "../orchestrator.ts";
import { StartGate } from "../start-gate.ts";
import { inHandFor, recoverThenOpen, type Recovered } from "../start-recovery.ts";
import { fakeModel } from "./fake-model.ts";
import { message, textBlock } from "./turn-fixture.ts";

const versions = {
  "0.5.3": "d1fd5381c793df8b18dac735840b678c5bcd6645",
  "0.5.4": "7eab90a66e86e33893def3376522a0818a0692a1",
};
export type Version = keyof typeof versions;

// Only the exact offline writer outputs are allowed. Check for credentials and machine
// paths before the home is opened. Never regenerate these from the version under test.
export function fixture(root: string, version: Version) {
  const dir = join(import.meta.dirname, "../../fixtures/execution-" + version);
  const manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8"));
  assert.equal(manifest.version, version);
  assert.equal(manifest.commit, versions[version]);
  const home = join(dir, "home"), digest: Record<string, string> = {};
  for (const name of readdirSync(home, { recursive: true, encoding: "utf8" })) {
    const file = join(home, name);
    if (!statSync(file).isFile()) continue;
    const path = name.replaceAll("\\", "/");
    assert.match(path, /^(?:agents\/(?:boxes\.json|box\.json|[\da-f-]+\/profile\.json)|(?:events|fork-events|inbox|pending-work|schedules|tasks|turn-steps|turns)\.jsonl)$/);
    const content = readFileSync(file, "utf8");
    assert.ok(!/token|password|api[_-]?key|authorization|bearer |private[_ ]key|\/Users\/|\/private\/|\/tmp\/|BEGIN [A-Z]+|secret|https?:\/\//i.test(content), "unexpected sensitive data in " + path);
    digest[path] = createHash("sha256").update(content).digest("hex");
  }
  assert.deepEqual(digest, manifest.sha256);
  cpSync(home, root, { recursive: true });
}

const path = join(DOCKER_WORK, "report.txt");
export function effects(root: string) {
  const file = join(root, "effects.log");
  return existsSync(file) ? readFileSync(file, "utf8").trim().split("\n") : [];
}

export function machine(root: string) {
  const registry = new AgentRegistry(join(root, "agents"));
  const note = (value: string) => appendLine(join(root, "effects.log"), value);
  const box = new Proxy({
    health: async () => ({ ok: true }),
    ensureDisplay: async (index: number) => ({ display: index }),
    jobs: async () => ({ jobs: [{ job_id: "job-report", running: false, exit_code: 0 }] }),
    exec: async () => { note("shell"); return { stdout: "", stderr: "", exit_code: 0 }; },
    startJob: async () => { note("job"); throw new Error("unexpected job"); },
    readFile: async () => { throw new Error("missing"); },
    writeFile: async (file: string, value: string) => {
      if (file === path) note("write:" + value);
      return { path: file, bytes_written: value.length };
    },
  }, { get(target, key) { return key in target ? Reflect.get(target, key) : async () => ({}); } }) as unknown as BoxClient;
  const client = fakeModel(({ params, index }) => {
    if (params.messages.some(row => Array.isArray(row.content) && row.content.some(part => part.type === "tool_result"))) {
      return message([textBlock("Saved")]);
    }
    // Any accidentally admitted old turn gets the same model and attempts the same side effect.
    note("attempt");
    return message([{ type: "tool_use", id: "call-" + index, name: "write_file", input: { path, content: "saved", overwrite: true } } as never], "tool_use");
  });
  const host = new Orchestrator({ registry, client, useBox: true, boxClient: box, extensions: null, hooks: null, mcp: null });
  const intake = new EventIntake({
    path: join(root, "events.jsonl"), executions: host.scheduler.executions,
    toChat: async () => { note("chat"); return { delivered: true }; },
    toPeople: async () => { note("people"); return { delivered: true }; },
  } as unknown as EventIntakeDeps);
  return { host, intake };
}

export async function restart(root: string, schedulerFirst: boolean) {
  const { host, intake } = machine(root);
  try {
    const gate = new StartGate<Recovered>();
    host.bus.holdUntil = gate.opened;
    assert.ok((await host.connectBox()).connected);
    const schedule = async () => { await host.scheduler.tick(); await intake.recover(); };
    if (schedulerFirst) await schedule();
    const recovery = await recoverThenOpen({
      host, gate, inHand: inHandFor(host, () => []), log() {}, rescue: () => [],
    });
    if (!schedulerFirst) await schedule();
    await host.settle(5_000);
    const agent = host.registry.list()[0]!;
    const human = host.replyForMessage(agent.id, "human-request", "main");
    const legacy = JSON.parse(readFileSync(join(root, "schedules.jsonl"), "utf8").split("\n")[0]!);
    // A completion or another side effect from the dead owner must never reach
    // the commit callback, even while process shutdown is still unconfirmed.
    for (const former of [legacy, { slug: "audit", run: "run", boot: "old-host" }]) {
      const stale = { run: former.run, boot: former.boot };
      const commit = () => assert.fail("late owner reached the execution journal");
      assert.equal(host.scheduler.executions.write(former.slug, "execution", {
        ...stale, activity: { kind: "attempt", id: "late", tool: "bash" },
      }, commit), false);
      assert.equal(host.scheduler.executions.write(former.slug, "finished", stale, commit), false);
    }
    const state = {
      legacy: host.scheduler.executions.decision(legacy.run), audit: host.scheduler.executions.result("run"),
      notices: host.exceptions.list().filter(entry => entry.notice).map(entry => entry.subject),
      recovery, human, jobs: host.jobWatch.snapshot().length, pending: host.pendingWork?.open().length,
      left: host.turns?.left({ includeForks: true }).length, effects: effects(root),
      events: readEventLedger(join(root, "events.jsonl")).map(row => row.steps.at(-1)?.how),
      begins: readFileSync(join(root, "turns.jsonl"), "utf8").trim().split("\n").filter(Boolean).map(line => JSON.parse(line))
        .filter(row => row.event === "begin" && row.id !== "parent-turn" && row.id !== "child-turn").map(row => row.causedBy),
    };
    return state;
  } finally { host.close(); }
}
