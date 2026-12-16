/** Real queue, recovery gate, model turns and job ledger over disposable state.
 * The Box and the model are scripted. Only the recovered input contains the
 * evidence the model needs to finish. No fallback prompt runs a missing turn. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { AgentRegistry } from "../../agents/registry.ts";
import type { BoxClient } from "../../box/client.ts";
import { Orchestrator } from "../orchestrator.ts";
import { createJobWatch } from "../job-watch-host.ts";
import { StartGate } from "../start-gate.ts";
import { inHandFor, recoverThenOpen, type Recovered } from "../start-recovery.ts";
import { fakeModel } from "./fake-model.ts";
import { message, textBlock } from "./turn-fixture.ts";
import { DOCKER_WORK } from "../box-paths.ts";
import { PendingWork } from "../pending-work.ts";

export type Interruption = (ledger: string, record: () => Promise<void>) => Promise<string>

export const handoffs = {
  "peer request": "peer",
  "peer result": "peer",
  "priority while busy": "peer",
  "build and collect": "job",
  "diagnose failed tests": "job",
  "watch for changed rows": "job",
  "delegate result": "delegate",
  "delegate reconnect": "delegate",
  "delegate partial report": "delegate",
} as const;

type Shape = keyof typeof handoffs;
const jobId = "job-1234abcd";
const artifact = join(DOCKER_WORK, "summary.md");

function machine(root: string, shape: Shape, writes: string[], ready: boolean) {
  process.env.AGENTBOX_HOME = root;
  const registry = new AgentRegistry(join(root, "agents"));
  const engine = shape === "delegate reconnect" ? "pi" : "claude";
  const log = readFileSync(join(import.meta.dirname, "../fixtures/engine-report", engine === "pi" ? "pi-json-ok.jsonl" : "claude-ok.jsonl"), "utf8");
  const report = { done: [{ what: "checked balances", evidence: { kind: "command", command: "totals", output: "net-374" } }],
    not_done: shape === "delegate partial report" ? [{what: "region missing", why:"offline"}] : [], problems: [], verdict: shape === "delegate partial report" ? "partial" : "done" };
  const failure = shape === "diagnose failed tests";
  const job = { job_id: jobId, log_path: "/running.log", running: false, exit_code: failure ? 3 : 0 };
  const box = {
    listDir: async () => ({ entries: [] }),
    health: async () => ({ ok: true }),
    ensureDisplay: async (display: number) => ({ display }),
    jobs: async () => ({ jobs: ready ? [job] : [] }),
    waitForJob: async ({ job_id }: { job_id: string }) => {
      if (!ready) return new Promise(() => {});
      assert.equal(job_id, jobId);
      return { ...job, reason: "exited", tail: failure ? "suite failed: 374" : "changed rows: 374" };
    },
    exec: undefined, // force the same file fallback that a Box without tail uses
    readFile: async (path: string) => {
      if (path !== job.log_path && !path.endsWith(`/${jobId}.json`)) throw new Error("missing");
      return { path, content: path === job.log_path ? log : JSON.stringify(report), total_lines: 1, truncated: false };
    },
    writeFile: async (path: string, value: string) => {
      if (path === artifact) writes.push(value);
      return { path, bytes_written: value.length };
    },
  } as unknown as BoxClient;
  const client = fakeModel(({ params, index }) => {
    const input = JSON.stringify(params.messages);
    const value = /(?:net-|changed rows: |suite failed: )(\d+)/.exec(input)?.[1];
    if (!value || input.includes('"type":"tool_result"')) return message([textBlock("Finished")]);
    assert.deepEqual(params.tools?.map(tool => "name" in tool ? tool.name : "unknown"), ["write_file"]);
    const content = failure ? `investigate ${value}` : shape === "delegate partial report" && input.includes("region missing") ? `partial ${value}` : `total ${value}`;
    return message([{ type: "tool_use", id: `report-${index}`, name: "write_file", input: { path: artifact, content, overwrite: true } } as never], "tool_use");
  });
  const host = new Orchestrator({ registry, client, useBox: true, boxClient: box, extensions: null, hooks: null, mcp: null });
  // Keep the real watch, wake and ledger callbacks. Only shorten its batching window.
  if (handoffs[shape] === "job") {
    host.jobWatch.stop();
    Object.assign(host, { jobWatch: createJobWatch(host, () => box, () => false, () => {}, { mergeMs: 1 }) });
  }
  return host;
}

export async function completeHandoff(shape: Shape, root: string, interrupt: Interruption) {
  const writes: string[] = [];
  const before = machine(root, shape, writes, false);
  const owner = before.registry.create({ name: "Ada", boxId: before.registry.defaultBox().id });
  const agentId = owner.id;
  const parent = "main";
  const participant = { agent: agentId, conversation: parent, box: before.registry.boxOf(agentId).id };
  const scope = { lineage: { id: "work-374", participants: [participant] }, tools: ["write_file"] };
  const area = handoffs[shape];
  before.bus.holdUntil = new Promise(() => {});
  let image: string;
  try {
    const peer = area === "peer" ? before.registry.create({ name: "Ben", boxId: before.registry.defaultBox().id }) : undefined;
    const childScope = peer ? { ...scope, lineage: { ...scope.lineage, participants: [{ agent: peer.id, conversation: parent, box: before.registry.boxOf(peer.id).id }] } } : scope;
    if (shape === "priority while busy") {
      const second = before.registry.create({ name: "Chris", boxId: before.registry.defaultBox().id });
      before.bus.send({ fromId: second.id, toId: owner.id, text: "Await final figure", expectResult: false, childScope: { ...scope, lineage: { id: "second", participants: [{ agent: second.id, conversation: parent, box: before.registry.boxOf(second.id).id }] } } });
    }
    image = await interrupt(area === "peer" ? "agents/inbox.ts" : "host/pending-work.ts", async () => {
      if (area === "peer") {
        before.bus.send({ fromId: peer!.id, toId: owner.id, text: shape === "peer result" ? "Confirmed net-374" : "Store net-374", priority: shape === "priority while busy",
          expectResult: shape !== "peer result", childScope });
      } else if (area === "job") {
        before.jobWatch.watch({ agentId, scope, conversation: parent, jobId, command: "report",
          onEnd: shape === "build and collect" ? "wake" : "wake_on_failure", wakeWhen: shape === "watch for changed rows" ? "changed rows" : undefined });
      } else {
        const ledger = before.pendingWork!;
        const id = ledger.prepare({ kind: "delegate", agentId, parent, child: jobId, brief: "audit", data: { scope, engine: shape === "delegate reconnect" ? "pi" : "claude" } });
        ledger.admitted(id, undefined);
      }
    });
  } finally { before.close(); }

  for (let boot = 0; boot < 2; boot++) {
    const host = machine(image, shape, writes, true);
    try {
      const gate = new StartGate<Recovered>();
      host.bus.holdUntil = gate.opened;
      assert.ok((await host.connectBox()).connected);
      const recovered = await recoverThenOpen({ host, gate, inHand: inHandFor(host, () => []), log() {}, rescue: () => [] });
      assert.equal(recovered.forksDropped, 0);
      const deadline = Date.now() + 4000;
      while (host.pendingWork?.open().length && Date.now() < deadline) await delay(10);
      await host.settle(3000);
      assert.equal(host.bus.takeFailure(agentId, parent), undefined);
      expectDispatch(writes.length);
      assert.deepEqual(new PendingWork(join(image, "pending-work.jsonl")).open(), []);
      assert.equal(host.turns?.left({ includeForks: true }).length, 0);
      assert.deepEqual(writes, [shape === "diagnose failed tests" ? "investigate 374" : shape === "delegate partial report" ? "partial 374" : "total 374"], shape);
    } finally { host.close(); }
  }
}

export class MissedDispatch extends Error {}
export function expectDispatch(count: number) {
  if (count === 0) throw new MissedDispatch("No progress after recovery of legitimate work");
}
